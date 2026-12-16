import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'
import type { Source } from '../../../src/experimental/animation/tracks'
import { files, serve, setup } from './harness'

const server = serve()
const { hits, state } = server
afterAll(server.stop)

/** A rig whose scene is parsed, with the server log cleared and buffers held. */
async function rig(options: Parameters<typeof setup>[2] = {}, file = files.separate) {
  state.hold = false
  const result = await setup(server.url, file, options)
  hits.length = 0
  state.hold = true
  return result
}
beforeEach(() => { state.hold = false })
const motion = 368

test('selectors, order, duplicates and identity', async () => {
  const { clips, timings, runs } = await rig()
  const loading = clips.loadClips(['wave', 0, 'wave', 'bend'])
  expect(clips.getClipStats()).toEqual({ clips: 0, pending: 2, buffers: 0, bytes: 0 })
  ;(await server.hit(0)).send()
  const [wave, bend, again, named] = await loading
  expect([wave.name, bend.name]).toEqual(['wave', 'bend'])
  expect(again).toBe(wave)
  expect(named).toBe(bend)
  expect(await clips.loadClip(2)).toBe(wave)
  expect(clips.getClipStats()).toEqual({ clips: 2, pending: 0, buffers: 1, bytes: motion })
  expect((await clips.loadClips()).map(clip => clip.name)).toEqual(['bend', 'smile', 'wave'])
  expect(await clips.loadClips([])).toEqual([])
  // One transfer, and one report for each clip that was actually built.
  expect(hits.map(hit => hit.name)).toEqual(['rig-motion.bin'])
  expect(timings.map(({ index }) => index).sort()).toEqual([0, 1, 2])
  expect(timings.every(({ constructionMs }) => constructionMs >= 0)).toBe(true)
  expect(runs.filter(run => run === 'start')).toHaveLength(3)
})

test('bad selectors fail before any transfer', async () => {
  const { clips, runs } = await rig({ edit: json => { json.animations[2].name = 'bend'; delete json.animations[1].name } })
  expect(clips.clipNames).toEqual(['bend', 'animation_1', 'bend'])
  await expect(clips.loadClip('bend')).rejects.toMatchObject({ code: 'AMBIGUOUS', selector: 'bend', ids: [0, 2] })
  for (const selector of ['Bend', -1, 1.5, 3, NaN]) {
    await expect(clips.loadClips([0, selector])).rejects.toMatchObject({ code: 'MISSING', selector: String(selector) })
    expect(() => clips.releaseClip(selector)).toThrow(expect.objectContaining({ code: 'MISSING' }))
  }
  expect(runs).toEqual([])
  expect(hits).toEqual([])
})

test('targets outside the live tree fail the whole batch before any transfer', async () => {
  const { clips, live, runs } = await rig({}, files.names)
  await expect(clips.loadClips()).rejects.toMatchObject({ code: 'UNRESOLVED_TARGET', selector: 'outside', ids: [5] })
  const [arm, unnamed] = [live.get(2)!, live.get(4)!]
  live.delete(2)
  live.delete(4)
  await expect(clips.loadClip('duplicates')).rejects.toMatchObject({ code: 'UNRESOLVED_TARGET', ids: [2, 4] })
  expect([hits.length, runs.length, clips.getClipStats().pending]).toEqual([0, 0, 0])
  live.set(2, arm).set(4, unnamed)
  const loading = clips.loadClip('duplicates')
  ;(await server.hit(0)).send()
  expect((await loading).tracks).toHaveLength(3)
})

test('unsupported extensions fail before any transfer', async () => {
  const extensions = { KHR_test: {} }
  const output = ({ animations, accessors }: Source) => accessors![animations![0].samplers[0].output]
  const places = [
    ({ animations }: Source) => animations![0],
    ({ animations }: Source) => animations![0].channels[0],
    ({ animations }: Source) => animations![0].samplers[0],
    output,
    (json: Source) => json.bufferViews![output(json).bufferView!],
    (json: Source) => json.buffers![1],
  ]
  for (const place of places) {
    const { clips } = await rig({ edit: json => { place(json).extensions = extensions } })
    await expect(clips.loadClip('bend')).rejects.toMatchObject({ code: 'UNSUPPORTED', selector: 'bend KHR_test' })
  }
  // An animation pointer has no node, so it must not pass as a targetless channel.
  const { clips } = await rig({
    edit: json => { json.animations[0].channels[0].target = { path: 'pointer', extensions: { KHR_animation_pointer: {} } } },
  })
  await expect(clips.loadClip('bend')).rejects.toMatchObject({ code: 'UNSUPPORTED', selector: 'bend KHR_animation_pointer' })
  expect(hits).toEqual([])
})

test('concurrent clips share one transfer, and the last owner drops it', async () => {
  const { clips } = await rig()
  const loading = Promise.all([clips.loadClip('bend'), clips.loadClip('smile')])
  ;(await server.hit(0)).send()
  const [bend] = await loading
  clips.releaseClip('bend')
  clips.releaseClip('bend')
  expect(clips.getClipStats()).toEqual({ clips: 1, pending: 0, buffers: 1, bytes: motion })
  // The buffer is still held by smile, so a reload needs no request.
  expect(await clips.loadClip('bend')).not.toBe(bend)
  expect(hits).toHaveLength(1)
  clips.releaseClip('bend')
  clips.releaseClip('smile')
  expect(clips.getClipStats()).toEqual({ clips: 0, pending: 0, buffers: 0, bytes: 0 })
  const again = clips.loadClip('bend')
  ;(await server.hit(1)).send()
  await again
  expect(hits).toHaveLength(2)
})

test('a buffer the scene already requested is reused, retained and never aborted', async () => {
  const scene = Promise.withResolvers<ArrayBuffer>()
  let available = true
  const { clips } = await rig({ sharedBuffer: () => available ? scene.promise : undefined })
  const released = clips.loadClip('bend')
  await Promise.resolve()
  clips.releaseClip('bend')
  await expect(released).rejects.toMatchObject({ code: 'RELEASED', selector: 'bend', ids: [0] })
  const loading = clips.loadClip('bend')
  await Promise.resolve()
  available = false
  scene.resolve(await Bun.file(`${import.meta.dir}/../../animation/fixtures/synthetic/rig-motion.bin`).arrayBuffer())
  await loading
  // The scene may forget the buffer while the clip still holds it.
  await clips.loadClip('smile')
  expect(clips.getClipStats()).toEqual({ clips: 2, pending: 0, buffers: 1, bytes: motion })
  expect(hits).toEqual([])
})

test('one aborted caller leaves the shared load running', async () => {
  const { clips, timings } = await rig()
  const controller = new AbortController()
  const quitter = clips.loadClips(['bend', 'smile'], { signal: controller.signal })
  const stayer = clips.loadClip('bend')
  const hit = await server.hit(0)
  controller.abort()
  await expect(quitter).rejects.toMatchObject({ name: 'AbortError' })
  // smile lost its only caller. bend still has one, and so does their buffer.
  expect(clips.getClipStats().pending).toBe(1)
  hit.send()
  const bend = await stayer
  expect(timings.map(({ index }) => index)).toEqual([0])
  expect(await clips.loadClip('bend')).toBe(bend)
  await expect(clips.loadClip('bend', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(hits).toHaveLength(1)
})

test('the last aborted caller cancels the download and leaves a clean retry', async () => {
  const { clips, runs, timings } = await rig()
  const controllers = [new AbortController(), new AbortController()]
  const waits = controllers.map(({ signal }) => clips.loadClip('bend', { signal }))
  const { aborted } = await server.hit(0)
  controllers[0].abort()
  await expect(waits[0]).rejects.toMatchObject({ name: 'AbortError' })
  expect(clips.getClipStats().pending).toBe(1)
  controllers[1].abort()
  const retry = clips.loadClip('bend')
  await expect(waits[1]).rejects.toMatchObject({ name: 'AbortError' })
  await aborted
  ;(await server.hit(1)).send()
  expect((await retry).name).toBe('bend')
  expect(runs).toEqual(['start', 'start', 'AbortError', 'end'])
  expect(timings).toHaveLength(1)
})

test('an abort before the load starts makes no request', async () => {
  const { clips, runs } = await rig()
  const controller = new AbortController()
  const waiting = clips.loadClip('bend', { signal: controller.signal })
  controller.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  expect([hits.length, runs.length, clips.getClipStats().pending]).toEqual([0, 0, 0])
})

test('release and dispose reject pending callers and cancel their downloads', async () => {
  const { clips, live } = await rig()
  const released = clips.loadClip('bend')
  const first = await server.hit(0)
  clips.releaseClip('bend')
  await expect(released).rejects.toMatchObject({ code: 'RELEASED', ids: [0] })
  await first.aborted
  const disposed = clips.loadClips()
  const second = await server.hit(1)
  clips.dispose()
  clips.dispose()
  await expect(disposed).rejects.toMatchObject({ code: 'DISPOSED' })
  await second.aborted
  await expect(clips.loadClip('bend')).rejects.toMatchObject({ code: 'DISPOSED', selector: '' })
  expect(() => clips.releaseClip('bend')).toThrow(expect.objectContaining({ code: 'DISPOSED' }))
  clips.invalidate(live.keys())
  expect(clips.getClipStats()).toEqual({ clips: 0, pending: 0, buffers: 0, bytes: 0 })
})

test('a failed transfer fails its clips once and can be retried, even from the manager', async () => {
  let retry: Promise<unknown> | undefined
  const { clips, timings } = await rig({
    async run(work) {
      try { return await work() } catch (error) {
        retry ??= clips.loadClip('bend')
        throw error
      }
    },
  })
  const both = Promise.allSettled([clips.loadClip('bend'), clips.loadClip('smile')])
  ;(await server.hit(0)).send(500)
  for (const result of await both) {
    expect(result).toMatchObject({ status: 'rejected', reason: { message: 'Failed to load buffer "rig-motion.bin": 500' } })
  }
  ;(await server.hit(1)).send()
  await retry
  expect(hits).toHaveLength(2)
  expect(timings.map(({ index }) => index)).toEqual([0])
  expect(clips.getClipStats()).toEqual({ clips: 1, pending: 0, buffers: 1, bytes: motion })
})

test('a failed shared read is asked for again on retry', async () => {
  let failed = false
  const { clips } = await rig({ sharedBuffer: () => failed ? undefined : Promise.reject(new Error('scene read failed')) })
  await expect(clips.loadClip('bend')).rejects.toThrow('scene read failed')
  failed = true
  const retry = clips.loadClip('bend')
  ;(await server.hit(0)).send()
  await retry
})

test('invalidation retires only clips that use a departing node', async () => {
  const { clips, live } = await rig()
  const loading = clips.loadClips(['bend', 'smile'])
  ;(await server.hit(0)).send()
  const [bend, smile] = await loading
  // bend targets 1 and 2. smile targets 5.
  clips.invalidate([0, 2, 3])
  const replacement = live.get(2)!.clone(false)
  live.set(2, replacement)
  expect(clips.getClipStats().clips).toBe(1)
  expect(await clips.loadClip('smile')).toBe(smile)
  const rebound = await clips.loadClip('bend')
  expect(rebound).not.toBe(bend)
  expect(rebound.tracks[0].name).toBe(`${replacement.uuid}.quaternion`)
  expect(hits).toHaveLength(1)
})

test('invalidation rejects an affected pending clip and spares the others', async () => {
  const { clips, live } = await rig()
  const bend = clips.loadClip('bend'), smile = clips.loadClip('smile')
  const hit = await server.hit(0)
  clips.invalidate([2])
  live.delete(2)
  await expect(bend).rejects.toMatchObject({ code: 'RELEASED', selector: 'bend', ids: [2] })
  hit.send()
  expect((await smile).name).toBe('smile')
  expect(hits).toHaveLength(1)
  await expect(clips.loadClip('bend')).rejects.toMatchObject({ code: 'UNRESOLVED_TARGET', ids: [2] })
})

test('releasing from onClipBuilt or from the manager rejects instead of handing out a retired clip', async () => {
  let when = 'built'
  const { clips } = await rig({
    onClipBuilt() { if (when === 'built') clips.releaseClip('bend') },
    async run(work) {
      const clip = await work()
      if (when === 'end') clips.releaseClip('bend')
      return clip
    },
  })
  state.hold = false
  for (when of ['built', 'end']) {
    await expect(clips.loadClip('bend')).rejects.toMatchObject({ code: 'RELEASED' })
    expect(clips.getClipStats()).toEqual({ clips: 0, pending: 0, buffers: 0, bytes: 0 })
  }
  when = 'never'
  expect((await clips.loadClip('bend')).name).toBe('bend')
})

test('private transport uses the loader URL modifier, headers and credentials', async () => {
  const { clips, loader, manager } = await rig()
  state.hold = false
  const seen: string[] = []
  manager.setURLModifier(url => { seen.push(url); return url })
  loader.setRequestHeader({ 'x-token': 'secret' }).setWithCredentials(true)
  const fetched = spyOn(globalThis, 'fetch')
  try {
    await clips.loadClip('bend')
    expect(fetched.mock.calls[0][1]).toMatchObject({ credentials: 'include' })
  } finally {
    fetched.mockRestore()
  }
  expect(seen).toHaveLength(1)
  expect(seen[0]).toEndWith('/synthetic/rig-motion.bin')
  expect(hits[0].headers.get('x-token')).toBe('secret')
})

test('the URL modifier decides which file is fetched', async () => {
  const { clips, manager } = await rig({ edit: json => { json.buffers[1].uri = 'missing.bin' } })
  state.hold = false
  manager.setURLModifier(url => url.replace('missing.bin', 'rig-motion.bin'))
  await clips.loadClip('bend')
  expect(hits.map(hit => hit.name)).toEqual(['rig-motion.bin'])
})

test('aborting the manager cancels the transfer without poisoning a retry', async () => {
  const { clips, manager } = await rig()
  const loading = clips.loadClip('bend')
  const { aborted } = await server.hit(0)
  manager.abort()
  await expect(loading).rejects.toMatchObject({ name: 'AbortError' })
  await aborted
  const retry = clips.loadClip('bend')
  ;(await server.hit(1)).send()
  await retry
})

test('releasing as the manager starts the load makes no request and retains nothing', async () => {
  const { clips } = await rig({
    run(work) {
      clips.releaseClip('bend')
      return work()
    },
  })
  state.hold = false
  await expect(clips.loadClip('bend')).rejects.toMatchObject({ code: 'RELEASED' })
  await Bun.sleep(5)
  expect(hits).toEqual([])
  expect(clips.getClipStats()).toEqual({ clips: 0, pending: 0, buffers: 0, bytes: 0 })
})
