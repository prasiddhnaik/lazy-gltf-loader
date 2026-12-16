import { expect, test } from 'bun:test'
import { LoadingManager, Mesh } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src/experimental'

// Use the public entry and real r187 request and parser caches. A second scene
// opened with the same caller-owned loader must have an independent lifetime.
test.each([false, true])('shares geometry only within a session (fault = %p)', async fault => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const document = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0, 1, 2] }],
    nodes: [{ name: 'Front', mesh: 0 }, { name: 'Back', mesh: 1 }, { name: 'Other', mesh: 1 }],
    meshes: [0, 1].map(material => ({ primitives: [{ attributes: { POSITION: 0 }, material }] })),
    materials: [{ name: 'Paint' }, { name: 'Fabric' }],
    buffers: [{ uri: 'vertices.bin', byteLength: positions.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3',
      min: [0, 0, 0], max: [1, 1, 0] }],
  }
  const requests: string[] = []
  let failNext = fault
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      requests.push(path)
      if (req.headers.get('x-scene') !== 'demo') return new Response(null, { status: 403 })
      if (path === '/models/one/car.gltf') return Response.json(document)
      if (path === '/models/one/positions.bin') {
        if (!failNext) return new Response(positions)
        failNext = false
        return new Response(null, { status: 503 })
      }
      return new Response(null, { status: 404 })
    },
  })
  // Bun lacks the DOM progress event constructed by Three.FileLoader.
  const shim = typeof ProgressEvent === 'undefined'
  if (shim) Object.defineProperty(globalThis, 'ProgressEvent', { value: Event, configurable: true })
  try {
    const manager = new LoadingManager().setURLModifier(url => url.replace('vertices.bin', 'positions.bin'))
    const loader = new GLTFLoader(manager).setPath(server.url.href + 'models/').setRequestHeader({ 'x-scene': 'demo' })
    const open = createOpen(loader)
    const a = await open('one/car.gltf', { exclude: fault ? ['Front', 'Back', 'Other'] : ['Back', 'Other'] })
    if (fault) {
      const failed = await Promise.allSettled([a.loadNode('Front'), a.loadNode('Back')])
      expect(failed.map(r => r.status)).toEqual(['rejected', 'rejected'])
      expect(a.scene.children).toHaveLength(0)
    }
    const [front, back] = await Promise.all([a.loadNode('Front'), a.loadNode('Back')]) as Mesh[]
    const other = await a.loadNode('Other') as Mesh
    const bin = '/models/one/positions.bin'
    expect(requests).toEqual(['/models/one/car.gltf', ...(fault ? [bin, bin] : [bin])])
    expect(back.geometry).toBe(front.geometry)
    expect(back.material).not.toBe(front.material)
    expect(other).not.toBe(back)
    expect(other.material).toBe(back.material)
    let materialsFreed = 0, geometriesFreed = 0
    for (const material of [back.material].flat()) material.addEventListener('dispose', () => materialsFreed++)
    front.geometry.addEventListener('dispose', () => geometriesFreed++)
    a.detach('Other')
    a.release('Back')
    expect(materialsFreed).toBe(0)
    const reloaded = await a.loadNode('Back') as Mesh
    expect(reloaded).not.toBe(back)
    expect(reloaded.geometry).toBe(front.geometry)
    expect(reloaded.material).toBe(other.material)
    a.release('Other')
    expect(materialsFreed).toBe(0)
    a.release('Back')
    expect(materialsFreed).toBe(1)
    expect(geometriesFreed).toBe(0)
    expect(requests.filter(path => path === bin)).toHaveLength(fault ? 2 : 1)
    const b = await open('one/car.gltf', { exclude: ['Back'] })
    a.dispose()
    expect(geometriesFreed).toBe(1)
    expect(materialsFreed).toBe(1)
    const second = await b.loadNode('Back') as Mesh
    expect(second.geometry).not.toBe(back.geometry)
    expect(second.parent).toBe(b.scene)
    b.dispose()
  } finally {
    server.stop(true)
    if (shim) Reflect.deleteProperty(globalThis, 'ProgressEvent')
  }
})
