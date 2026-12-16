import assert from 'node:assert/strict'
import { chromium, webkit, expect } from '@playwright/test'
import { hardware } from '../lab/browser'
import { serve } from '../lab/server'
import { variants } from '../../tests/extensions/resources.json'
import manifest from '../../package.json'
import type {} from './client'

// Substitute the exact ESM member of the local archive, leaving all Three
// imports to the application. The interactive dashboard normally uses src.
const bytes = await Bun.file('output/lazy-gltf-loader-' + manifest.version + '.tgz').bytes()
const files = await new Bun.Archive(bytes).files()
const esm = await files.get('package/dist/index.js')!.text()
let replaced = 0
const bundle = await Bun.build({
  entrypoints:['benchmarks/compression/client.ts'],target:'browser',
  plugins:[{name:'packed-loader',setup(build) {
    build.onLoad({filter:/\/v2\/src\/index\.ts$/},()=>{
      replaced++
      return {contents:esm,loader:'js'}
    })
  }}],
})
assert(bundle.success && bundle.outputs.length === 1)
assert.equal(replaced,1,'Must use the packed entry point')
const target = process.argv[2] ?? 'software'
assert(['chrome','brave','software','webkit'].includes(target))
const accelerated = ['chrome','brave'].includes(target)
if (target === 'chrome') process.env.LAB_BROWSER = chromium.executablePath()
const { browser, info } = accelerated ? await hardware() : {
  browser:target === 'webkit' ? await webkit.launch() :
    await chromium.launch({args:['--mute-audio','--enable-unsafe-swiftshader']}),info:null,
}
const server = await serve(0,true,false,new Map([['/compression.js',bundle.outputs[0]]]))
const runs = []
try {
  for (const [name, fixture] of Object.entries(variants)) {
    const page = await browser.newPage({viewport:{width:1280,height:920}})
    const errors: string[] = []
    page.on('pageerror',e=>{console.error(e); errors.push(e.message)})
    page.on('console',m=>{ if(m.type()==='error') console.error(m.text()) })
    const q = (id: string) => page.locator('#'+id)
    await page.goto(server.url+'compression?model='+name)
    await expect(q('status')).toContainText('Body visible',{timeout:15000})
    const gpu = await page.evaluate(()=>window.compression.gpu)
    if (accelerated) assert(info?.devices.some(d=>d.driverVendor && gpu.includes(d.driverVendor))
      && !/software|swiftshader|llvmpipe/i.test(gpu),gpu)
    await q('load').click()
    await expect(q('status')).toContainText('Interior mounted',{timeout:15000})
    if (name==='combined') {
      const [download] = await Promise.all([page.waitForEvent('download'),q('export').click()])
      const data = await Bun.file(await download.path()).json()
      assert.equal(data.model,name)
      assert.equal(data.steps.length,2)
      for (const width of [320,390,800,1280]) {
        await page.setViewportSize({width,height:920})
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0)
        if (width===390 || width===1280)
          await page.screenshot({path:'output/stage4/'+target+'-'+width+'.png',fullPage:true})
      }
    }
    await q('detach').click()
    await expect(q('load')).toHaveText('Remount interior')
    await q('load').click()
    await expect(q('release')).toBeEnabled()
    await q('release').click()
    await expect(q('status')).toContainText('Interior released')
    const count = accelerated ? 50 : 2
    const steps = await page.evaluate(async count=>{
      const {act,history} = window.compression
      for(let i=1;i<count;i++) {
        for (const action of ['Load','Detach','Remount','Release'] as const) {
          const result = await act(action)
          if (result.error) throw Error(result.error)
        }
      }
      return history
    },count)
    const [base] = steps
    assert.equal(steps.length,count*4+1)
    const names = (s:typeof base)=>s.resources.filter(r=>!r.decoder).map(r=>r.file).sort()
    const expected = (branch:string)=>fixture.resources.filter(r=>r.branch===branch).map(r=>r.uri).sort()
    assert.deepEqual(names(base),['vehicle.gltf',...expected('Body')].sort())
    assert.equal(base.node,undefined)
    const ids = new Set<string>()
    const memory = (s:typeof base)=>[s.geometries,s.textures]
    for (let i=1; i<steps.length; i+=4) {
      const [load,detach,remount,release]=steps.slice(i,i+4)
      assert.deepEqual(names(load),expected('Interior'))
      assert(load.node && !ids.has(load.node))
      ids.add(load.node)
      assert.equal(detach.node,undefined)
      assert.equal(remount.node,load.node)
      assert.equal(release.node,undefined)
      for(const s of [detach,remount,release]) assert.deepEqual(s.resources,[])
      assert(load.geometries>base.geometries && load.textures>base.textures)
      for(const s of [load,detach,remount]) assert.deepEqual(memory(s),memory(steps[1]))
      assert.deepEqual(memory(release),memory(base))
    }
    assert.deepEqual(errors,[])
    console.log(name,gpu,ids.size,'cycles',memory(base),'→',memory(steps[1]),'→',memory(steps.at(-1)!))
    runs.push({name,gpu,count,steps})
    await page.close()
  }
  const output = 'output/stage4/'+target+'.json'
  await Bun.write(output,JSON.stringify({target,version:browser.version(),info,
    sha256:Bun.SHA256.hash(bytes,'hex'),runs},null,2)+'\n')
  console.log(output)
} finally { await browser.close(); server.stop(true) }
