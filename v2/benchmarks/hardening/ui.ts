import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { serve } from '../lab/server'
import { fixtures } from './catalog'

// The v2 manifest marks the package side-effect free. Verify Bun still
// includes both older viewer entry points in their production bundles.
const entries = new Map<string,Blob>()
for (const [url,entry] of [['/playback.js','validation/retention'], ['/before.js','investigation/diagnostic']]) {
  const build=await Bun.build({entrypoints:['benchmarks/'+entry+'.ts'],target:'browser'})
  assert(build.success)
  entries.set(url,build.outputs[0])
}
const server = await serve(0,true,false,entries)
const browser = await chromium.launch({args:['--enable-unsafe-swiftshader','--mute-audio']})
try {
  const page = await browser.newPage()
  const errors:string[] = []
  page.on('pageerror',e=>errors.push(e.message))
  const q = (id:string) => page.locator('#'+id)
  await page.goto(server.url+'endurance')
  await expect(q('status')).toHaveText('Preview passed.',{timeout:15000})
  for(const model of Object.keys(fixtures)) {
    if (await q('model').inputValue()!==model) await q('model').selectOption(model)
    await expect(q('status')).toHaveText('Preview passed.',{timeout:15000})
    assert(await page.evaluate(()=> {
      const c = document.querySelector('canvas')!
      return c.getContext('2d')!.getImageData(0,0,c.width,c.height).data.some((n,i)=>i%4===3 && n>0)
    }))
    if (model==='fox') for(const width of [320,390,768,1280]) {
      await page.setViewportSize({width,height:900})
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0,'Overflow at '+width)
      if(width===390 || width===1280) await page.screenshot({path:'output/hardening/demo-'+width+'.png',fullPage:true})
    }
    await q('start').click()
    await expect(q('status')).toHaveText('All cycles passed.',{timeout:45000})
    await expect(q('failed')).toHaveText('3')
    await expect(q('aborted')).toHaveText('3')
    const [download] = await Promise.all([page.waitForEvent('download'),q('save').click()])
    const data = await Bun.file(await download.path()).json()
    assert.equal(data.model,model)
    assert.equal(data.rows.length,10)
    assert(data.rows.every((r:{loaded:{geometries:number};released:{geometries:number}})=>r.loaded.geometries>r.released.geometries))
    console.log(model,'preview, 10 cycles and export passed')
  }
  await q('count').selectOption('500')
  await q('start').click()
  await q('stop').click()
  await expect(q('status')).toContainText('Stopped')
  await expect(q('start')).toBeEnabled()
  await expect(q('model')).toBeEnabled()
  await page.goto(server.url+'playback')
  const released=await page.evaluate(async ()=>{
    await window.retention.start()
    await window.retention.run(2)
    return window.retention.inspect()
  })
  assert.equal(released.count,2)
  assert.equal(released.clips.clips,0)
  await page.goto(server.url+'baseline')
  assert(await page.evaluate(async ()=>{
    await window.viewer.open('banzi','lazy')
    return window.diagnosis.spans.length>0
  }))
  console.log('Stage 2.5 instrumentation and Stage 3.5 retention bundles passed')
  assert.deepEqual(errors,[])
  console.log('Stop and responsive checks passed')
} finally { await browser.close(); server.stop(true) }
