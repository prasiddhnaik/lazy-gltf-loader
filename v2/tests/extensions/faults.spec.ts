import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { record } from '../browser/support'
import type { Decoder } from './client'
import manifest from './resources.json' with { type: 'json' }
import { brief, configure, expectSame, load, look, open, pixelError, resources, stock, variants, visit, watch } from './support'

const missing: Record<Decoder, RegExp> = {
  draco: /No DRACOLoader instance provided/,
  meshopt: /setMeshoptDecoder must be called/,
  ktx2: /setKTX2Loader must be called/,
}

// r187 checks Draco before it parses anything, and combined also needs
// meshopt for its Body. Both fail on open, as they do with the stock loader.
for (const [name, decoder] of [['draco', 'draco'], ['combined', 'draco'], ['combined', 'meshopt']] as const) {
  test(`${name} refuses to open without its required ${decoder} decoder`, async ({ page }) => {
    const { complete } = await stock(page, name)
    await visit(page)
    const eager = await open(page, name, 'eager', [decoder]), lazy = await open(page, name, 'lazy', [decoder])
    expect(await open(page, name, 'lazy')).toBe('')
    const error = await load(page), after = await look(page)
    await record(`extensions-missing-${name}-${decoder}`, { eager, lazy, error, after: brief(after) })
    expect(eager).toMatch(missing[decoder])
    expect(lazy).toMatch(missing[decoder])
    expect(error).toBe('')
    expectSame(after, complete)
  })
}

// Here only Interior needs the decoder, so the Body opens without it.
for (const [name, decoder] of [['meshopt', 'meshopt'], ['ktx2', 'ktx2'], ['combined', 'ktx2']] as const) {
  test(`${name} loads Interior in the same session once the missing ${decoder} decoder is set`, async ({ page }) => {
    const { bodyOnly, complete } = await stock(page, name)
    await visit(page)
    const eager = await open(page, name, 'eager', [decoder]), net = watch(page)
    const opened = await open(page, name, 'lazy', [decoder])
    const first = await load(page), between = await look(page)
    await configure(page, decoder)
    const second = await load(page), after = await look(page)
    await record(`extensions-missing-${name}-${decoder}`, { eager, opened, first, second, net, between: brief(between), after: brief(after) })
    expect(eager).toMatch(missing[decoder])
    expect(opened).toBe('')
    expect(first).toMatch(missing[decoder])
    expect(between.interior, 'nothing is mounted').toBeUndefined()
    expect(pixelError(between, bodyOnly).different).toBe(0)
    expect(second).toBe('')
    expect(net.count('vehicle.gltf'), 'same session').toBe(1)
    for (const file of resources(name, 'Body')) expect(net.count(file), 'same session').toBe(1)
    expectSame(after, complete)
  })
}

for (const name of variants) for (const { uri, branch, encoding } of manifest.variants[name].resources) {
  if (branch === 'Body' || encoding === 'none') continue
  for (const fault of ['refused', 'cut in half'] as const) {
    test(`${name} retries ${uri} in the same session after it is ${fault}`, async ({ page }) => {
      const { bodyOnly, complete } = await stock(page, name)
      const net = watch(page), data = await readFile(join(import.meta.dirname, 'fixtures', name, uri))
      await page.route(`**/${name}/${uri}`, route => fault === 'refused'
        ? route.abort('connectionrefused')
        : route.fulfill({ body: data.subarray(0, data.length >> 1), contentType: 'application/octet-stream' }), { times: 1 })
      await visit(page)
      expect(await open(page, name, 'lazy')).toBe('')
      const base = await look(page)
      const first = await load(page), between = await look(page)
      const second = await load(page), after = await look(page)
      await record(`extensions-retry-${name}-${uri.split('/').pop()}-${fault.replaceAll(' ', '-')}`,
        { first, second, net, between: brief(between), after: brief(after) })
      expect(first, 'the failed load rejects').not.toBe('')
      expect(between.interior, 'nothing is mounted').toBeUndefined()
      expect(pixelError(between, bodyOnly).different).toBe(0)
      expect(between.allocated).toEqual(base.allocated)
      expect(second).toBe('')
      expect(net.count(uri)).toBe(2)
      expect(net.count('vehicle.gltf'), 'same session').toBe(1)
      for (const file of resources(name, 'Body')) expect(net.count(file), 'same session').toBe(1)
      expectSame(after, complete)
      expect(after.decoderDisposals).toEqual([])
    })
  }
}
