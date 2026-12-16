import { cpus, platform, release } from 'node:os'
import { expect, test, type Page } from '@playwright/test'
import { look, record, start, transfers } from '../tests/browser/support'
import type { Asset, Mode } from '../tests/browser/client'

// Nothing here routes requests, because routing turns off the browser cache.
const samples = 10
const cases = [
  ['banzi', 'eager'], ['banzi', 'lazy'], ['vehicle', 'eager'], ['vehicle', 'lazy'], ['vehicle', 'glb'],
] as const satisfies readonly (readonly [Asset, Mode])[]

async function measure(page: Page, asset: Asset, mode: Mode) {
  // Pixels are read after each timed section ends.
  const observe = async () => {
    const { covered, colors, decoded, allocated, mounts } = await look(page)
    expect(covered, 'rendered pixels').toBeGreaterThan(1000)
    return { covered, colors, decoded, allocated, mounts: mounts.length }
  }
  const open = await start(page, asset, mode)
  const initial = await observe(), startupAssets = await transfers(page)
  const activation = await page.evaluate(() => window.viewer.activate())
  const activated = await observe(), activationAssets = (await transfers(page)).slice(startupAssets.length)
  expect(initial.mounts).toBe(mode === 'lazy' ? 0 : 1)
  expect(activated.mounts).toBe(1)
  expect(startupAssets.length).toBeGreaterThan(0)
  expect(activationAssets.length).toBe(mode === 'lazy' ? (asset === 'banzi' ? 1 : 2) : 0)
  return { open, initial, startupAssets, activation, activated, activationAssets }
}

for (const [asset, mode] of cases) {
  test(`bench ${mode === 'glb' ? 'eager glb' : mode} ${asset}`, async ({ browser, baseURL }) => {
    test.setTimeout(30_000 + samples * 20_000)
    const runs: ({ phase: 'pilot' | 'cold' | 'prime' | 'warm'; index: number } & Awaited<ReturnType<typeof measure>>)[] = []
    let gpu = 'unknown'
    try {
      // The pilot absorbs browser and GPU process startup. Leave it out of results.
      for (let index = -1; index < samples; index++) {
        const context = await browser.newContext({ baseURL }), page = await context.newPage()
        runs.push({ phase: index < 0 ? 'pilot' : 'cold', index, ...await measure(page, asset, mode) })
        gpu = await page.evaluate(() => window.viewer.gpu())
        await context.close()
      }
      const context = await browser.newContext({ baseURL }), page = await context.newPage()
      for (let index = -1; index < samples; index++)
        runs.push({ phase: index < 0 ? 'prime' : 'warm', index, ...await measure(page, asset, mode) })
      await context.close()
    } finally {
      await record(`bench-${asset}-${mode}`, {
        asset, mode, samples, gpu, browser: browser.version(), node: process.version,
        machine: `${platform()} ${release()} ${cpus()[0]?.model}`, runs,
      })
    }
    // Check that the cache really was cold or warm, so the labels can be trusted.
    for (const run of runs) for (const entry of [...run.startupAssets, ...run.activationAssets]) {
      const warm = run.phase === 'warm'
      expect(entry.transferSize > 0, `${run.phase} ${run.index} ${entry.url}`).toBe(!warm)
    }
  })
}
