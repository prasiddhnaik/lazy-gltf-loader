import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { hardware } from './browser'
import { serve } from './server'
import type { Trial } from './summary'

// End-to-end acceptance with the real GPU, loaders, offline file selection,
// browser download events and the saved matrix. No timing claims from this test.
const server = await serve(0, true)
const { browser } = await hardware()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } })
  const errors: string[] = [], external: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (!request.url().startsWith(server.url.href) && !/^(blob|data):/.test(request.url())) external.push(request.url())
  })
  const save = async (id: string) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#' + id).click()])
    return Bun.file(await file.path()).text()
  }
  await page.goto(server.url.href)
  const model = page.locator('#model')
  const run = async (total: number) => {
    await page.locator('#trials').fill('1')
    const result = page.locator('#status')
    await page.locator('#run').click()
    await expect(result).toHaveText('Finished. ' + total + ' trial' + (total === 1 ? '' : 's') + ' recorded.', { timeout: 30000 })
  }
  await expect(page.locator('#metric-note')).toContainText('1,200 of 1,200 runs match')
  await page.screenshot({ path: 'output/dashboard-start.png' })
  const history: Trial[] = JSON.parse(await save('recorded-json')).samples
  assert.equal(history.length, 1200)
  assert(history.every(r => r.acceleration === 'hardware' && r.frameMs.length >= 6))
  assert.equal((await save('recorded-csv')).trim().split('\r\n').length, 1201)
  await page.locator('select[name=cache]').selectOption({ label: 'warm' })
  await expect(page.locator('#metric-note')).toContainText('600 of 1,200 runs match')
  const warm: Trial[] = JSON.parse(await save('recorded-json')).samples
  assert.equal(warm.length, 600)
  assert(warm.every(row => row.cache === 'warm' && !row.initialBytes && !row.activationBytes))
  await model.selectOption({ label: 'Toy car' })
  await run(3)
  await expect(page.locator('.stage canvas[role=img]')).toHaveCount(3)
  assert(await page.locator('.stage canvas').evaluateAll(canvases => canvases.every(c => {
    const ctx = (c as HTMLCanvasElement).getContext('2d')
    return ctx?.getImageData(0, 0, 480, 360).data.some(v => v)
  })))
  await page.evaluate(() => window.scrollTo(0,0))
  await page.screenshot({ path: 'output/dashboard.png' })
  for (const width of [320, 390, 820, 1440]) {
    await page.setViewportSize({ width, height: 990 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
    if (width === 390) await page.screenshot({ path: 'output/dashboard-phone.png' })
  }
  await page.locator('#recorded').scrollIntoViewIfNeeded()
  await page.locator('#recorded').screenshot({ path: 'output/recorded.png' })
  await model.selectOption('own')
  const folder = 'output/lab-assets/vehicle/'
  await page.locator('#pick-files').setInputFiles(['scene.gltf','body.bin'].map(f => folder + f))
  await expect(page.locator('#own-state')).toContainText('also needs')
  await page.locator('#pick-files').setInputFiles(['interior.bin','interior.png'].map(f => folder + f))
  await expect(page.locator('#own-state')).toContainText('is ready')
  await page.locator('#part').selectOption('Interior')
  await page.locator('#base').setInputFiles(folder + 'base.glb')
  await page.locator('#detail').setInputFiles(folder + 'detail.glb')
  await expect(page.locator('#pair-state')).toContainText('Both files are ready')
  await run(3)
  const live = JSON.parse(await save('live-json'))
  assert.equal(live.samples.length, 6)
  assert.deepEqual(live.failures, [])
  const [stock, lazy, split, uploaded, lazyUpload] = live.samples
  assert.equal(lazy.cache, 'no-store')
  assert(stock.initialBytes > lazy.initialBytes && lazy.initialBytes > 0 && lazy.activationBytes > 0)
  assert(split.initialBytes > 0 && split.activationBytes > 0)
  assert(uploaded.initialFileBytes > lazyUpload.initialFileBytes)
  assert.equal(lazyUpload.activationFileBytes, 840 + 220)
  await expect(page.locator('#comparison')).toContainText('New files for activation')
  for (const triplet of [live.samples.slice(0,3), live.samples.slice(3)]) {
    assert.equal(new Set(triplet.map((s: Trial) => s.hash)).size, 1)
    assert.equal(new Set(triplet.map((s: Trial) => s.initial.hash)).size, 1)
  }
  assert.equal((await save('live-csv')).trim().split('\r\n').length, 7)
  await page.getByRole('button', { name: 'Clear all files' }).click()
  await page.locator('#pick-files').setInputFiles(folder + 'base.glb')
  await expect(page.locator('#own-state')).toContainText('is ready')
  await run(1)
  const last = JSON.parse(await save('live-json')).samples.at(-1)
  assert.equal(last.mode, 'stock')
  assert.equal(last.activationMs, null)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  console.log('Dashboard passed: 1200 observations, warm filter, four viewport widths, GLTF sidecars, split pair, GLB and both exports.')
} finally {
  await browser.close()
  server.stop(true)
}
