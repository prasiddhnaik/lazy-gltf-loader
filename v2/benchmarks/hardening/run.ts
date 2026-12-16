import assert from 'node:assert/strict'
import { chromium, webkit } from '@playwright/test'
import { snapshot } from '../lab/heap'
import { hardware } from '../lab/browser'
import { fixtures, type Model } from './catalog'
import { packedServer } from './server'
import type {} from './driver'

const target = process.argv[2] ?? 'chrome'
assert(['chrome','brave','webkit','software'].includes(target))
const accelerated = target === 'chrome' || target === 'brave'
const pilot = process.argv.includes('--pilot')
const profile = process.argv.includes('--heap')
if (profile) assert(accelerated && !pilot)
const blocks = profile ? [25,75,400,500,500,500] : pilot || !accelerated ? [5,5] : [25,75,100,100,100,100]
const file = 'output/hardening/' + target + (pilot ? '-pilot-' : profile ? '-heap-' : '-') + Date.now() + '.json'
if (target === 'chrome') process.env.LAB_BROWSER = chromium.executablePath()
const {server,url,sha256} = await packedServer()
const {browser,info} = accelerated ? await hardware() : {
  browser:target==='webkit' ? await webkit.launch() : await chromium.launch({args:['--mute-audio','--enable-unsafe-swiftshader']}),
  info:null,
}
type Driver = Window['hardening']
type Row = Awaited<ReturnType<Driver['run']>>[number]
type Point = ReturnType<Driver['inspect']> & {
  heap?: {usedSize:number}
  snapshot?: Awaited<ReturnType<typeof snapshot>>
  beforeReset?: ReturnType<Driver['inspect']>
}
const results: {id:Model;initial:Awaited<ReturnType<Driver['open']>>;startup:string[];requests:Record<string,number>;rows:Row[];checkpoints:Point[]}[] = []
const errors: string[] = []
const save = () => Bun.write(file,JSON.stringify({target,version:browser.version(),info,sha256,blocks,pilot,profile,results,errors},null,2))
try {
  console.log(file)
  for (const id of Object.keys(fixtures) as Model[]) {
    if (profile && id!=='whole' && id!=='fox') continue
    const page = await browser.newPage()
    page.on('pageerror',error=>errors.push(error.message))
    const cdp = accelerated ? await page.context().newCDPSession(page) : undefined
    const requests:Record<string,number> = {}
    page.on('request', request=>{
      const path = new URL(request.url()).pathname
      if (/^\/(characters|extensions|decoders)\//.test(path)) requests[path]=(requests[path]??0)+1
    })
    await page.goto(url)
    const initial = await page.evaluate(m=>window.hardening.open(m),id as Model)
    if (info) assert(info.devices.some(d=>initial.gpu.includes(d.driverVendor)) &&
      /Metal/.test(initial.gpu) && !/software|swiftshader|llvmpipe/i.test(initial.gpu),initial.gpu)
    const startup = Object.keys(requests).filter(p=>!p.startsWith('/decoders/'))
    const checkpoints: Point[] = []
    const rows: Row[] = []
    results.push({id,initial,startup,requests,rows,checkpoints})
    if (fixtures[id].animated) assert.deepEqual(startup,[fixtures[id].url])
    for(const n of blocks) {
      const batch = await page.evaluate(n=>window.hardening.run(n),n)
      rows.push(...batch)
      const collect = async () => {
        await cdp?.send('HeapProfiler.collectGarbage')
        await cdp?.send('HeapProfiler.collectGarbage')
      }
      await collect()
      const beforeReset = cdp && await page.evaluate(()=>window.hardening.inspect())
      await page.evaluate(()=>window.hardening.resetBindings())
      await collect()
      const heap = await cdp?.send('Runtime.getHeapUsage')
      const state = await page.evaluate(()=>window.hardening.inspect(true))
      if (beforeReset) {
        // One position array can belong to the current GL binding. Treat
        // any additional array or surviving application object as a failure.
        for (const [name,v] of Object.entries(beforeReset.samples))
          if (v.unique > (name==='loaded.positions'?1:0)) errors.push(id+' held '+name+' '+v.unique)
      }
      const live = cdp ? Object.entries(state.samples).filter(([,v])=>v.live) : []
      checkpoints.push({heap,beforeReset,...state,snapshot:profile && cdp ? await snapshot(cdp) : undefined})
      console.log(id, state.count,heap?.usedSize,beforeReset?.samples['loaded.positions']?.bytes, JSON.stringify(Object.fromEntries(live)))
      if (live.length) errors.push(id+' '+state.count+': retained '+live.map(([k,v])=>k+' '+v.live).join(', '))
      await save()
      assert.equal(state.count,rows.length)
      assert(state.failed && state.aborted)
    }
    assert.equal(rows.at(-1)!.failed,Math.ceil(rows.length/4))
    assert.equal(rows.at(-1)!.aborted,Math.floor((rows.length+2)/4))
    assert(rows.every(r=>r.loaded.geometries>r.released.geometries))
    await page.evaluate(()=>window.hardening.close())
    await page.close()
  }
  await save()
  assert.deepEqual(errors,[])
} catch (error) {
  errors.push(String(error))
  await save()
  throw error
} finally { await browser.close(); server.stop(true) }
