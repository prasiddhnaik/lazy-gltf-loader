// Clips and the branches they target. Node lifecycle itself is tested elsewhere.
import { expect, test } from '@playwright/test'
import { urls } from '../animation/support'
import {
  detach, empty, fixture, flush, hold, loaded, loadNode, matches, open, record, refused, release, settle, start, stats, truths,
} from './support'

/** `kept` targets only the initial scene. `affected` maps clips to their missing targets. */
const journeys: { name: string; url: string; branch: string; absent: number[]; kept: number; affected: [clip: number, ids: number[]][] }[] = [
  { name: 'banzi2 second board', url: urls.banzi, branch: 'FENDI_PAIZI.001', absent: [1], kept: 1, affected: [[0, [1]], [2, [1]]] },
  { name: 'morph weights', url: urls.separate, branch: 'Face', absent: [5], kept: 0, affected: [[1, [5]], [2, [5]]] },
  { name: 'repeated names', url: fixture('branches'), branch: 'Left', absent: [2, 3], kept: 2, affected: [[1, [2, 3]], [3, [3]], [6, [3]]] },
  { name: 'colliding name', url: urls.names, branch: 'Arm_1', absent: [3], kept: 0, affected: [[3, [3]]] },
]
for (const { name, url, branch, absent, kept, affected } of journeys) {
  test(`clips follow ${name} through detach, remount, release and reload`, async ({ page, context }) => {
    const all = await truths(context, url, [kept, ...affected.map(([clip]) => clip)])
    await open(page, url, [branch])
    const still = await loaded(page, kept), used = new Map<number, Set<number>>(affected.map(([clip]) => [clip, new Set()]))
    const away = async (step: string) => {
      for (const [clip, ids] of affected) await refused(page, clip, 'UNRESOLVED_TARGET', ids)
      expect(await loaded(page, kept), `${step} keeps the unaffected clip`).toBe(still)
      expect(await stats(page), step).toMatchObject({ clips: 1, pending: 0, buffers: 1 })
      await matches(page, still, all.get(kept)!, absent)
    }
    const mounted = async (step: string) => {
      await loadNode(page, branch)
      for (const [clip] of affected) {
        const id = await loaded(page, clip)
        expect(used.get(clip)!.has(id), `${step} builds clip ${clip} again`).toBe(false)
        used.get(clip)!.add(id)
        await matches(page, id, all.get(clip)!)
      }
      expect(await loaded(page, kept)).toBe(still)
      await matches(page, still, all.get(kept)!)
      expect(await stats(page), step).toMatchObject({ clips: affected.length + 1, pending: 0 })
    }
    await away('before loading')
    await mounted('first load')
    await detach(page, branch)
    await away('detach')
    await mounted('remount')
    await release(page, branch)
    await away('release')
    await mounted('reload')
    await record(`journey-${name}`, { url, branch, used: [...used].map(([clip, ids]) => [clip, ids.size]) })
  })
}

// The joints are in the initial scene. A mesh that arrives later must bend with them, and
// clips that only move joints do not depend on it.
for (const [storage, url] of [['shared', urls.shared], ['separate', urls.separate]] as const) {
  test(`a deferred skinned mesh joins the live skeleton with ${storage} storage`, async ({ page, context }) => {
    const all = await truths(context, url, [0, 1, 2])
    await open(page, url, ['Right'])
    const bend = await loaded(page, 'bend')
    await matches(page, bend, all.get(0)!, [4])
    for (const leave of [detach, release, release]) {
      await loadNode(page, 'Right')
      expect(await loaded(page, 'bend')).toBe(bend)
      for (const clip of [0, 1, 2]) {
        const { actual } = await matches(page, await loaded(page, clip), all.get(clip)!)
        expect(actual.joints).toEqual({ 3: [1, 2], 4: [1, 2] })
      }
      await leave(page, 'Right')
      await matches(page, bend, all.get(0)!, [4])
    }
  })
}

test('an application mixer binds the reloaded node and a retired clip moves nothing live', async ({ page }) => {
  await open(page, fixture('branches'), ['Left'])
  const result = await page.evaluate(async () => {
    const { session, AnimationMixer } = window.clips, mixer = new AnimationMixer(session.scene)
    const turn = (id: number) => session.getNodeById(id)!.quaternion.toArray()
    await session.loadNode('Left')
    const old = await session.loadClip('left'), first = session.getNodeById(3)!
    mixer.clipAction(old).play()
    mixer.setTime(0.5)
    const moved = turn(3)
    mixer.stopAllAction()
    mixer.uncacheClip(old)
    session.release('Left')

    // Nodes 1 and 5 are also called Tip. Playing the retired clip must not reach them.
    const poses = () => {
      const all: number[][] = []
      session.scene.traverse(o => all.push([...o.position.toArray(), ...o.quaternion.toArray(), ...o.scale.toArray()]))
      return all
    }
    const before = poses()
    const stale = new AnimationMixer(session.scene)
    stale.clipAction(old).play()
    stale.setTime(0.5)
    const after = poses()
    stale.stopAllAction()
    stale.uncacheRoot(session.scene)

    await session.loadNode('Left')
    const next = await session.loadClip('left'), second = session.getNodeById(3)!, rest = first.quaternion.toArray()
    mixer.clipAction(next).play()
    mixer.setTime(0.5)
    return { moved, again: turn(3), rest, final: first.quaternion.toArray(), before, after, sameClip: next === old, sameNode: first === second }
  })
  const r = Math.SQRT1_2
  result.moved.forEach((v, i) => expect(v).toBeCloseTo([0, r, 0, r][i], 6))
  expect(result.again).toEqual(result.moved)
  expect(result.final, 'the released node stays at rest').toEqual(result.rest)
  expect(result.after, 'no live node moved').toEqual(result.before)
  expect([result.sameClip, result.sameNode]).toEqual([false, false])
})

for (const [name, leave] of [['detach', detach], ['release', release]] as const) {
  test(`${name} retires a pending clip for that branch only`, async ({ page, context }) => {
    const all = await truths(context, fixture('branches'), [0, 1])
    await open(page, fixture('branches'), ['Left'])
    await loadNode(page, 'Left')
    const gate = await hold(page, 'motion-left.bin')
    await start(page, 'old', 'left')
    await gate.arrived()
    await start(page, 'base', 'base')
    await leave(page, 'Left')
    const old = await settle(page, 'old')
    expect(old.error).toMatchObject({ name: 'SelectionError', code: 'RELEASED' })

    // Ask again before the first download has finished.
    await loadNode(page, 'Left')
    await start(page, 'new', 'left')
    gate.open()
    const next = await settle(page, 'new'), base = await settle(page, 'base')
    expect([next.error, base.error]).toEqual([undefined, undefined])
    await matches(page, next.clips[0], all.get(1)!)
    await matches(page, base.clips[0], all.get(0)!)
    expect(await stats(page)).toMatchObject({ clips: 2, pending: 0, buffers: 2 })
  })
}

test('dispose retires pending and finished clips for good', async ({ page }) => {
  await open(page, fixture('branches'))
  const gate = await hold(page, 'motion-left.bin')
  await loaded(page, 'base')
  await start(page, 'left', 'left')
  await gate.arrived()
  await page.evaluate(() => window.clips.session.dispose())
  expect((await settle(page, 'left')).error).toMatchObject({ name: 'SelectionError', code: 'DISPOSED' })
  gate.open()
  await flush(page)
  expect(await stats(page)).toEqual(empty)
  await refused(page, 'base', 'DISPOSED')
  await refused(page, null, 'DISPOSED')
})
