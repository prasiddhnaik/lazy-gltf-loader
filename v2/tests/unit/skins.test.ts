import { afterAll, expect, test } from 'bun:test'
import { LoadingManager, type SkinnedMesh } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src/experimental'

globalThis.ProgressEvent ??= Event as unknown as typeof ProgressEvent
const requests: string[] = []
const server = Bun.serve({
  port: 0, hostname: '127.0.0.1',
  fetch(request) {
    const name = new URL(request.url).pathname.slice(1)
    requests.push(name)
    return new Response(Bun.file(import.meta.dir + '/../animation/fixtures/synthetic/' + name))
  },
})
afterAll(() => server.stop(true))
const rig = (exclude: string[]) => createOpen(new GLTFLoader(new LoadingManager()))(
  server.url.href + 'rig-separate.gltf', { exclude })

test('renewed parser uses the original live bones and shares a skin until its last owner releases it', async () => {
  requests.length = 0
  const session = await rig(['Left','Right'])
  const [left, right] = await Promise.all(['Left','Right'].map(name => session.loadNode(name))) as SkinnedMesh[]
  const skeleton = left.skeleton
  expect(right.skeleton).toBe(skeleton)
  skeleton.computeBoneTexture()
  let disposed = 0
  skeleton.boneTexture!.addEventListener('dispose', () => disposed++)
  session.detach('Right')
  session.release('Left')
  expect(disposed).toBe(0)
  expect((await session.loadNode('Left') as SkinnedMesh).skeleton).toBe(skeleton)
  session.release('Left')
  session.release('Right')
  expect(disposed).toBe(1)
  const replacement = (await session.loadNode('Right') as SkinnedMesh).skeleton
  expect(replacement).not.toBe(skeleton)
  expect(session.getNodeById(1)).toBe(replacement.bones[0])
  expect(session.getNodeById(2)).toBe(replacement.bones[1])
  expect(replacement.bones[1].parent).toBe(replacement.bones[0])
  replacement.computeBoneTexture()
  replacement.boneTexture!.addEventListener('dispose', () => disposed++)
  session.dispose()
  session.dispose()
  expect(disposed).toBe(2)
  expect(requests.filter(file => file === 'rig-mesh.bin')).toHaveLength(1)
  expect(requests).not.toContain('rig-motion.bin')
})

test('cannot detach the only joint subtree of a live skinned mesh', async () => {
  requests.length = 0
  await expect(rig(['Rig'])).rejects.toMatchObject({ code: 'UNSUPPORTED', ids: [3,1,2] })
  expect(requests).toEqual(['rig-separate.gltf'])
})

test('a completed clip can supply the later mesh read without a second shared binary request', async () => {
  requests.length = 0
  const session = await createOpen(new GLTFLoader())(server.url.href + 'rig-shared.gltf',
    { exclude: ['Left', 'Right', 'Face'] })
  expect(requests).toEqual(['rig-shared.gltf'])
  const bend = await session.loadClip('bend')
  await session.loadNode('Left')
  session.releaseClip('bend')
  const again = await session.loadClip('bend')
  expect(again).not.toBe(bend)
  expect(again.tracks[0].values).toEqual(bend.tracks[0].values)
  expect(requests).toEqual(['rig-shared.gltf', 'rig.bin'])
  session.dispose()
})

test('a batch never hands out a cached clip whose target left during a sibling build', async () => {
  const session = await rig(['Face'])
  await session.loadNode('Face')
  await session.loadClip('smile')
  const both = session.loadClips(['smile', 'bend'])
  session.detach('Face')
  await expect(both).rejects.toMatchObject({ code: 'RELEASED', ids: [5] })
  expect(session.getClipStats().clips).toBe(1)
  session.dispose()
})

test('releasing the last morph or skin owner drops the complete shared binary', async () => {
  for (const name of ['Face', 'Left']) {
    requests.length = 0
    const session = await createOpen(new GLTFLoader())(server.url.href + 'rig-shared.gltf',
      { exclude: ['Left', 'Right', 'Face'] })
    await session.loadNode(name)
    await session.loadClip('bend')
    session.releaseClip('bend')
    session.release(name)
    expect(requests).toEqual(['rig-shared.gltf', 'rig.bin'])
    await session.loadClip('bend')
    expect(requests, name).toEqual(['rig-shared.gltf', 'rig.bin', 'rig.bin'])
    session.dispose()
  }
})
