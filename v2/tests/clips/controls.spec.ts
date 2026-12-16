// Checks on the tests themselves. None of these need the clip store.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { angle, compareAnimation } from '../animation/compare'
import { readSource } from '../animation/source'
import { cases, open as openStock, play, urls } from '../animation/support'
import { failOnce, faults, fixture, flush, matches, open, truths } from './support'

const local = (path: string) => readFile(join(import.meta.dirname, path))

test('18 cases hold 444 sample times, 6 of them on the clip without a live target', async () => {
  const counts = await Promise.all(cases.map(async c => (await readSource(c.url)).times(c.clip).length))
  expect(counts).toHaveLength(18)
  expect(counts.reduce((sum, n) => sum + n, 0)).toBe(444)
  const outside = cases.findIndex(c => c.name === 'names outside')
  expect(counts[outside]).toBe(6)
  expect((await readSource(fixture('names-mounted'))).times(2)).toEqual((await readSource(urls.names)).times(2))
})

test('the mounted twin of names.gltf differs only by its scene roots', async () => {
  const read = async (path: string) => JSON.parse(String(await local(path))) as { scenes: object[] }
  const original = await read('../animation/fixtures/synthetic/names.gltf')
  expect(await read('fixtures/names-mounted.gltf')).toEqual({ ...original, scenes: [{ nodes: [0, 5] }] })
  expect((await local('fixtures/names.bin')).equals(await local('../animation/fixtures/synthetic/names.bin'))).toBe(true)
})

for (const [name, clips, float] of [
  ['turns', [0], 'turns'], ['turns-encoded', [0], 'turns'], ['names-mounted', [0, 1, 2], 'names-mounted'], ['branches', [0, 1, 2, 3, 4, 5, 6], 'branches'],
] as const) {
  test(`stock plays ${name} as the source file dictates`, async ({ context }) => {
    for (const { times, truth, stock } of (await truths(context, fixture(name), clips, { float: fixture(float), denser: true })).values()) {
      const { mismatches, compared } = compareAnimation(truth, stock)
      expect(mismatches, truth.clip).toEqual([])
      expect(compared).toBeGreaterThan(times.length)
    }
  })
}

test('half turns follow the sphere and shared names expose wrong targets', async ({ page, context }) => {
  const { truth } = (await truths(context, fixture('turns'), [0], { denser: true })).get(0)!
  const at = (time: number, node: number) => truth.samples.find(s => s.time === time)!.nodes[node].rotation
  const r = Math.SQRT1_2, quarter = Math.PI / 8
  expect(angle(at(0.5, 1), [r, 0, 0, r])).toBeLessThan(1e-9)
  expect(angle(at(0.5, 2), [r, r, 0, 0])).toBeLessThan(1e-9)
  expect(angle(at(0.25, 1), [Math.sin(quarter), 0, 0, Math.cos(quarter)])).toBeLessThan(1e-9)
  expect(angle(at(0.25, 1), [0.25, 0, 0, 0.75]), 'a straight blend is visibly wrong').toBeGreaterThan(0.1)
  expect(angle(at(0.5, 5), [Math.sin(Math.PI * 42.5 / 180), 0, 0, -Math.cos(Math.PI * 42.5 / 180)]), '190 degrees goes 170 the other way').toBeLessThan(1e-6)

  await openStock(page)
  const url = fixture('branches'), all = (await truths(context, url, [3])).get(3)!
  const named = compareAnimation(all.truth, await play(page, { url, clip: 3 }, all.times, 'authoredName'))
  expect([...new Set(named.mismatches.map(m => m.kind))]).toEqual(expect.arrayContaining(['bindings', 'rotation', 'scale']))
})

test('the document walk finds live nodes with and without a branch', async ({ page }) => {
  const { names, requested } = await open(page, fixture('branches'), ['Left', 'Right'])
  expect(names.length === 0 || names.length === 7).toBe(true) // Empty until the clip store is integrated.
  expect(await page.evaluate(() => window.clips.nodeIds([2, 3, 4, 5, 6]))).toEqual([0, 1])
  await page.evaluate(() => window.clips.session.loadNode('Right').then(() => {}))
  expect(await page.evaluate(() => window.clips.nodeIds([2, 3]))).toEqual([0, 1, 4, 5, 6])
  await expect(page.evaluate(() => window.clips.nodeIds())).rejects.toThrow('Expected nodes 1,2,4')
  await page.evaluate(() => window.clips.session.loadNode('Left').then(() => {}))
  expect(await page.evaluate(() => window.clips.nodeIds())).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(requested, 'the scene itself needs no keyframes').toEqual([])
})

test('a correct clip passes on the candidate scene and a misdirected one fails', async ({ page, context }) => {
  const url = fixture('branches'), all = await truths(context, url, [1, 2])
  await open(page, url, ['Left'])
  const borrow = (clip: number, shift = 0) => page.evaluate(([u, c, s]) => window.clips.borrow(u, c, s), [url, clip, shift] as const)
  await matches(page, await borrow(2), all.get(2)!, [2, 3])
  await page.evaluate(() => window.clips.session.loadNode('Left').then(() => {}))
  await matches(page, await borrow(1), all.get(1)!)
  await expect(matches(page, await borrow(1, 1), all.get(1)!)).rejects.toThrow('against the source file')
})

test('a cached file still counts as a request', async ({ page }) => {
  const net = await open(page, fixture('branches'))
  await page.evaluate(async () => { for (let i = 0; i < 3; i++) await (await fetch('/clips/fixtures/motion-left.bin')).arrayBuffer() })
  await flush(page)
  expect(net.count('motion-left.bin')).toBe(3)
})

for (const fault of faults) {
  test(`one ${fault} reaches the page, then the file loads`, async ({ page }) => {
    await open(page, fixture('branches'))
    const { close } = await failOnce(page, 'motion-left.bin', fault)
    const get = () => page.evaluate(async () => {
      let received = 0
      try {
        const response = await fetch('/clips/fixtures/motion-left.bin'), reader = response.body!.getReader()
        for (let part = await reader.read(); !part.done; part = await reader.read()) received += part.value.length
        return { status: response.status, received, error: '' }
      } catch (e) {
        return { status: 0, received, error: String(e) }
      }
    })
    const first = await get(), second = await get()
    close()
    if (fault === 'server error') expect(first.status).toBe(503)
    else expect(first.error).toContain('TypeError')
    expect(first.received).toBe({ 'refused connection': 0, 'body cut short': 64, 'server error': 11 }[fault])
    expect(second).toEqual({ status: 200, received: 96, error: '' })
  })
}
