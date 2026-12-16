import { expect, test } from '@playwright/test'
import { urls } from '../animation/support'
import { empty, fixture, flush, load, loaded, loadNode, open, refused, releaseClip, stats } from './support'

test('names keep their order and an unnamed clip uses its index', async ({ page }) => {
  const { names } = await open(page, fixture('branches'))
  expect(names).toEqual(['base', 'left', 'right', 'all', 'animation_4', 'twin', 'twin'])
  const unnamed = await load(page, 'animation_4')
  expect(unnamed.names).toEqual(['animation_4'])
  expect(await loaded(page, 4)).toBe(unnamed.clips[0])
})

test('loadClips defaults to every clip and keeps caller order and repeats', async ({ page }) => {
  await open(page, urls.separate)
  const all = await load(page, null), [bend, smile, wave] = all.clips
  expect(all.names).toEqual(['bend', 'smile', 'wave'])
  expect(new Set(all.clips).size).toBe(3)
  expect((await load(page, [2, 'bend', 'wave', 0, 1])).clips).toEqual([wave, bend, wave, bend, smile])
  expect(await load(page, [])).toEqual({ clips: [], names: [] })
  expect(await page.evaluate(() => [...window.clips.built].sort()), 'each clip is built once').toEqual([0, 1, 2])
})

test('unknown and repeated names are refused before any transfer', async ({ page }) => {
  const net = await open(page, fixture('branches'))
  for (const selector of ['nope', 'Base', '', 7, -1, 0.5]) await refused(page, selector, 'MISSING')
  await refused(page, 'twin', 'AMBIGUOUS', [5, 6])
  await refused(page, [0, 'nope'], 'MISSING')
  await flush(page)
  expect(net.requested).toEqual([])
  expect(await stats(page)).toEqual(empty)
  expect(await loaded(page, 5)).not.toBe(await loaded(page, 6))
})

test('a clip for an unloaded branch is refused before any transfer', async ({ page }) => {
  const net = await open(page, fixture('branches'), ['Left', 'Right'])
  for (const [clip, ids] of [['left', [2, 3]], ['right', [5, 6]], ['all', [3, 5, 6]], [6, [3]]] as const) {
    await refused(page, clip, 'UNRESOLVED_TARGET', [...ids])
  }
  await loadNode(page, 'Left')
  await refused(page, 'all', 'UNRESOLVED_TARGET', [5, 6])
  await flush(page)
  expect(net.requested).toEqual([])
  expect(await stats(page)).toEqual(empty)
  await loaded(page, 'left')
  expect(net.requested).toEqual(['motion-left.bin'])
})

test('releaseClip accepts either selector and gives up one clip', async ({ page }) => {
  await open(page, urls.separate)
  const [bend, smile] = (await load(page, [0, 1])).clips
  await releaseClip(page, 'bend')
  await releaseClip(page, 0) // Nothing left to release.
  expect(await stats(page)).toMatchObject({ clips: 1, pending: 0, buffers: 1 })
  expect(await loaded(page, 'smile')).toBe(smile)
  expect(await loaded(page, 'bend')).not.toBe(bend)
  await releaseClip(page, 1)
  await releaseClip(page, 0)
  expect(await stats(page)).toEqual(empty)
})
