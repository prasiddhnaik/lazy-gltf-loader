import { expect, test, type Browser } from '@playwright/test'
import { readSource } from './source'
import { open, record, urls } from './support'

/** A fresh context has an empty cache. Requests are observed, never intercepted. */
async function visit(browser: Browser, url: string, animated: boolean) {
  const context = await browser.newContext(), page = await context.newPage(), { requested, messages } = await open(page)
  const clips = await page.evaluate(async ([u, full]) => full
    ? await window.animation.countClips(u)
    : (await window.animation.edited(u, 'static')).clips, [url, animated] as const)
  const timings = await page.evaluate(() => (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter(e => e.name.endsWith('.bin')).map(e => ({ file: e.name.split('/').pop()!, body: e.encodedBodySize, transfer: e.transferSize })))
  await context.close()
  return { clips, requested: requested.filter(f => f.endsWith('.bin')).sort(), timings, messages }
}

// The same stock loader with and without the animation list. What the static
// load never requests is the most that clip selection could ever defer.
for (const [name, url, all, startup] of [
  ['rig-separate', urls.separate, ['rig-mesh.bin', 'rig-motion.bin'], ['rig-mesh.bin']],
  ['rig-shared', urls.shared, ['rig.bin'], ['rig.bin']],
  ['banzi2', urls.banzi, ['banzi2.bin'], ['banzi2.bin']],
] as const) {
  test(`transfer ${name}`, async ({ browser }) => {
    const bytes = (await readSource(url)).keyframeBytes()
    const full = await visit(browser, url, true), still = await visit(browser, url, false)
    const deferrable = all.filter(f => !still.requested.includes(f)).reduce((sum, f) => sum + bytes[f].total, 0)
    await record(`transfer-${name}`, { url, bytes, full, still, deferrable })

    expect(full.requested).toEqual(all)
    expect(still.requested).toEqual(startup)
    expect(full.timings.map(t => t.file).sort()).toEqual(all)
    expect(still.timings.map(t => t.file).sort()).toEqual(startup)
    expect([full.clips, still.clips]).toEqual([3, 0])
    for (const { file, body, transfer } of [...full.timings, ...still.timings]) {
      expect(body, file).toBe(bytes[file].total)
      expect(transfer, `${file} came over the network`).toBeGreaterThan(body)
    }
    expect(deferrable).toBe(name === 'rig-separate' ? bytes['rig-motion.bin'].keyframes : 0)
    expect(Object.values(bytes).reduce((sum, b) => sum + b.keyframes, 0)).toBeGreaterThan(0)
    expect([...full.messages, ...still.messages]).toEqual([])
  })
}
