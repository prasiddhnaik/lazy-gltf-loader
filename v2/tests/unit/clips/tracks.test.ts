import { afterAll, describe, expect, test } from 'bun:test'
import {
  AnimationMixer, Group, LoopOnce, Mesh, PropertyBinding, type AnimationClip, type Interpolant, type KeyframeTrack, type Object3D,
} from 'three'
import { files, serve, setup } from './harness'

const server = serve()
afterAll(server.stop)

/** The runtime method that three's types leave out. Cubic tracks replace it. */
const interpolant = (track: KeyframeTrack) => (track as unknown as { createInterpolant(): Interpolant }).createInterpolant()
function samples(track: KeyframeTrack) {
  const times = [...track.times], evaluator = interpolant(track)
  const points = [times[0] - 1, ...times, ...times.slice(1).flatMap((b, i) => [0.25, 0.5, 0.75].map(p => times[i] + (b - times[i]) * p)), times.at(-1)! + 1]
  return points.map(time => Array.from(evaluator.evaluate(time) as ArrayLike<number>))
}
const bound = (root: Object3D, track: KeyframeTrack) => {
  const { nodeName, propertyName } = PropertyBinding.parseTrackName(track.name)
  return [(PropertyBinding.findNode(root, nodeName) as Object3D).uuid, propertyName]
}

for (const file of [files.banzi, files.separate, files.shared, ...files.khronos]) {
  test(`every clip of ${file.split('/').pop()} matches stock r187`, async () => {
    const { clips, stock, live } = await setup(server.url, file)
    const names = [...live.values()].map(node => node.name)
    const loaded = await clips.loadClips()
    expect(loaded.map(clip => clip.name)).toEqual(stock.animations.map(clip => clip.name))
    expect(clips.clipNames).toEqual(stock.animations.map(clip => clip.name))
    loaded.forEach((clip, i) => {
      const reference = stock.animations[i]
      expect(clip.duration).toBe(reference.duration)
      expect(clip.tracks.length).toBe(reference.tracks.length)
      clip.tracks.forEach((track, j) => {
        const expected = reference.tracks[j]
        expect(track.constructor).toBe(expected.constructor)
        expect([...track.times]).toEqual([...expected.times])
        expect([...track.values]).toEqual([...expected.values])
        expect(samples(track)).toEqual(samples(expected))
        expect(track.name).toStartWith(bound(stock.scene, expected)[0])
        expect(bound(stock.scene, track)).toEqual(bound(stock.scene, expected))
      })
    })
    expect([...live.values()].map(node => node.name)).toEqual(names)
  })
}

test('a mixer drives joints and every primitive of a morph mesh', async () => {
  const { clips, live, stock } = await setup(server.url, files.separate)
  const play = (clip: AnimationClip, time: number) => {
    const mixer = new AnimationMixer(stock.scene)
    mixer.clipAction(clip).setLoop(LoopOnce, 1).play()
    mixer.setTime(time)
    const pose = [live.get(1)!.position.toArray(), live.get(2)!.quaternion.toArray(),
      ...live.get(5)!.children.map(part => [...(part as Mesh).morphTargetInfluences!])]
    mixer.stopAllAction()
    mixer.uncacheRoot(stock.scene)
    return pose
  }
  const loaded = await clips.loadClips()
  for (const [i, clip] of loaded.entries()) for (const part of [0.2, 0.5, 0.8]) {
    expect(play(clip, clip.duration * part)).toEqual(play(stock.animations[i], clip.duration * part))
  }
  const smile = play(loaded[1], loaded[1].duration / 2)
  expect(smile.slice(2)).toHaveLength(2)
  expect(smile[2].some(value => value !== 0)).toBe(true)
  expect(smile[3]).toEqual(smile[2])
})

test('weights skip nested source nodes and application children', async () => {
  const { clips, live } = await setup(server.url, files.separate, { edit: json => { json.nodes[5].children = [4] } })
  const face = live.get(5)!, nested = live.get(4) as Mesh, app = new Mesh()
  nested.morphTargetInfluences = [0]
  app.morphTargetInfluences = [0]
  const parts = [...face.children]
  face.add(nested, app)
  const clip = await clips.loadClip('smile')
  expect(clip.tracks.map(track => track.name)).toEqual(parts.map(part => `${part.uuid}.morphTargetInfluences`))
})

test('colliding names bind by source ID, and a channel without a target is ignored', async () => {
  const { clips, live } = await setup(server.url, files.names)
  const targets = async (name: string) => (await clips.loadClip(name)).tracks.map(track => track.name)
  expect(await targets('collision')).toEqual([1, 2, 3, 4].map(id => `${live.get(id)!.uuid}.position`))
  expect(await targets('duplicates')).toEqual([1, 2, 4].map(id => `${live.get(id)!.uuid}.position`))
  expect(await targets('targetless')).toEqual([`${live.get(1)!.uuid}.position`])
})

describe('accessor storage', () => {
  const uri = (data: ArrayBuffer) => `data:application/octet-stream;base64,${Buffer.from(data).toString('base64')}`
  const track = async (bytes: ArrayBuffer, bufferViews: object[], output: object, path = 'translation') => {
    const { clips } = await setup(server.url, files.separate, {
      edit: json => {
        json.buffers = [{ uri: uri(bytes), byteLength: bytes.byteLength }]
        json.bufferViews = bufferViews
        json.accessors = [{ bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR' }, output]
        json.animations = [{
          extras: { tags: ['a'] }, samplers: [{ input: 0, output: 1 }],
          channels: [{ sampler: 0, target: { node: 1, path } }],
        }]
      },
    })
    const clip = await clips.loadClip(0)
    expect(clip.name).toBe('animation_0')
    expect(clip.userData).toEqual({ tags: ['a'] })
    expect([...clip.tracks[0].times]).toEqual([0, 1])
    return [...clip.tracks[0].values]
  }

  test('strided and normalized', async () => {
    const data = new ArrayBuffer(8 + 2 * 12)
    new Float32Array(data, 0, 2).set([0, 1])
    new Int16Array(data, 8).set([99, 32767, 0, 0, -32767, 99, 99, 0, 32767, 0, 0, 99])
    const values = await track(data, [{ buffer: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 24, byteStride: 12 }],
      { bufferView: 1, byteOffset: 2, componentType: 5122, normalized: true, count: 2, type: 'VEC4' }, 'rotation')
    expect(values).toEqual([1, 0, 0, -1, 0, 1, 0, 0])
  })

  for (const dense of [true, false]) test(`sparse ${dense ? 'over a view' : 'over zeros'}`, async () => {
    const data = new ArrayBuffer(8 + 24 + 4 + 12)
    new Float32Array(data, 0, 8).set([0, 1, 1, 2, 3, 4, 5, 6])
    new Uint16Array(data, 32, 1).set([1])
    new Float32Array(data, 36, 3).set([7, 8, 9])
    const values = await track(data, [8, 24, 4, 12].map((byteLength, i) => ({ buffer: 0, byteOffset: [0, 8, 32, 36][i], byteLength })), {
      ...dense && { bufferView: 1 }, componentType: 5126, count: 2, type: 'VEC3',
      sparse: { count: 1, indices: { bufferView: 2, componentType: 5123 }, values: { bufferView: 3 } },
    })
    expect(values).toEqual([...dense ? [1, 2, 3] : [0, 0, 0], 7, 8, 9])
  })

  test('tracks never alias the retained buffer', async () => {
    let shared: Promise<ArrayBuffer>
    const { clips, stock } = await setup(server.url, files.separate, { sharedBuffer: () => shared })
    shared = stock.parser.getDependency('buffer', 1)
    const before = [...new Uint8Array(await shared)]
    const clip = await clips.loadClip('bend')
    for (const { times, values } of clip.tracks) { times.fill(9); values.fill(9) }
    expect([...new Uint8Array(await shared)]).toEqual(before)
    clips.releaseClip('bend')
    expect((await clips.loadClip('bend')).tracks[0].times[1]).not.toBe(9)
  })
})

test('a child mesh under a single-primitive morph node stays unbound', async () => {
  const { clips, live } = await setup(server.url, files.separate, {
    edit: json => { json.animations[1].channels[0].target.node = 3 },
  })
  const node = live.get(3) as Mesh, child = new Mesh()
  child.morphTargetInfluences = [0]
  node.morphTargetInfluences = [0, 0]
  node.add(new Group().add(child))
  expect((await clips.loadClip('smile')).tracks.map(track => track.name)).toEqual([`${node.uuid}.morphTargetInfluences`])
})
