import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { AnimationMixer, LoadingManager, Vector3, type Object3D, type SkinnedMesh } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen, type AnimationSession } from '../../src/experimental'

globalThis.ProgressEvent ??= Event as unknown as typeof ProgressEvent
const dir = import.meta.dir + '/../animation/fixtures/synthetic/'
const actor = await Bun.file(dir + 'rig-separate.gltf').json()
actor.nodes.push({ name: 'Actor', children: [0,3] })
actor.scenes[0].nodes = [6,5]
// One branch contains its own joints. Its inverse bind matrices may arrive
// before the mesh succeeds. The other branch has independent storage.
actor.buffers.push({ ...actor.buffers[0], uri: 'body.bin' }, { ...actor.buffers[0], uri: 'bones.bin' })
for (const id of [0,1,2,4]) actor.bufferViews[id].buffer = 2
actor.bufferViews[3].buffer = 3
const mixed = await Bun.file(dir + 'rig-separate.gltf').json()
mixed.nodes[4] = { name: 'Right', mesh: 0 }
const requests: string[] = []
const gates = new Map<string, ReturnType<typeof Promise.withResolvers<number>>>()
const server = Bun.serve({
  port: 0, hostname: '127.0.0.1',
  async fetch(req) {
    const file = new URL(req.url).pathname.slice(1)
    requests.push(file)
    if (file === 'actor.gltf') return Response.json(actor)
    if (file === 'mixed.gltf') return Response.json(mixed)
    const status = await gates.get(file)?.promise
    if (status && status !== 200) return new Response(null, { status })
    return new Response(Bun.file(dir + (['body.bin','bones.bin'].includes(file) ? 'rig-mesh.bin' : file)))
  },
})
beforeEach(() => { requests.length = 0; gates.clear() })
afterAll(() => server.stop(true))
function hold(file: string) {
  const gate = Promise.withResolvers<number>()
  gates.set(file, gate)
  return (status = 200) => { gates.delete(file); gate.resolve(status) }
}
async function requested(file: string) {
  while (!requests.includes(file)) await Bun.sleep(1)
}
const open = (file = 'actor.gltf', exclude = ['Actor', 'Face']) =>
  createOpen(new GLTFLoader(new LoadingManager()))(server.url.href + file, { exclude })
async function verify(session: AnimationSession, branch: Object3D) {
  const mesh = branch.getObjectByName('Left') as SkinnedMesh
  const pose = () => {
    session.scene.updateMatrixWorld(true)
    return Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) =>
      mesh.getVertexPosition(i, new Vector3()))
  }
  expect(mesh.skeleton.bones.map((bone,i) => bone === session.getNodeById(i + 1))).toEqual([true,true])
  const mixer = new AnimationMixer(session.scene), clip = await session.loadClip('bend')
  const before = pose()
  mixer.clipAction(clip).play()
  mixer.setTime(clip.duration / 2)
  expect(Math.max(...pose().map((v, i) => v.distanceTo(before[i])))).toBeGreaterThan(.3)
  mixer.stopAllAction()
  mixer.uncacheRoot(session.scene)
}
for (const fault of ['failure','abort']) test('live self-contained skeleton after ' + fault, async () => {
  const session = await open(), send = hold('body.bin')
  const cancel = new AbortController()
  const first = session.loadNode('Actor', { signal: cancel.signal })
  await requested('bones.bin')
  await requested('body.bin')
  if (fault === 'abort') cancel.abort()
  else send(503)
  await expect(first).rejects.toThrow()
  const retry = session.loadNode('Actor')
  if (fault === 'abort') send()
  await verify(session, await retry)
  session.dispose()
})
test('releasing a rig while an unrelated branch is loading never reuses dead bones', async () => {
  const session = await open()
  await session.loadNode('Actor')
  const send = hold('rig-mesh.bin'), other = session.loadNode('Face')
  await requested('rig-mesh.bin')
  session.release('Actor')
  const replacement = await session.loadNode('Actor')
  send()
  await other
  await verify(session, replacement)
  session.dispose()
})
test('one binary serves a concurrent mesh and clip even if the clip caller leaves', async () => {
  const session = await open('rig-shared.gltf', ['Left','Right','Face'])
  const send = hold('rig.bin')
  const clip = session.loadClip('bend')
  await requested('rig.bin')
  const node = session.loadNode('Left')
  await Bun.sleep(10)
  session.releaseClip('bend')
  send()
  await expect(clip).rejects.toMatchObject({ code: 'RELEASED' })
  expect((await node).name).toBe('Left')
  await session.loadClip('bend')
  expect(requests.filter(f => f === 'rig.bin')).toHaveLength(1)
  session.dispose()
})
test('mixed skinned and ordinary instances of one mesh retain their own type', async () => {
  const session = await open('mixed.gltf', ['Right'])
  const right = await session.loadNode('Right') as SkinnedMesh
  expect(right.isSkinnedMesh).toBeFalsy()
  session.release('Right')
  expect((session.getNodeById(3) as SkinnedMesh).skeleton.bones[0].name).toBe('Hip')
  session.dispose()
})
test('private motion fetch honors use-credentials on the loader', async () => {
  const loader = new GLTFLoader().setCrossOrigin('use-credentials')
  const session = await createOpen(loader)(server.url.href + 'rig-separate.gltf', { exclude: [] })
  const request = spyOn(globalThis, 'fetch')
  try {
    await session.loadClip(0)
    expect(request.mock.calls[0][1]?.credentials).toBe('include')
  } finally { request.mockRestore(); session.dispose() }
})
