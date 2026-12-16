import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { banzi, vehicle } from '../manifest'
import { differentPixels, expectVisible, look, record, start, transfers, watch } from './support'

interface Report { issues: { numErrors: number; numWarnings: number; messages: unknown[] } }
const validator = createRequire(import.meta.url)('gltf-validator') as {
  validateBytes(data: Uint8Array, options: { externalResourceFunction(uri: string): Promise<Uint8Array> }): Promise<Report>
}

test('eager vehicle fixtures are valid glTF', async () => {
  const read = async (name: string) => new Uint8Array(await readFile(join(import.meta.dirname, '../fixtures/vehicle', name)))
  for (const name of ['vehicle.gltf', 'vehicle.glb']) {
    const { issues } = await validator.validateBytes(await read(name), { externalResourceFunction: read })
    expect(issues, name).toMatchObject({ numErrors: 0, numWarnings: 0 })
  }
})

for (const [asset, mode] of [['banzi', 'eager'], ['vehicle', 'eager'], ['vehicle', 'glb']] as const) {
  test(`eager ${asset} ${mode} renders, activates and keeps its resources`, async ({ page }) => {
    const net = watch(page), spec = asset === 'banzi' ? banzi : vehicle
    await start(page, asset, mode)
    const before = await look(page), startup = [...net.requested], startupTransfers = await transfers(page)
    expectVisible(before)
    expect(startup.sort()).toEqual(mode === 'glb' ? ['vehicle.glb']
      : expect.arrayContaining([...spec.startup, ...spec.delayed]))
    expect(before.mounts).toHaveLength(1)

    await page.evaluate(() => window.viewer.activate())
    const after = await look(page)
    expectVisible(after)
    expect(differentPixels(before, after)).toBeGreaterThan(500)

    await page.evaluate(() => window.viewer.switches(20))
    const switched = await look(page)
    expect(switched).toEqual(after)
    expect(net.requested).toHaveLength(startup.length)
    expect(net.failed).toEqual([])
    await record(`eager-${asset}-${mode}`, { startup, startupTransfers, before, after, switched })
  })
}

test('eager vehicle glb equals the external glTF', async ({ page, context }) => {
  const other = await context.newPage()
  await start(page, 'vehicle', 'eager')
  const external = [await look(page)]
  await page.evaluate(() => window.viewer.activate())
  external.push(await look(page))
  await other.bringToFront()
  await start(other, 'vehicle', 'glb')
  const embedded = [await look(other)]
  await other.evaluate(() => window.viewer.activate())
  embedded.push(await look(other))
  for (const i of [0, 1]) {
    expect(embedded[i].tree).toEqual(external[i].tree)
    expect(embedded[i].decoded).toEqual(external[i].decoded)
    expect(embedded[i].allocated).toEqual(external[i].allocated)
    expect(differentPixels(embedded[i], external[i])).toBe(0)
  }
})
