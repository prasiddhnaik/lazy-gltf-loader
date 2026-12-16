import assert from 'node:assert/strict'
import { snapshot } from '../lab/heap'
import { hardware } from '../lab/browser'
import { serve } from '../lab/server'
import type {} from './retention'

const long = process.argv.includes('--long')
const build = await Bun.build({ entrypoints: [long ? 'benchmarks/validation/retention.ts' : 'benchmarks/motion/retention.ts'], target: 'browser' })
if (!build.success) throw new AggregateError(build.logs)
const server = await serve(0, false, false, new Map([['/playback.js', build.outputs[0]]]))
const { browser, info } = await hardware()
try {
  const page = await browser.newPage()
  const cdp = await page.context().newCDPSession(page)
  await page.goto(server.url + 'playback')
  const initial = await page.evaluate(() => window.retention.start())
  const checkpoints = []
  const counts = long ? [100, 200, 200, 500, 500, 500] : [100, 100, 100]
  for (const n of counts) {
    await page.evaluate(n => window.retention.run(n), n)
    await cdp.send('HeapProfiler.collectGarbage')
    const heap = await cdp.send('Runtime.getHeapUsage')
    const state = await page.evaluate(() => window.retention.inspect())
    console.log(state.count, heap.usedSize, state.refsByKind)
    checkpoints.push({ ...state, heap, ...await snapshot(cdp) })
  }
  const faults = []
  if (long) {
    for (const n of [20, 80]) {
      await page.evaluate(n => window.faults.run(n), n)
      await cdp.send('HeapProfiler.collectGarbage')
      faults.push(await page.evaluate(() => window.faults.inspect()))
    }
    await page.evaluate(() => window.faults.close())
  }
  const output = 'output/retention-' + Date.now() + '.json'
  await Bun.write(output, JSON.stringify({ info, initial, checkpoints, faults }, null, 2) + '\n')
  console.log(output)
  for (const point of faults) {
    console.log('Failed and abandoned', point)
    for (const [key, sample] of Object.entries(point.refsByKind)) assert.equal(sample.live, 0, key)
  }
  for (const point of checkpoints) {
    assert(!Object.values(point.clips).some(Boolean))
    assert.deepEqual(point.scene, checkpoints[0].scene)
    for (const [key, sample] of Object.entries(point.refsByKind)) assert.equal(sample.live, 0, key)
  }
} finally { await browser.close(); server.stop(true) }
