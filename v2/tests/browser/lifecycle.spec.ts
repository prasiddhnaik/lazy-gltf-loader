import type { Mesh, MeshStandardMaterial } from 'three'
import { expect, test } from '@playwright/test'
import { banzi, vehicle } from '../manifest'
import { record, start, watch } from './support'

for (const asset of ['vehicle', 'banzi'] as const) {
  test(`${asset} releases and reloads 50 times without renderer growth`, async ({ page }) => {
    test.setTimeout(120_000)
    const net = watch(page)
    await start(page, asset, 'lazy')
    const spec = asset === 'vehicle' ? vehicle : banzi
    const result = await page.evaluate(async ({ initial, optional }) => {
      const { session, resources, graph, select, frame, snapshot } = window.viewer
      const base = resources()
      const cycles = []
      const roots = new Set<string>()
      const unique = new Set<string>()
      let reference: string | undefined
      for (let i = 0; i < 50; i++) {
        const node = await session.loadNode(optional)
        roots.add(node.uuid)
        select(optional)
        await frame()
        const loaded = resources()
        const { mounts } = graph()
        if (mounts.length !== 1 || mounts[0].id !== node.uuid) throw Error('Unexpected branch mount')
        for (const id of loaded.textureIds) if (!base.textureIds.includes(id)) unique.add(id)
        if (!reference) reference = snapshot().pixels
        if (i === 49 && snapshot().pixels !== reference) throw Error('Reload changed the image')

        session.detach(optional)
        if (node.parent || graph().mounts.length) throw Error('Detach left a mounted branch')
        const retained = resources().allocated
        const same = await session.loadNode(optional)
        if (same !== node || graph().mounts.length !== 1) throw Error('Remount lost branch identity')
        session.release(optional)
        if (node.parent || graph().mounts.length) throw Error('Release left a mounted branch')
        select(initial)
        await frame()
        const remaining = resources()
        if (remaining.geometryIds.join() !== base.geometryIds.join() ||
            remaining.textureIds.join() !== base.textureIds.join()) throw Error('Base resources changed')
        cycles.push({ loaded: loaded.allocated, retained, released: remaining.allocated })
      }
      session.scene.removeFromParent()
      session.dispose()
      session.dispose()
      return { base: base.allocated, cycles, roots: roots.size, unique: unique.size, final: resources().allocated }
    }, spec)
    await record(`lifecycle-${asset}`, { ...result, net })
    expect(result.roots).toBe(50)
    expect(result.unique).toBe(50)
    expect(result.cycles).toHaveLength(50)
    for (const cycle of result.cycles) {
      expect(cycle.loaded).toEqual({
        geometries: result.base.geometries + (asset === 'vehicle' ? 1 : 0),
        textures: result.base.textures + 1,
      })
      expect(cycle.retained).toEqual(cycle.loaded)
      expect(cycle.released).toEqual(result.base)
    }
    expect(result.final).toEqual({ geometries: 0, textures: 1 })
    for (const file of spec.startup) expect(net.count(file)).toBe(1)
    for (const file of spec.delayed) expect(net.count(file)).toBe(50)
    expect(net.failed).toEqual([])
  })
}

test('one canceled caller leaves the in-flight binary usable by another', async ({ page }) => {
  const net = watch(page)
  await start(page, 'vehicle', 'lazy')
  await page.route('**/interior.bin', async route => {
    await page.evaluate(() => window.dispatchEvent(new Event('cancel-first')))
    await route.continue()
  })
  const outcome = await page.evaluate(async name => {
    const { session, graph } = window.viewer
    const controller = new AbortController()
    window.addEventListener('cancel-first', () => controller.abort(), { once: true })
    const first = session.loadNode(name, { signal: controller.signal }).then(() => 'resolved', e => e.name)
    const second = session.loadNode(name)
    const error = await first
    const mounted = await second
    return { error, id: mounted.uuid, mounts: graph().mounts }
  }, vehicle.optional)
  await record('cancellation', { outcome, net })
  expect(outcome.error).toBe('AbortError')
  expect(outcome.mounts).toEqual([{ id: outcome.id, parent: vehicle.parent }])
  expect(net.count('interior.bin')).toBe(1)
  expect(net.failed).toEqual([])
})

test('closes only the released bitmap and keeps the shared image readable', async ({ page }) => {
  await start(page, 'banzi', 'lazy')
  const widths = await page.evaluate(async () => {
    const { session } = window.viewer
    const initial = await session.loadNode('FENDI_PAIZI')
    const second = await session.loadNode('FENDI_PAIZI.001')
    const get = (m: Mesh) => (m.material as MeshStandardMaterial).map!.image as ImageBitmap
    const [blue, common] = second.children.map(child => get(child as Mesh))
    const shared = get(initial.children[1] as Mesh)
    session.detach('FENDI_PAIZI.001')
    const retained = blue.width
    session.release('FENDI_PAIZI.001')
    const released = blue.width, kept = common.width
    session.scene.removeFromParent()
    session.dispose()
    return { retained, released, kept, commonClosed: shared.width, shared: shared === common }
  })
  expect(widths.retained).toBeGreaterThan(0)
  expect(widths.kept).toBeGreaterThan(0)
  expect(widths.shared).toBe(true)
  expect(widths.released).toBe(0)
  expect(widths.commonClosed).toBe(0)
})

test('a bitmap held by the application cache survives release and disposal', async ({ page }) => {
  await page.goto('/')
  const widths = await page.evaluate(async () => {
    const viewer = window.viewer
    viewer.cache.enabled = true
    await viewer.open('vehicle', 'lazy')
    const node = await viewer.session.loadNode('Interior') as Mesh
    const bitmap = (node.material as MeshStandardMaterial).map!.image as ImageBitmap
    viewer.session.release('Interior')
    const afterRelease = bitmap.width
    viewer.session.scene.removeFromParent()
    viewer.session.dispose()
    const afterDispose = bitmap.width
    viewer.cache.clear()
    viewer.cache.enabled = false
    bitmap.close()
    return [afterRelease, afterDispose]
  })
  expect(widths).toEqual([64, 64])
})
