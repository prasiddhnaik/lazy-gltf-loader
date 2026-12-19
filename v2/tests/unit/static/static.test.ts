import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import { Loader, LoadingManager, Texture, type Mesh, type MeshBasicMaterial, type Object3D } from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { SelectionError } from '../../../src/experimental/contract'
import { createOpen } from '../../../src/experimental/static'
import { banzi } from '../../manifest'

// Real HTTP through Three's FileLoader. Image decoding is replaced, since Bun has no DOM.
// FileLoader also constructs ProgressEvent, which Bun lacks. Without it, every load hangs.
globalThis.ProgressEvent ??= Event as unknown as typeof ProgressEvent

const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
const primitive = (accessor: number, material?: number) => ({ attributes: { POSITION: accessor }, material })
const view = (buffer: number) => ({ buffer, byteLength: 36 })
const accessor = (bufferView: number) => ({
  bufferView, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0],
})
const car = {
  asset: { version: '2.0' },
  scene: 0,
  scenes: [{ name: 'Garage', nodes: [7, 0, 6] }],
  nodes: [
    { name: 'Vehicle', mesh: 0, translation: [10, 0, 0], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [2, 2, 2], children: [1, 2, 3, 4] },
    { name: 'Body.main', mesh: 1 },
    { name: 'Interior.001', mesh: 2, translation: [1, 2, 3], scale: [1, 3, 1], children: [5] },
    { name: 'Engine', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1] },
    { name: 'Trim' },
    { name: 'Seat', mesh: 1, translation: [0, 1, 0] },
    { name: 'Twin' },
    { name: 'Twin' },
    { name: 'Orphan' },
  ],
  meshes: [
    { name: 'shell', primitives: [primitive(0), primitive(0)] },
    { name: 'panel', primitives: [primitive(0)] },
    { name: 'cabin', primitives: [primitive(1, 0)] },
  ],
  materials: [{ name: 'fabric', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
  textures: [{ source: 0 }],
  images: [{ uri: '../shared/interior.png' }],
  accessors: [accessor(0), accessor(1)],
  bufferViews: [view(0), view(1)],
  buffers: [{ uri: 'body.bin', byteLength: 36 }, { uri: 'interior.bin', byteLength: 36 }],
  animations: [{
    name: 'deferred motion',
    samplers: [{ input: 0, output: 0 }],
    channels: [{ sampler: 0, target: { node: 2, path: 'translation' } }],
  }],
}

let requests: string[] = []
let document: object = car
const broken = new Set<string>()
const gates = new Map<string, Promise<void>>()
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    const file = pathname.split('/').pop() ?? ''
    requests.push(pathname)
    await gates.get(file)
    if (broken.has(file)) return new Response('broken', { status: 500 })
    if (pathname.startsWith('/examples/banzi2/')) return new Response(Bun.file(join(import.meta.dir, '../../../..', pathname)))
    if (pathname === '/models/car.gltf') return Response.json(document)
    if (/^\/models\/(body|interior)\.bin$/.test(pathname)) return new Response(positions)
    if (pathname === '/shared/interior.png') return new Response('image')
    return new Response('missing', { status: 404 })
  },
})
afterAll(() => server.stop(true))

beforeEach(() => {
  requests = []
  document = car
  broken.clear()
  gates.clear()
})

const origin = `http://127.0.0.1:${server.port}`
const url = `${origin}/models/car.gltf`
const files = () => requests.map(path => path.split('/').pop())

class ImageStub extends Loader<Texture> {
  override load(source: string, onLoad: (data: Texture) => void, _progress?: unknown, onError?: (error: unknown) => void) {
    fetch(source).then(response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      onLoad(new Texture())
    }).catch(onError)
  }
}

function makeLoader() {
  const manager = new LoadingManager()
  manager.addHandler(/\.(png|jpg)$/, new ImageStub(manager))
  return new GLTFLoader(manager)
}
const open = (exclude: string[], loader = makeLoader()) => createOpen(loader)(url, { exclude })

test.each(['buffers', 'images'] as const)('rejects foreign %s before loading model resources', async field => {
  document = { ...car, [field]: [{ uri: 'https://other.invalid/resource' }] }
  const error = await failure(open([]))
  expect(error.code).toBe('UNSUPPORTED')
  expect(error.message).toContain('resource origin')
  expect(files()).toEqual(['car.gltf'])
})

test('accepts absolute buffer URLs on the model origin', async () => {
  document = { ...car, buffers: car.buffers.map(buffer => ({ ...buffer, uri: origin + '/models/' + buffer.uri })) }
  const session = await open(['Interior.001'])
  session.dispose()
  expect(files()).toEqual(['car.gltf', 'body.bin'])
})

function gate(file: string) {
  const { promise, resolve } = Promise.withResolvers<void>()
  gates.set(file, promise)
  return resolve
}

async function until(condition: () => boolean) {
  while (!condition()) await Bun.sleep(1)
}

async function failure(promise: Promise<unknown>): Promise<SelectionError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason)
  expect(error).toBeInstanceOf(SelectionError)
  return error as SelectionError
}

function nodeNamed(root: Object3D, name: string) {
  const found: Object3D[] = []
  root.traverse(object => { if (object.userData.name === name) found.push(object) })
  expect(found).toHaveLength(1)
  return found[0]
}

// Source-node names, authored order, and transforms. Mesh primitives appear as 'primitive'.
interface Shape { name: string; type: string; local: number[]; world: number[]; children: Shape[] }
const shape = (object: Object3D): Shape => ({
  name: object.userData.name ? `${object.userData.name}|${object.name}` : 'primitive',
  type: object.type,
  local: object.matrix.toArray(),
  world: object.matrixWorld.toArray(),
  children: object.children.map(shape),
})

describe('open', () => {
  test('loads only resources used by the initial scene and preserves relative URLs', async () => {
    const session = await open(['Interior.001'])
    expect(requests).toEqual(['/models/car.gltf', '/models/body.bin'])
    await session.loadNode('Interior.001')
    expect(requests.slice(2).sort()).toEqual([ '/models/interior.bin', '/shared/interior.png'])
  })

  test('matches a normal load after nested and out-of-order mounts', async () => {
    const eager: GLTF = await makeLoader().loadAsync(url)
    const session = await open(['Engine', 'Body.main', 'Interior.001'])
    const vehicle = nodeNamed(session.scene, 'Vehicle')
    expect(vehicle.children).toHaveLength(3)
    await session.loadNode('Engine')
    await session.loadNode('Body.main')
    const interior = await session.loadNode('Interior.001')

    expect(interior.parent).toBe(vehicle)
    expect(interior.name).toBe('Interior001')
    expect(interior.userData.name).toBe('Interior.001')
    expect(session.scene.children.map(shape)).toEqual(eager.scene.children.map(shape))
  })

  test('inserts deferred scene roots in authored order', async () => {
    const session = await open(['Vehicle'])
    expect(requests).toHaveLength(1)
    const vehicle = await session.loadNode('Vehicle')
    expect(session.scene.children[1]).toBe(vehicle)
    expect(session.scene.children.map(node => node.userData.name)).toEqual(['Twin', 'Vehicle', 'Twin'])
  })

  test('returns live nodes that share one mesh', async () => {
    const session = await open([])
    for (const name of ['Vehicle', 'Body.main', 'Seat', 'Interior.001']) {
      expect(await session.loadNode(name)).toBe(nodeNamed(session.scene, name))
    }
    expect(requests).toHaveLength(4)
  })

  test('keeps application objects and custom loader plugins', async () => {
    let parsers = 0
    const loader = makeLoader().register(() => ({ name: `counter-${parsers++}` }))
    const session = await open(['Interior.001'], loader)
    const extra = session.scene.clone(false)
    nodeNamed(session.scene, 'Vehicle').add(extra)
    await session.loadNode('Interior.001')
    expect(parsers).toBe(1)
    expect(extra.parent).toBe(nodeNamed(session.scene, 'Vehicle'))
  })

  test('honors loader path and resourcePath', async () => {
    const loader = makeLoader().setPath(`${origin}/models/`)
    await createOpen(loader)('car.gltf', { exclude: ['Interior.001'] })
    expect(requests).toEqual(['/models/car.gltf', '/models/body.bin'])
    loader.setResourcePath(`${origin}/elsewhere/`)
    await expect(createOpen(loader)('car.gltf', { exclude: ['Interior.001'] })).rejects.toThrow('Failed to load buffer')
    expect(requests.at(-1)).toBe('/elsewhere/body.bin')
  })

  test('reports manager completion once per operation', async () => {
    const loader = makeLoader()
    let completions = 0
    loader.manager.onLoad = () => { completions++ }
    const session = await open(['Interior.001'], loader)
    expect(completions).toBe(1)
    let mountedAtCompletion = false
    loader.manager.onLoad = () => {
      completions++
      mountedAtCompletion = !!session.scene.getObjectByName('Interior001')
    }
    await session.loadNode('Interior.001')
    expect(completions).toBe(2)
    expect(mountedAtCompletion).toBe(true)
  })
})

describe('selection', () => {
  test.each([
    ['MISSING', ['Nope'], []],
    ['MISSING', ['Orphan'], []],
    ['MISSING', ['Body'], []],
    ['MISSING', ['Interior001'], []],
    ['AMBIGUOUS', ['Twin'], [6, 7]],
    ['UNSUPPORTED', ['Seat', 'Vehicle'], [0, 5]],
  ] as const)('%s exclusion %p reports %p before resources load', async (code, exclude, ids) => {
    const error = await failure(open([...exclude]))
    expect(error.code).toBe(code)
    expect(error.ids).toEqual(ids)
    expect(requests).toHaveLength(1)
  })

  test('loadNode selects exact source names and leaves a failed selection side-effect free', async () => {
    const session = await open(['Interior.001'])
    const before = requests.length
    expect(await failure(session.loadNode('Nope'))).toMatchObject({ code: 'MISSING', selector: 'Nope', ids: [] })
    expect(await failure(session.loadNode('Twin'))).toMatchObject({ code: 'AMBIGUOUS', selector: 'Twin', ids: [6, 7] })
    expect(await failure(session.loadNode('Seat'))).toMatchObject({ code: 'UNSUPPORTED', selector: 'Seat', ids: [5] })
    expect(await session.loadNode('Vehicle')).toBe(nodeNamed(session.scene, 'Vehicle'))
    expect(requests).toHaveLength(before)
    await session.loadNode('Interior.001')
    expect(await session.loadNode('Seat')).toBe(nodeNamed(session.scene, 'Seat'))
  })

  const withNode = (id: number, patch: object) => ({
    ...car, nodes: car.nodes.map((node, index) => index === id ? { ...node, ...patch } : node),
  })
  test.each([
    ['several scenes', { ...car, scenes: [...car.scenes, { nodes: [8] }] }, []],
    ['no scene', { ...car, scenes: undefined }, []],
    ['a skinned node', withNode(1, { skin: 0 }), [1]],
    ['a cycle', withNode(5, { children: [0] }), [0]],
    ['a shared child', withNode(3, { children: [5] }), [5]],
    ['a dangling child', withNode(3, { children: [99] }), [99]],
    ['an embedded buffer', { ...car, buffers: [{ byteLength: 36 }, car.buffers[1]] }, []],
    ['a pivot without its first child', withNode(2, { extras: { pivot: [0, 1, 0] } }), [2, 5]],
  ])('rejects %s', async (_label, source, ids) => {
    document = source
    const error = await failure(open(['Seat']))
    expect(error.code).toBe('UNSUPPORTED')
    expect(error.ids).toEqual(ids)
    expect(requests).toHaveLength(1)
  })
})

describe('requests', () => {
  test.each([0, 1])('missing image rejects primitive mode %i and permits retry', async mode => {
    document = { ...car, meshes: [...car.meshes.slice(0, 2), { primitives: [{ ...primitive(1, 0), mode }] }] }
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      broken.add('interior.png')
      await expect(open([])).rejects.toThrow('interior.png')
      const session = await open(['Interior.001'])
      await expect(session.loadNode('Interior.001')).rejects.toThrow('interior.png')
      expect(session.scene.getObjectByName('Interior001')).toBeUndefined()
      broken.clear()
      const node = await session.loadNode('Interior.001') as Mesh
      expect((node.material as MeshBasicMaterial).map).toBeInstanceOf(Texture)
      expect(files().filter(f => f === 'interior.png')).toHaveLength(3)
    } finally {
      log.mockRestore()
    }
  })

  test('a live material edited by the application is not a failed download', async () => {
    document = { ...car, meshes: [car.meshes[0], { primitives: [primitive(0, 0)] }, car.meshes[2]] }
    const session = await open(['Interior.001'])
    const body = await session.loadNode('Body.main') as Mesh
    const material = body.material as MeshBasicMaterial
    expect(material.map).toBeInstanceOf(Texture)
    material.map = null
    const interior = await session.loadNode('Interior.001') as Mesh
    expect(interior.material).toBe(material)
    expect(material.map).toBeNull()
    expect(files().filter(f => f === 'interior.png')).toHaveLength(1)
  })

  test('concurrent calls share one parse and one mount', async () => {
    const session = await open(['Interior.001'])
    const release = gate('interior.bin')
    const calls = [session.loadNode('Interior.001'), session.loadNode('Interior.001')]
    await until(() => files().includes('interior.bin'))
    calls.push(session.loadNode('Interior.001'))
    release()
    const [first, ...rest] = await Promise.all(calls)
    expect(rest).toEqual([first, first])
    expect(rest.every(node => node === first)).toBe(true)
    expect(await session.loadNode('Interior.001')).toBe(first)
    expect(files().filter(file => file === 'interior.bin')).toHaveLength(1)
    expect(nodeNamed(session.scene, 'Interior.001')).toBe(first)
  })

  test('concurrent siblings keep authored order when the later one finishes first', async () => {
    const session = await open(['Interior.001', 'Engine'])
    const release = gate('interior.bin')
    const slow = session.loadNode('Interior.001')
    await session.loadNode('Engine')
    release()
    await slow
    expect(nodeNamed(session.scene, 'Vehicle').children.map(node => node.userData.name).filter(Boolean))
      .toEqual(['Body.main', 'Interior.001', 'Engine', 'Trim'])
  })

  test.each(['interior.bin', 'interior.png'])('rejects every caller on a failed %s, then retries', async file => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const session = await open(['Interior.001'])
      broken.add(file)
      const calls = await Promise.allSettled([session.loadNode('Interior.001'), session.loadNode('Interior.001')])
      expect(calls.map(call => call.status)).toEqual(['rejected', 'rejected'])
      expect(nodeNamed(session.scene, 'Vehicle').children.some(node => node.userData.name === 'Interior.001')).toBe(false)
      expect(files().filter(name => name === file)).toHaveLength(1)

      broken.clear()
      const node = await session.loadNode('Interior.001') as Mesh
      expect((node.material as MeshBasicMaterial).map).toBeInstanceOf(Texture)
      expect(node.parent).toBe(nodeNamed(session.scene, 'Vehicle'))
      expect(files().filter(name => name === file)).toHaveLength(2)
    } finally {
      log.mockRestore()
    }
  })

  test('reopens after a failed open', async () => {
    const start = createOpen(makeLoader())
    broken.add('body.bin')
    await expect(start(url, { exclude: ['Interior.001'] })).rejects.toThrow('Failed to load buffer')
    broken.clear()
    expect((await start(url, { exclude: ['Interior.001'] })).scene.children).toHaveLength(3)
  })

  test('disposal rejects late and new work without mounting', async () => {
    const session = await open(['Interior.001'])
    const before = session.scene.children.map(shape)
    const release = gate('interior.bin')
    const calls = [session.loadNode('Interior.001'), session.loadNode('Interior.001')].map(failure)
    await until(() => files().includes('interior.bin'))
    session.dispose()
    session.dispose()
    release()
    expect((await Promise.all(calls)).map(error => error.code)).toEqual(['DISPOSED', 'DISPOSED'])
    expect(session.scene.children.map(shape)).toEqual(before)
    const count = requests.length
    expect((await failure(session.loadNode('Vehicle'))).code).toBe('DISPOSED')
    expect((await failure(session.loadNode('Interior.001'))).code).toBe('DISPOSED')
    expect(requests).toHaveLength(count)
  })

  test('disposal is per session', async () => {
    const start = createOpen(makeLoader())
    const first = await start(url, { exclude: ['Interior.001'] })
    const second = await start(url, { exclude: ['Interior.001'] })
    first.dispose()
    expect((await second.loadNode('Interior.001')).parent).toBe(nodeNamed(second.scene, 'Vehicle'))
  })
})

test('banzi2 source defers the blue paddle texture', async () => {
  const session = await createOpen(makeLoader())(origin + banzi.url, { exclude: [banzi.optional] })
  for (const file of banzi.startup) expect(files()).toContain(file)
  for (const file of banzi.delayed) expect(files()).not.toContain(file)

  const start = requests.length
  const optional = await session.loadNode(banzi.optional)
  const initial = await session.loadNode(banzi.initial)
  expect(session.scene.children).toEqual([initial, optional])
  expect(optional.userData.name).toBe('FENDI_PAIZI.001')

  expect(files().slice(start)).toEqual([...banzi.delayed])
  for (const i of [0, 1]) {
    const first = initial.children[i] as Mesh
    const second = optional.children[i] as Mesh
    expect(second.geometry).toBe(first.geometry)
    expect(second.material).not.toBe(first.material)
    const a = first.material as MeshBasicMaterial
    const b = second.material as MeshBasicMaterial
    if (i === 0) expect(b.map).not.toBe(a.map)
    else expect(b.map).toBe(a.map)
  }
})
