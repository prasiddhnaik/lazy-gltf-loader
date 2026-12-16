// Establish how many NetworkResourcesData records a sequence of ordinary
// fetch calls leaves on this Playwright connection, without Three or a scene.
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { hardware } from '../lab/browser'
import { snapshot } from '../lab/heap'

process.env.LAB_BROWSER=chromium.executablePath()
const {browser,info} = await hardware()
let hits = 0
const body = new Uint8Array(4096)
const server = Bun.serve({
  hostname:'127.0.0.1',port:0,
  fetch(request) {
    if (new URL(request.url).pathname === '/data') {
      hits++
      return new Response(body,{headers:{'Cache-Control':'no-store'}})
    }
    return new Response('<!doctype html><body></body>',{headers:{'Content-Type':'text/html'}})
  },
})
try {
  const page=await browser.newPage()
  await page.goto(server.url.href)
  const cdp=await page.context().newCDPSession(page)
  const points=[]
  let total=0
  for (const n of [25,75,400,500,1000]) {
    await page.evaluate(async n=>{
      for (let i=0;i<n;i++) {
        const bytes=await (await fetch('/data')).arrayBuffer()
        if (bytes.byteLength!==4096) throw Error('Unexpected transfer')
        performance.clearResourceTimings()
      }
    },n)
    total+=n
    assert.equal(hits,total)
    await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('HeapProfiler.collectGarbage')
    const heap=await cdp.send('Runtime.getHeapUsage')
    const summary=await snapshot(cdp)
    const records=summary.byName['blink::NetworkResourcesData::ResourceData']
    console.log(hits,records,heap.usedSize,heap.embedderHeapUsedSize)
    points.push({hits,records,heap,summary})
  }
  await Bun.write('output/hardening/network.json',JSON.stringify({info,points},null,2)+'\n')
} finally {await browser.close();server.stop(true)}
