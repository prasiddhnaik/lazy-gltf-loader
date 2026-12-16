import { expect, spyOn, test } from 'bun:test'
import { BufferGeometry, type Mesh } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src/experimental'

globalThis.ProgressEvent ??= Event as unknown as typeof ProgressEvent

test('failed morph subtrees neither accumulate geometry nor pin scene bytes', async () => {
  const dir = import.meta.dir + '/../animation/fixtures/synthetic/'
  const doc = await Bun.file(dir + 'rig-shared.gltf').json()
  doc.nodes.push({ name: 'Optional', children: [5, 4] })
  doc.scenes[0].nodes = [0, 6]
  doc.buffers.push({ ...doc.buffers[0], uri: 'right.bin' })
  doc.bufferViews[5].buffer = 1
  let reads = 0, failures = 0
  let face = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/model.gltf') return Response.json(doc)
      if (path === '/rig.bin') reads++
      if (path === '/right.bin' && failures < 20) {
        await face.promise
        failures++
        return new Response(null, { status: 503 })
      }
      return new Response(Bun.file(dir + 'rig.bin'))
    },
  })
  const loader = new GLTFLoader().register(parser => {
    const load = parser.loadMesh.bind(parser)
    parser.loadMesh = async id => {
      const mesh = await load(id)
      if (id === 2) face.resolve()
      return mesh
    }
    return { name: 'WaitForMorph' }
  })
  const dispose = spyOn(BufferGeometry.prototype, 'dispose')
  try {
    const session = await createOpen(loader)(server.url.href + 'model.gltf', { exclude: ['Optional'] })
    for (let i = 0; i < 20; i++) {
      face = Promise.withResolvers<void>()
      await expect(session.loadNode('Optional')).rejects.toThrow('right.bin')
      expect(session.getNodeById(5)).toBeUndefined()
    }
    const failedReads = reads
    await session.loadClip('bend')
    const afterFailures = reads - failedReads
    session.releaseClip('bend')
    await session.loadNode('Optional')
    const geometry = (session.getNodeById(5)!.children[0] as Mesh).geometry
    let releasedMorph = 0
    geometry.addEventListener('dispose', () => releasedMorph++)
    session.release('Optional')
    expect(releasedMorph).toBe(1)
    const before = reads
    await session.loadClip('bend')
    const afterRelease = reads - before
    const released = dispose.mock.calls.length
    session.dispose()
    expect({ failures, afterFailures, afterRelease, extraGeometries: dispose.mock.calls.length - released })
      .toEqual({ failures: 20, afterFailures: 1, afterRelease: 1, extraGeometries: 0 })
  } finally { dispose.mockRestore(); server.stop(true) }
})

test('morph views requested after a sibling failure cannot repopulate the scene cache', async () => {
  const dir = import.meta.dir + '/../animation/fixtures/synthetic/'
  const doc = await Bun.file(dir + 'rig-shared.gltf').json()
  doc.nodes.push({ name:'Optional', children:[5,4] })
  doc.scenes[0].nodes = [0,6]
  for (const uri of ['right.bin','base.bin','targets.bin']) doc.buffers.push({ ...doc.buffers[0], uri })
  doc.bufferViews[5].buffer = 1
  doc.bufferViews[6].buffer = 2
  for (const id of [7,8,9,10,11,12]) doc.bufferViews[id].buffer = 3
  const resume = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>()
  let reads = 0
  const server = Bun.serve({
    hostname:'127.0.0.1', port:0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/model.gltf') return Response.json(doc)
      if (path === '/base.bin') await resume.promise
      if (path === '/right.bin') return new Response(null,{status:503})
      if (path === '/targets.bin') reads++
      return new Response(Bun.file(dir + 'rig.bin'))
    },
  })
  const loader = new GLTFLoader().register(parser => {
    const load = parser.loadMesh.bind(parser)
    parser.loadMesh = async id => {
      const mesh = await load(id)
      if (id === 2) finished.resolve()
      return mesh
    }
    return { name:'ObserveLateMorph' }
  })
  try {
    const session = await createOpen(loader)(server.url.href+'model.gltf', {exclude:['Optional']})
    await expect(session.loadNode('Optional')).rejects.toThrow('right.bin')
    resume.resolve()
    await finished.promise
    expect(reads).toBe(1)
    await session.loadClip('bend')
    session.dispose()
    expect(reads).toBe(2)
  } finally { resume.resolve(); server.stop(true) }
})
