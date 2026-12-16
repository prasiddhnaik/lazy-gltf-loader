import { expect, test } from '@playwright/test'
import { record } from '../browser/support'
import { act, brief, expectSame, load, look, open, pixelError, resources, stock, variants, visit, watch } from './support'

const ktx2 = (name: string) => name === 'ktx2' || name === 'combined'

for (const name of variants) {
  test(`${name} loads Interior on demand and matches stock r187`, async ({ page }) => {
    const { bodyOnly, complete } = await stock(page, name)
    const uncompressed = await stock(page, 'source')
    const net = watch(page), optional = resources(name, 'Interior')
    await visit(page)
    expect(await open(page, name, 'lazy')).toBe('')
    const before = await look(page), initial = [...net.requested]
    const error = await load(page), after = await look(page)
    await record(`extensions-parity-${name}`, {
      error, net, initial, before: brief(before), after: brief(after), eager: brief(complete),
      toSource: pixelError(after, uncompressed.complete),
    })

    expect(initial.sort()).toEqual(['vehicle.gltf', ...resources(name, 'Body')].sort())
    expect(before.interior, 'Interior is absent').toBeUndefined()
    expect(pixelError(before, bodyOnly).different).toBe(0)
    expect(error).toBe('')
    expect(net.requested.slice(initial.length).sort()).toEqual([...optional].sort())
    expect(net.failed).toEqual([])
    expectSame(after, complete)
    expect(pixelError(after, before).different, 'Interior is drawn').toBeGreaterThan(1000)

    // The picture also matches the uncompressed vehicle. Meshopt is lossless.
    const toSource = pixelError(after, uncompressed.complete)
    if (name === 'meshopt') expect(toSource.different).toBe(0)
    else expect(toSource.mean).toBeLessThan(1)
    const [, interior] = after.tree!.children[0].children
    const { map } = interior.mesh!.materials[0]
    expect(map).toMatchObject({ width: 64, height: 64, compressed: ktx2(name), ...ktx2(name) && { mips: 7 } })
  })

  test(`${name} remounts, releases, reloads and reopens with the caller's decoders`, async ({ page }) => {
    const { bodyOnly, complete } = await stock(page, name)
    const net = watch(page), optional = resources(name, 'Interior')
    await visit(page)
    expect(await open(page, name, 'lazy')).toBe('')
    const base = await look(page)
    expect(await load(page)).toBe('')
    const loaded = await look(page)
    await act(page, 'detach')
    const detached = await look(page)
    expect(await load(page)).toBe('')
    const remounted = await look(page), remountRequests = [...net.requested]
    await act(page, 'release')
    const released = await look(page)
    expect(await load(page)).toBe('')
    const reloaded = await look(page)
    await act(page, 'dispose')
    const closed = await look(page)
    expect(await open(page, name, 'lazy')).toBe('')
    expect(await load(page)).toBe('')
    const fresh = await look(page)
    const steps = { base, loaded, detached, remounted, released, reloaded, closed, fresh }
    await record(`extensions-lifecycle-${name}`, {
      net, remountRequests, ...Object.fromEntries(Object.entries(steps).map(([key, step]) => [key, brief(step)])),
    })

    const first = [...loaded.interior!.geometries, ...loaded.interior!.textures]
    const second = [...reloaded.interior!.geometries, ...reloaded.interior!.textures]
    const body = loaded.body.geometries

    // Detach keeps everything. Remount costs no request and no decode.
    expect(detached.interior).toBeUndefined()
    expect(pixelError(detached, bodyOnly).different).toBe(0)
    expect(detached.disposed).toEqual([])
    expect(remounted.interior).toEqual(loaded.interior)
    for (const file of optional) expect(remountRequests.filter(r => r === file), file).toHaveLength(1)
    expectSame(remounted, complete)

    // Release frees exactly the branch. Reload fetches and decodes it again.
    expect(pixelError(released, bodyOnly).different).toBe(0)
    expect(released.disposed.sort(), 'released resources').toEqual([...first].sort())
    expect(released.allocated, 'renderer memory after release').toEqual(base.allocated)
    expect(second.filter(id => first.includes(id)), 'reused after release').toEqual([])
    expectSame(reloaded, complete)

    // Dispose frees the rest. The same loader and decoders open a new session.
    expect(closed.disposed.sort(), 'disposed resources').toEqual([...first, ...second, ...body].sort())
    expect(closed.allocated.geometries, 'renderer geometries after disposal').toBe(0)
    expect(closed.allocated.textures, 'renderer textures after disposal').toBe(base.allocated.textures)
    expect(fresh.body.geometries, 'fresh body').not.toEqual(body)
    expectSame(fresh, complete)
    expect(fresh.decoderDisposals).toEqual([])
    for (const file of optional) expect(net.count(file), file).toBe(3)
    for (const file of resources(name, 'Body')) expect(net.count(file), file).toBe(2)
    expect(net.failed).toEqual([])
  })
}
