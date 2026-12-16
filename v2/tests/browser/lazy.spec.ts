import { expect, test } from '@playwright/test'
import { banzi, vehicle } from '../manifest'
import { differentPixels, expectVisible, look, record, start, transfers, watch, type Look } from './support'

type Tree = NonNullable<Look['tree']>
const without = (tree: Tree, name: string): Tree =>
  ({ ...tree, children: tree.children.filter(c => c.name !== name).map(c => without(c, name)) })

for (const asset of ['banzi', 'vehicle'] as const) {
  test(`lazy ${asset} matches the stock control`, async ({ page, browser, baseURL }) => {
    const spec = asset === 'banzi' ? banzi : vehicle
    const controlContext = await browser.newContext({ baseURL }), control = await controlContext.newPage()
    await start(control, asset, 'eager')
    const stockBefore = await look(control)
    await control.evaluate(() => window.viewer.activate())
    await control.evaluate(() => window.viewer.switches(20))
    const stockAfter = await look(control), stockTransfers = await transfers(control)
    await controlContext.close()

    await page.bringToFront()
    const net = watch(page)
    await start(page, asset, 'lazy')
    const before = await look(page), startup = [...net.requested], startupTransfers = await transfers(page)
    await page.evaluate(() => window.viewer.activate())
    const after = await look(page), activation = net.requested.slice(startup.length), allTransfers = await transfers(page)
    await page.evaluate(() => window.viewer.switches(20))
    const switched = await look(page)
    await record(`lazy-${asset}`, {
      startup, activation, startupTransfers, allTransfers, stockTransfers, before, after, switched, stockBefore, stockAfter,
    })

    // Startup: the same picture and graph, without the optional node or its files.
    expectVisible(before)
    expect(differentPixels(before, stockBefore)).toBe(0)
    expect(before.mounts).toEqual([])
    expect(before.tree).toEqual(without(stockBefore.tree!, spec.optional))
    expect(startup).toEqual(expect.arrayContaining([...spec.startup]))
    for (const name of spec.delayed) expect(startup).not.toContain(name)

    // Activation: only the delayed files, then the complete stock result.
    expect(activation.sort()).toEqual([...spec.delayed].sort())
    expectVisible(after)
    expect(differentPixels(after, stockAfter)).toBe(0)
    expect(after.tree).toEqual(stockAfter.tree)
    expect(after.mounts).toHaveLength(1)
    expect(after.mounts[0].parent).toBe(stockAfter.mounts[0].parent)
    expect(after.decoded).toEqual(stockAfter.decoded)
    expect(after.allocated).toEqual(stockAfter.allocated)

    // Repeated switches reuse the same node, geometries and textures.
    expect(switched).toEqual(after)
    expect(net.requested).toHaveLength(startup.length + activation.length)
    expect(net.failed).toEqual([])
  })
}
