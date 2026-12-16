import { expect, test, type Page } from '@playwright/test'
import { banzi, vehicle } from '../manifest'
import { differentPixels, look, record, start, watch } from './support'

// These tests route one request, which turns off the browser cache. Timings and
// transfer sizes must come from the other tests.
const failOnce = (page: Page, name: string) => page.route(`**/${name}`, route => route.abort('failed'), { times: 1 })
const activate = (page: Page) => page.evaluate(() =>
  window.viewer.activate().then(() => ({ ok: true, error: '' }), (e: unknown) => ({ ok: false, error: String(e) })))

test('lazy session recovers after interior.bin fails once', async ({ page, browser, baseURL }) => {
  const controlContext = await browser.newContext({ baseURL }), control = await controlContext.newPage()
  await start(control, 'vehicle', 'eager')
  await control.evaluate(() => window.viewer.activate())
  const stock = await look(control)
  await controlContext.close()

  await page.bringToFront()
  const net = watch(page)
  await failOnce(page, 'interior.bin')
  await start(page, 'vehicle', 'lazy')
  const first = await activate(page), failed = [...net.failed], between = await look(page)
  const second = await activate(page), after = await look(page)
  await record('fault-lazy-interior-bin', { first, second, net, between, after })

  expect(first.ok).toBe(false)
  expect(failed).toEqual(['interior.bin'])
  expect(between.mounts).toEqual([])
  expect(second).toEqual({ ok: true, error: '' })
  expect(net.count('interior.bin')).toBe(2)
  expect(net.count('vehicle.gltf'), 'same session').toBe(1)
  expect(net.count('body.bin'), 'same session').toBe(1)
  expect(after.mounts).toHaveLength(1)
  expect(after.mounts[0].parent).toBe(vehicle.parent)
  expect(after.tree).toEqual(stock.tree)
  expect(differentPixels(after, stock)).toBe(0)
})

test('retrying the blue variant reuses the live geometry and common maps', async ({ page }) => {
  const net = watch(page)
  const [blue] = banzi.delayed
  await failOnce(page, blue)
  await start(page, 'banzi', 'lazy')
  const before = await look(page)
  const first = await activate(page)
  expect(first.ok).toBe(false)
  expect(net.failed).toEqual([blue])
  expect((await look(page)).mounts).toEqual([])
  const second = await activate(page)
  const after = await look(page)
  await record('retry-banzi', { net, first, second, before, after })
  expect(second.ok).toBe(true)
  expect(net.count(blue)).toBe(2)
  expect(net.count('banzi2.bin')).toBe(1)
  expect(net.count('FINDI_TOUMING01_Basecoler.png')).toBe(1)
  expect(net.count('FINDI_TOUMING01_nomarl1.jpg')).toBe(1)
  expect(after.mounts).toHaveLength(1)
  expect(after.geometryIds).toEqual(before.geometryIds)
  expect(after.textureIds).toEqual(expect.arrayContaining(before.textureIds))
  expect(after.decoded.textures).toBe(before.decoded.textures + 1)
  expect(after.allocated.geometries).toBe(before.allocated.geometries)
  expect(after.allocated.textures).toBe(before.allocated.textures + 1)
  expect(differentPixels(before, after)).toBeGreaterThan(500)
})

interface V1Gltf { scene: { getObjectByName(name: string): object | undefined }; parser: { lazyNode(name: string): Promise<object> } }
interface V1Window {
  THREE: { REVISION: string }
  LazyGLTFLoader: { LazyGLTFLoader: new () => { loadAsync(url: string, cfg: { exclude: string[] }): Promise<V1Gltf> } }
}

// An observation of the published loader. Its retry result is recorded, not required.
test('v1 outcome after interior.bin fails once', async ({ page }) => {
  const net = watch(page)
  await failOnce(page, 'interior.bin')
  await page.goto('/legacy')
  const outcome = await page.evaluate(async ({ url, optional }) => {
    const { THREE, LazyGLTFLoader } = window as unknown as V1Window
    const gltf = await new LazyGLTFLoader.LazyGLTFLoader().loadAsync(url, { exclude: [optional] })
    const attempt = () => gltf.parser.lazyNode(optional).then(
      () => ({ ok: true, error: '' }), (e: unknown) => ({ ok: false, error: String(e) }))
    const first = await attempt(), second = await attempt()
    return { revision: THREE.REVISION, first, second, mounted: !!gltf.scene.getObjectByName(optional) }
  }, vehicle)
  const result = { ...outcome, requests: net.count('interior.bin'), net }
  await record('fault-v1-interior-bin', result)
  test.info().annotations.push({ type: 'v1 outcome', description: JSON.stringify(result) })
  expect(outcome.revision).toBe('129')
  expect(net.failed).toEqual(['interior.bin'])
  expect(outcome.first.ok).toBe(false)
})

// The static prototype rejects incomplete core maps before mounting.
for (const mode of ['eager', 'lazy'] as const) {
  test(`${mode} missing texture observation`, async ({ page }) => {
    const net = watch(page), errors: string[] = []
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await failOnce(page, 'interior.png')
    await start(page, 'vehicle', mode)
    const first = await activate(page), afterFirst = await look(page)
    const second = await activate(page), afterSecond = await look(page)
    await record(`missing-texture-${mode}`, { first, second, net, requests: net.count('interior.png'), errors, afterFirst, afterSecond })
    expect(net.failed).toEqual(['interior.png'])
    if (mode === 'lazy') {
      expect(first.ok).toBe(false)
      expect(first.error).toContain('interior.png')
      expect(afterFirst.mounts).toHaveLength(0)
      expect(net.count('interior.png')).toBe(2)
      expect(net.count('vehicle.gltf')).toBe(1)
      expect(second.ok).toBe(true)
      expect(afterSecond.mounts).toHaveLength(1)
      expect(afterSecond.optionalMaps).toEqual(['Fabric', 'Fabric'])
    } else {
      expect(first.ok).toBe(true)
      expect(afterFirst.optionalMaps).toEqual([])
    }
  })
}
