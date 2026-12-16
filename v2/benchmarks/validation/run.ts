import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { webkit } from '@playwright/test'
import { benchmarkProfile } from '../lab/browser'
import { serve } from '../lab/server'
import { busySince, conditions, power } from '../lab/conditions'
import { models } from './models'
import type {} from './probe'

const other = process.argv.includes('--webkit')
const check = other || process.argv.includes('--check')
const output = 'output/' + (other ? 'webkit' : check ? 'pilot' : 'rigs') + '-' + Date.now()
mkdirSync(output,{ recursive:true })
const build = await Bun.build({ entrypoints:['benchmarks/validation/probe.ts'], target:'browser', minify:true })
if (!build.success) throw new AggregateError(build.logs)
const server = await serve(0,false,false,new Map([['/playback.js',build.outputs[0]]]))
const wk = other ? await webkit.launch() : undefined
const { context, info } = wk ? { context: await wk.newContext(), info: { version:wk.version(), name:'Playwright WebKit' } }
  : await benchmarkProfile()
const meta = { check, info, started: new Date(), power: power(),
  head: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(), rounds: [] as object[] }
console.log('Writing', output)
const save = (file: string, value: object) => Bun.write(output + '/' + file + '.json',JSON.stringify(value,null,2)+'\n')
const signatures = new Map<string,unknown>()
function verifyDevice(gpu:string) {
  if (other) return
  assert(!/swiftshader|software|llvmpipe|unknown/i.test(gpu) && /Apple M\d|AMD|NVIDIA|Intel/i.test(gpu),gpu)
  assert('devices' in info && info.devices.some(d => d.driverVendor && gpu.includes(d.driverVendor)))
}
function match(key: string, value: unknown) {
  if (!signatures.has(key)) signatures.set(key,value)
  assert.deepEqual(value, signatures.get(key),key + ' frame mismatch')
}
const modes = ['stock','lazy'] as const
async function pair(model: typeof models[number],mode: typeof modes[number],round:number) {
  const page = await context.newPage()
  page.on('pageerror',e=>console.error(e.message))
  const requests: string[] = []
  page.on('request',r=>{ if(r.url().endsWith('.bin')) requests.push(r.url().split('/').pop()!) })
  try {
    if (!other) {
      const cdp = await context.newCDPSession(page)
      await cdp.send('Network.enable')
      await cdp.send('Network.clearBrowserCache')
    }
    for (const cache of other ? ['uncontrolled'] : ['cold','warm']) {
      await page.goto(server.url + 'playback')
      requests.length=0
      const before = check ? null : await conditions(), busy = busySince()
      const sample = await page.evaluate(([id,m])=>window.validation.trial(id,m), [model.id,mode] as const)
      const row = { model:model.id, mode, cache, round, before, busyDuring: busy(), requests, ...sample }
      appendFileSync(output + '/samples.ndjson', JSON.stringify(row) + '\n')
      const { initial, rest, playback, poses } = sample
      verifyDevice(initial.renderer)
      if (check) console.log(model.id,mode,cache,initial.renderer,rest.hash,poses[0].hash,requests.length)
      assert.equal(initial.built,mode==='stock' ? model.clips : 0)
      assert.equal(playback.tracks,model.id==='robot'?57:21)
      if (mode==='lazy') {
        assert.equal(playback.stats?.clips,1)
        assert(playback.constructionMs!==null)
      }
      const split = ['individual','library'].includes(model.id)
      const selected = model.id==='library'?'Walk-24.bin':'Walk-0.bin'
      if (split && mode==='lazy') assert.deepEqual(requests,['mesh.bin',selected])
      else assert.equal(requests.length,split ? model.clips+1 : 1)
      if(!other) {
        assert.equal(initial.transfer.entries.length, (model.id==='robot'?2:3) + (split && mode==='stock' ? model.clips : 0))
        assert.deepEqual(playback.transfer.entries.map(e=>e.file),split && mode==='lazy'?[selected]:[])
        for (const e of [...initial.transfer.entries,...playback.transfer.entries]) {
          assert(e.body>0)
          assert.equal(e.bytes>0,cache==='cold',e.file)
        }
      }
      assert(poses.every(p=>p.covered>100) && new Set(poses.map(p=>p.hash)).size>=3)
      match(model.id==='individual'?'fox':model.id, { rest,poses,duration:playback.duration })
    }
  } finally { await page.close() }
}
async function crowd() {
  let reference: number[][] | undefined
  const runs=[]
  for(const mode of modes) {
    const page=await context.newPage()
    try {
      await page.goto(server.url+'playback')
      const before=check?null:await conditions(), busy=busySince()
      const {poses,coverage,gpu,samples}=await page.evaluate(([m,n])=>window.validation.crowd(m,n),[mode,check?1:20] as const)
      verifyDevice(gpu)
      assert(samples.every(s=>s.calls===8 && s.triangles>0 && s.frames.length===60 && s.frames.every(t=>t>0)))
      assert.equal(poses.length,32)
      assert.notDeepEqual(poses[0],poses[1])
      reference ??= poses
      assert.deepEqual(poses.map(p=>p.length),reference.map(p=>p.length))
      const errors=poses.map((p,i)=>Math.max(...p.map((n,j)=>Math.abs(n-reference![i][j]))))
      assert(Math.max(...errors)<=1e-5)
      match('crowd',coverage)
      runs.push({ mode, before, busyDuring:busy(), gpu, coverage, samples, vertexSamples:poses.flat().length/3,
        worstError: Math.max(...errors) })
      console.log('Crowd', mode, gpu, coverage.length, Math.max(...errors))
    } finally { await page.close() }
  }
  await save('crowd',{ runs })
}
try {
  for (let round=0;round<(check?1:20);round++) {
    meta.rounds.push({ round,time:new Date(), power:power() })
    await save('metadata',meta)
    for(let i=0;i<models.length;i++) {
      const index=(i+round)%models.length
      const order=[...modes]
      if ((round+index)%2) order.reverse()
      for(const mode of order) await pair(models[index],mode,round)
    }
    console.log('Completed round',round+1)
  }
  await crowd()
} finally {
  await context.close()
  await wk?.close()
  server.stop(true)
}
