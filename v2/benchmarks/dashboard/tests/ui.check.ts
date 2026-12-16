import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Download, type Page } from '@playwright/test'
import type { Sample } from '../contract'
import type { Double } from './double'

const vehicle = (...names: string[]) => names.map(name => join(import.meta.dirname, '../../../tests/fixtures/vehicle', name))
const host = <T>(page: Page, read: (double: Double) => T) =>
  page.evaluate(`(${read.toString()})(window)`) as Promise<T>
const stage = (page: Page, loader: string) => page.getByRole('region', { name: loader, exact: true })
const state = (page: Page) => page.locator('#status')
const run = async (page: Page, trials = 1) => {
  await page.getByLabel('Trials per loader').fill(String(trials))
  await page.getByRole('button', { name: 'Run comparison' }).click()
  await expect(state(page)).toContainText(/Finished|Stopped/)
}
const text = async (download: Download) => readFile(await download.path(), 'utf8')
const save = async (page: Page, name: string) => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()])
  return text(download)
}

let errors: string[]
test.beforeEach(({ page }) => {
  errors = []
  page.on('pageerror', error => errors.push(error.message))
})
test.afterEach(() => expect(errors).toEqual([]))

test('runs every loader serially, rotates the order and keeps the final poses', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('#comparison')).toContainText('No trials of this model yet')
  await run(page, 3)
  expect(await host(page, ({ calls }) => calls.map(call => call.mode))).toEqual(
    ['stock', 'lazy', 'split', 'lazy', 'split', 'stock', 'split', 'stock', 'lazy'])
  expect(await host(page, double => [double.overlap, double.live])).toEqual([false, 0])
  await expect(state(page)).toHaveText('Finished. 9 trials recorded.')
  for (const loader of ['Stock', 'Lazy v2', 'Separate GLB']) {
    const canvas = stage(page, loader).getByRole('img')
    await expect(canvas).toBeVisible()
    expect(await canvas.evaluate((element: HTMLCanvasElement) =>
      [element.width, element.height, element.getContext('2d')!.getImageData(240, 180, 1, 1).data[3]])).toEqual([480, 360, 255])
  }
  const initial = page.getByRole('row', { name: /^Initial view/ }).first()
  await expect(initial).toContainText('210 ms')
  await expect(initial).toContainText('−48%')
  await expect(page.locator('#gpu')).toContainText('TEST DOUBLE, not a GPU')
  await expect(page.locator('#comparison caption')).toContainText('Cache: double-cache')
  // Live trials never join the recorded matrix.
  await expect(page.locator('#metric-note')).toContainText('60 of 60 runs match')

  const json = JSON.parse(await save(page, 'Export trials as JSON')) as { source: string; samples: Sample[] }
  expect([json.source, json.samples.length, json.samples[0].frameMs.length]).toEqual(['live', 9, 60])
  expect((await save(page, 'Export trials as CSV')).trim().split('\r\n').length).toBe(10)
  await page.getByText('Every live trial').click()
  await expect(page.locator('#live-log tbody tr')).toHaveCount(9)
})

test('reports a failed loader and still runs the others', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => Object.assign(window, { broken: 'lazy' }))
  await run(page, 2)
  await expect(stage(page, 'Lazy v2')).toContainText('Failed: UNSUPPORTED double failure')
  await expect(state(page)).toHaveText('Finished. 4 trials recorded. Failed, so not repeated: Lazy v2.')
  const json = JSON.parse(await save(page, 'Export trials as JSON')) as { failures: { mode: string }[] }
  expect(json.failures.map(failure => failure.mode)).toEqual(['lazy'])
})

test('stops after the current run and locks the setup meanwhile', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => Object.assign(window, { holdMs: 400 }))
  await page.getByRole('button', { name: 'Run comparison' }).click()
  await expect(page.locator('#model')).toBeDisabled()
  await page.getByRole('button', { name: 'Stop after this run' }).click()
  await expect(state(page)).toHaveText('Stopped. 1 trial recorded.')
  await expect(page.getByRole('button', { name: 'Run comparison' })).toBeFocused()
})

test('a single GLB offers stock only', async ({ page }) => {
  await page.goto('/')
  await page.locator('#model').selectOption({ label: 'Single GLB (test)' })
  await expect(stage(page, 'Lazy v2').getByRole('checkbox')).toBeDisabled()
  await run(page)
  expect(await host(page, ({ calls }) => calls.map(call => call.mode))).toEqual(['stock'])
})

test('runs uploaded files with sidecars, a chosen part and a manual pair', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    const revoked: string[] = [], revoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = url => { revoked.push(url); revoke(url) }
    Object.assign(window, { revoked })
  })
  await page.locator('#model').selectOption({ label: 'Your own files…' })
  await expect(page.getByRole('button', { name: 'Run comparison' })).toBeDisabled()

  const picker = page.getByLabel('Choose files')
  await picker.setInputFiles(vehicle('vehicle.gltf', 'body.bin'))
  await expect(page.locator('#own-state')).toContainText('also needs interior.bin, interior.png')
  await picker.setInputFiles(vehicle('interior.bin', 'interior.png'))
  await expect(page.locator('#own-state')).toHaveText('vehicle.gltf is ready with 3 linked files.')
  await expect(stage(page, 'Lazy v2').getByRole('checkbox')).toBeDisabled()
  await page.getByLabel('Optional part').selectOption('Interior')
  await page.getByLabel('Hide the initial scene').check()
  await page.getByLabel('Base GLB').setInputFiles(vehicle('interior.png'))
  await expect(page.locator('#pair-state')).toContainText('interior.png isn’t a GLB file')
  for (const half of ['Base GLB', 'Detail GLB']) await page.getByLabel(half).setInputFiles(vehicle('vehicle.glb'))
  await expect(page.locator('#pair-state')).toHaveText('Both files are ready.')
  await run(page)

  const calls = await host(page, double => double.calls)
  expect(calls.map(call => call.mode)).toEqual(['stock', 'lazy', 'split'])
  expect(calls[1].model).toMatchObject({ optional: 'Interior', swap: true, label: 'vehicle.gltf, optional Interior' })
  expect(Object.keys(calls[1].model.resources!).sort()).toEqual(['body.bin', 'interior.bin', 'interior.png'])
  expect(calls[1].files).toEqual({ url: 4755, 'body.bin': 840, 'interior.bin': 840, 'interior.png': 220, base: 4476, detail: 4476 })
  const revoked = await page.evaluate(() => (window as Window & { revoked?: string[] }).revoked)
  for (const { model } of calls) {
    expect(revoked).toEqual(expect.arrayContaining([model.url, model.base, model.detail, ...Object.values(model.resources!)]))
  }

  await page.getByRole('button', { name: 'Clear all files' }).click()
  await expect(page.getByRole('button', { name: 'Run comparison' })).toBeDisabled()
})

test('takes a dropped folder-style list and a manual pair alone', async ({ page }) => {
  await page.goto('/')
  await page.locator('#model').selectOption('own')
  await page.locator('#drop').evaluate(target => {
    const transfer = new DataTransfer()
    const json = { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ name: 'A', mesh: 0 }] }
    transfer.items.add(new File([JSON.stringify(json)], 'drop.gltf'))
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
  })
  await expect(page.locator('#own-state')).toHaveText('drop.gltf is ready.')
  await page.getByRole('button', { name: 'Clear all files' }).click()
  for (const half of ['Base GLB', 'Detail GLB']) await page.getByLabel(half).setInputFiles(vehicle('vehicle.glb'))
  await expect(page.locator('#pair-state')).toHaveText('Both files are ready.')
  await run(page)
  expect(await host(page, ({ calls }) => calls.map(call => [call.mode, call.model.url]))).toEqual([['split', '']])
})

test('a folder offers a choice between its models', async ({ page }) => {
  await page.goto('/')
  await page.locator('#model').selectOption('own')
  await page.getByLabel('Choose folder').setInputFiles(join(import.meta.dirname, '../../../tests/fixtures/vehicle'))
  await page.getByLabel('Main file').selectOption({ label: 'vehicle/vehicle.gltf' })
  await expect(page.locator('#own-state')).toHaveText('vehicle/vehicle.gltf is ready with 3 linked files.')
})

test('filters, summarizes and exports recorded runs', async ({ page }) => {
  await page.goto('/')
  const groups = page.locator('.ranges tbody')
  await expect(groups).toHaveCount(4)
  await page.getByLabel('Cache').selectOption({ label: 'cold' })
  await page.locator('#filters').getByLabel('Loader').selectOption({ label: 'Lazy v2' })
  await page.locator('#filters').getByLabel('Model').selectOption({ label: 'Vehicle (test)' })
  await expect(groups).toHaveCount(1)
  await expect(groups.locator('tr').last()).toContainText('120 ms140 ms100 ms140 ms')
  await page.getByLabel('Measure').selectOption({ label: 'Frame time' })
  await expect(page.locator('#metric-note')).toContainText('Every frame from every matching sample')
  const json = JSON.parse(await save(page, 'Export matching runs as JSON')) as { filters: object; samples: object[] }
  expect(json.filters).toEqual({ cache: 'cold', mode: 'lazy', model: 'vehicle' })
  expect(json.samples[4]).toMatchObject({ rawExtra: 4 })
  await page.getByText('Raw matching runs').click()
  await expect(page.locator('#recorded-log tbody tr')).toHaveCount(5)
})

test('says so when the server has nothing to give', async ({ page }) => {
  await page.goto('/?no-engine&no-models&no-samples')
  await expect(page.locator('#notice')).toContainText('measurement engine didn’t load')
  await expect(page.locator('#notice')).toContainText('/models.json answered with status 404')
  await expect(page.locator('#ranges')).toContainText('Recorded runs didn’t load')
  await expect(page.locator('#own')).toBeVisible()
  await page.goto('/?empty')
  await expect(page.locator('#ranges')).toContainText('No runs recorded yet')
  await page.goto('/?dirty')
  await expect(page.locator('#metric-note')).toContainText('1 incomplete entry was left out')
})

test('frame strips answer to the keyboard', async ({ page }) => {
  await page.goto('/')
  await run(page)
  const strip = page.getByRole('slider', { name: 'Lazy v2 frame times' })
  await strip.focus()
  await page.keyboard.press('End')
  await expect(strip).toHaveAttribute('aria-valuetext', 'Frame 60: 18 ms')
  await page.keyboard.press('ArrowLeft')
  await expect(strip).toHaveAttribute('aria-valuenow', '59')
})

for (const width of [320, 390, 768, 1280]) test(`fits ${width}px without sideways scrolling`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/')
  await run(page)
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  expect(await overflow()).toBeLessThanOrEqual(0)
  await page.locator('#model').selectOption('own')
  expect(await overflow()).toBeLessThanOrEqual(0)
  const { SHOTS } = process.env
  if (!SHOTS) return
  await page.screenshot({ path: `${SHOTS}/own-${width}.png`, fullPage: true })
  await page.locator('#model').selectOption('0')
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.screenshot({ path: `${SHOTS}/run-${colorScheme}-${width}.png`, fullPage: true })
  }
})
