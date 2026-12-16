// Transfers, ownership, cancellation and failure. Routed pages never measure bytes or time.
import { expect, test } from '@playwright/test'
import { readSource } from '../animation/source'
import { urls } from '../animation/support'
import {
  cancel, empty, failOnce, faults, fixture, flush, hold, load, loaded, matches, open, record, releaseClip, settle, start, stats, truths,
} from './support'

test('separate keyframes transfer once, on demand, until the last owner lets go', async ({ page, context }) => {
  const all = await truths(context, urls.separate, [0]), bytes = (await readSource(urls.separate)).keyframeBytes()['rig-motion.bin'].total
  const net = await open(page, urls.separate)
  expect(net.requested).toEqual(['rig-mesh.bin'])
  expect(await stats(page)).toEqual(empty)
  await load(page, null)
  await flush(page)
  expect(net.requested).toEqual(['rig-mesh.bin', 'rig-motion.bin'])
  expect(await stats(page)).toEqual({ clips: 3, pending: 0, buffers: 1, bytes })
  await releaseClip(page, 0)
  await releaseClip(page, 1)
  expect(await stats(page)).toEqual({ clips: 1, pending: 0, buffers: 1, bytes })
  await loaded(page, 0)
  expect(net.count('rig-motion.bin'), 'still owned by wave').toBe(1)
  await releaseClip(page, 0)
  await releaseClip(page, 2)
  expect(await stats(page)).toEqual(empty)
  await matches(page, await loaded(page, 0), all.get(0)!)
  await flush(page)
  expect(net.count('rig-motion.bin'), 'fetched again').toBe(2)
  expect(net.count('rig-mesh.bin')).toBe(1)
  await record('transfer-separate', { requested: net.requested, bytes })
})

for (const [name, url, file] of [['rig-shared', urls.shared, 'rig.bin'], ['banzi2', urls.banzi, 'banzi2.bin']] as const) {
  test(`${name} clips reuse the buffer the scene already has`, async ({ page, context }) => {
    const all = await truths(context, url, [0, 1, 2]), bytes = (await readSource(url)).keyframeBytes()[file].total
    const net = await open(page, url)
    expect(net.requested).toEqual([file])
    for (let round = 0; round < 2; round++) {
      const { clips } = await load(page, null)
      expect(clips).toHaveLength(3)
      expect(await stats(page)).toEqual({ clips: 3, pending: 0, buffers: 1, bytes })
      for (const [i, clip] of clips.entries()) await matches(page, clip, all.get(i)!)
      for (const i of [0, 1, 2]) await releaseClip(page, i)
      expect(await stats(page)).toEqual(empty)
    }
    await flush(page)
    expect(net.requested, 'a shared buffer is never fetched for a clip').toEqual([file])
  })
}

test('each buffer lives as long as some clip needs it', async ({ page }) => {
  const net = await open(page, fixture('branches')), sizes = { base: 48, left: 96, right: 156 }
  expect(net.requested).toEqual([])
  await loaded(page, 'left')
  expect(net.requested).toEqual(['motion-left.bin'])
  expect(await stats(page)).toEqual({ clips: 1, pending: 0, buffers: 1, bytes: sizes.left })
  await loaded(page, 'all')
  expect([...net.requested].sort()).toEqual(['motion-base.bin', 'motion-left.bin', 'motion-right.bin'])
  expect(await stats(page)).toEqual({ clips: 2, pending: 0, buffers: 3, bytes: sizes.base + sizes.left + sizes.right })
  await releaseClip(page, 'all')
  expect(await stats(page)).toEqual({ clips: 1, pending: 0, buffers: 1, bytes: sizes.left })
  await loaded(page, 'all')
  await flush(page)
  expect(['base', 'left', 'right'].map(n => net.count(`motion-${n}.bin`))).toEqual([2, 1, 2])
})

test('concurrent callers share one clip, one build and one transfer', async ({ page, context }) => {
  const all = await truths(context, urls.separate, [0, 1]), net = await open(page, urls.separate), gate = await hold(page, 'rig-motion.bin')
  await start(page, 'a', 0)
  await start(page, 'b', 'bend')
  await start(page, 'c', ['bend', 1, 0])
  await gate.arrived()
  expect(await stats(page)).toMatchObject({ clips: 0, pending: 2 })
  gate.open()
  const [a, b, c] = [await settle(page, 'a'), await settle(page, 'b'), await settle(page, 'c')]
  expect([a.error, b.error, c.error]).toEqual([undefined, undefined, undefined])
  expect(b.clips).toEqual(a.clips)
  expect(c.clips).toEqual([a.clips[0], c.clips[1], a.clips[0]])
  await matches(page, a.clips[0], all.get(0)!)
  await matches(page, c.clips[1], all.get(1)!)
  expect(await page.evaluate(() => [...window.clips.built].sort())).toEqual([0, 1])
  expect(net.count('rig-motion.bin')).toBe(1)
  expect(await stats(page)).toMatchObject({ clips: 2, pending: 0, buffers: 1 })
})

test('one aborted caller leaves the shared work to the others', async ({ page, context }) => {
  const all = await truths(context, urls.separate, [0, 1, 2]), net = await open(page, urls.separate), gate = await hold(page, 'rig-motion.bin')
  await start(page, 'first', 0)
  await start(page, 'same', 0)
  await start(page, 'list', null)
  await start(page, 'other', 1)
  await gate.arrived()
  // Both reject while the download is still waiting.
  for (const label of ['first', 'list']) {
    await cancel(page, label)
    expect((await settle(page, label)).error).toMatchObject({ name: 'AbortError' })
  }
  gate.open()
  const same = await settle(page, 'same'), other = await settle(page, 'other')
  expect([same.error, other.error]).toEqual([undefined, undefined])
  await matches(page, same.clips[0], all.get(0)!)
  await matches(page, other.clips[0], all.get(1)!)
  expect(net.count('rig-motion.bin')).toBe(1)
  expect(net.failed).toEqual([])
  await expect.poll(() => stats(page), 'a clip nobody waits for is not kept').toMatchObject({ clips: 2, pending: 0, buffers: 1 })
  await matches(page, await loaded(page, 2), all.get(2)!)
})

test('a fully aborted clip leaves nothing behind and loads later', async ({ page, context }) => {
  const all = await truths(context, urls.separate, [0]), net = await open(page, urls.separate), gate = await hold(page, 'rig-motion.bin')
  await start(page, 'early', 0, true)
  expect((await settle(page, 'early')).error).toMatchObject({ name: 'AbortError' })
  await flush(page)
  expect(net.count('rig-motion.bin'), 'an aborted signal starts nothing').toBe(0)
  for (const label of ['a', 'b']) await start(page, label, 0)
  await gate.arrived()
  for (const label of ['a', 'b']) await cancel(page, label)
  for (const label of ['a', 'b']) expect((await settle(page, label)).error).toMatchObject({ name: 'AbortError' })
  gate.open()
  await expect.poll(() => stats(page)).toEqual(empty)
  await matches(page, await loaded(page, 0), all.get(0)!)
  expect(await page.evaluate(() => window.clips.manager.errors), 'canceling is not a failure').toBe(0)
})

test('releasing a pending clip rejects its callers and spares its neighbour', async ({ page, context }) => {
  const all = await truths(context, urls.separate, [0, 1]), net = await open(page, urls.separate), gate = await hold(page, 'rig-motion.bin')
  await start(page, 'bend', 0)
  await start(page, 'smile', 1)
  await gate.arrived()
  await releaseClip(page, 'bend')
  expect((await settle(page, 'bend')).error).toMatchObject({ name: 'SelectionError', code: 'RELEASED' })
  gate.open()
  const smile = await settle(page, 'smile')
  expect(smile.error).toBeUndefined()
  await matches(page, smile.clips[0], all.get(1)!)
  expect(await stats(page)).toMatchObject({ clips: 1, pending: 0, buffers: 1 })
  expect(net.count('rig-motion.bin')).toBe(1)
  await matches(page, await loaded(page, 0), all.get(0)!)
})

for (const fault of faults) {
  test(`a clip recovers in the same session after one ${fault}`, async ({ page, context }) => {
    const all = await truths(context, urls.separate, [0, 1]), net = await open(page, urls.separate)
    const { close } = await failOnce(page, 'rig-motion.bin', fault)
    await page.evaluate(() => { // In one task, so both wait on the request that fails.
      window.clips.start('bend', 0)
      window.clips.start('both', [0, 1])
    })
    const failed = [await settle(page, 'bend'), await settle(page, 'both')], after = await stats(page)
    const errors = await page.evaluate(() => window.clips.manager.errors)
    const retry = await load(page, [0, 1]), manager = await page.evaluate(() => window.clips.manager)
    close()
    await record(`recovery-${fault}`, { failed, after, retry, requested: net.requested, network: net.failed, manager })
    for (const { clips, error } of failed) {
      expect(clips).toEqual([])
      expect(error).toBeDefined()
      expect(['AbortError', 'SelectionError']).not.toContain(error!.name)
      expect(error!.message).not.toContain('pending') // The stub is not a network failure.
    }
    expect(errors, 'the manager hears about it').toBeGreaterThan(0)
    expect(after).toEqual(empty)
    expect(retry.error).toBeUndefined()
    for (const [i, clip] of retry.clips.entries()) await matches(page, clip, all.get(i)!)
    expect(net.count('rig-motion.bin')).toBe(2)
    expect(net.count('rig-mesh.bin'), 'same session').toBe(1)
    expect(manager.started).toBe(manager.ended)
  })
}

for (const [storage, url, file, transfers] of [
  ['separate', urls.separate, 'rig-motion.bin', 100], ['shared', urls.shared, 'rig.bin', 1],
] as const) {
  test(`100 load and release cycles with ${storage} storage hold nothing`, async ({ page, context }) => {
    test.setTimeout(120_000)
    const all = await truths(context, url, [0, 1, 2]), net = await open(page, url)
    const { distinct, steps } = await page.evaluate(() => window.clips.cycle(100, 3, 0.5))
    await flush(page)
    const bytes = (await readSource(url)).keyframeBytes()[file].total
    await record(`cycles-${storage}`, { distinct, steps, requested: net.requested })
    expect(steps).toHaveLength(100)
    expect(distinct, 'every load builds a new clip').toBe(100)
    steps.forEach(({ loaded, released, poses }, i) => {
      expect(loaded, `load ${i}`).toEqual({ clips: 1, pending: 0, buffers: 1, bytes })
      expect(released, `release ${i}`).toEqual(empty)
      expect(poses, `pose ${i}`).toBe(steps[i % 3].poses)
    })
    expect(await page.evaluate(() => window.clips.built.length)).toBe(100)
    expect(net.count(file)).toBe(transfers)
    for (const i of [0, 1, 2]) await matches(page, await loaded(page, i), all.get(i)!)
  })
}
