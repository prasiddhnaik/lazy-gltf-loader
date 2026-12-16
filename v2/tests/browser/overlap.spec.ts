import { expect, test } from '@playwright/test'
import { record } from './support'
import type {} from './overlap-client'

for (const fault of ['release','abort','partial','switch','texture'] as const) {
  test('late mesh cannot return a closed bitmap after ' + fault, async ({ page }) => {
    if (fault === 'partial') await page.route('**/failed.bin', route => route.fulfill({ status:503 }))
    await page.goto('/overlap')
    const result = await page.evaluate(f => window.overlapProbe(f), fault)
    await record('overlap-' + fault, result)
    if (fault === 'partial') expect(result.error).toContain('failed.bin')
    else expect(result.error).toBe(fault === 'abort' ? 'AbortError' : 'RELEASED')
    expect(result.covered).toBeGreaterThan(1000)
    expect(result.colors).toBeGreaterThan(5)
    expect(result.width).toBeGreaterThan(0)
    expect(result).toMatchObject({ oldWidth:0, newWidth:result.width, fresh:true, changed:0,
      late:false, sharedTextureWidth:result.width, remaining:result.baseline })
  })
}

for (const kind of ['instanced','plugin','skin','lines'] as const) {
  test('bitmap lifetime follows the final material for ' + kind, async ({ page }) => {
    if (kind === 'instanced' || kind === 'plugin')
      await page.route('**/interior.bin', route => route.fulfill({status:503}))
    await page.goto('/overlap')
    const result = await page.evaluate(k => window.materialProbe(k), kind)
    await record('material-' + kind, result)
    if (kind === 'instanced') expect(result.instanced).toBe(true)
    expect(result).toMatchObject({live:64, closed:0, fresh:true, reloaded:64})
  })
}
