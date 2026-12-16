import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { Loader, LoadingManager, Mesh, MeshStandardMaterial, Texture } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen, SelectionError, type Resource } from '../../src/experimental'

globalThis.ProgressEvent ??= Event as unknown as typeof ProgressEvent
const folder = join(import.meta.dir, '../fixtures/vehicle')
const gate = Promise.withResolvers<void>()
const started = Promise.withResolvers<void>()
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === '/slow/interior.bin') {
      started.resolve()
      await gate.promise
    }
    return new Response(Bun.file(join(folder, path.split('/').pop()!)))
  },
})
afterAll(() => server.stop(true))

class AppImages extends Loader<Texture> {
  readonly texture = new Texture()
  override load(_url: string, done: (texture: Texture) => void) {
    done(this.texture)
  }
}

function fixture() {
  const images = new AppImages()
  const loader = new GLTFLoader(new LoadingManager().addHandler(/\.png$/, images))
  const start = (folder = '') => createOpen(loader)(server.url.href + folder + 'vehicle.gltf', { exclude: ['Interior'] })
  return { images, loader, start }
}

function disposals(...resources: Resource[]) {
  const counts = resources.map(() => 0)
  resources.forEach((resource, index) => resource.addEventListener('dispose', () => counts[index]++))
  return counts
}

test('detach retains the branch, release forgets its descendants and preserves caller assets', async () => {
  const { images, loader, start } = fixture()
  const decoder = { disposeCalls: 0, dispose() { this.disposeCalls++ } }
  loader.setDRACOLoader(decoder as unknown as NonNullable<typeof loader.dracoLoader>)
  const session = await start()
  const node = await session.loadNode('Interior') as Mesh
  const seat = await session.loadNode('Seat')
  const original = node.material as MeshStandardMaterial
  expect(original.map).toBe(images.texture)
  const replacement = new MeshStandardMaterial({ map: new Texture() })
  const app = disposals(images.texture, replacement, replacement.map!)
  const owned = disposals(node.geometry, original)
  node.material = replacement
  session.detach('Interior')
  session.detach('Interior')
  expect(node.parent).toBeNull()
  expect(owned).toEqual([0, 0])
  await expect(session.loadNode('Seat')).rejects.toMatchObject({ code: 'UNSUPPORTED' })
  expect(await session.loadNode('Interior')).toBe(node)
  expect(await session.loadNode('Seat')).toBe(seat)
  expect(node.material).toBe(replacement)
  session.release('Interior')
  session.release('Interior')
  expect(owned).toEqual([1, 1])
  const again = await session.loadNode('Interior') as Mesh
  expect(again.geometry).not.toBe(node.geometry)
  expect(again.material).not.toBe(original)
  expect(await session.loadNode('Seat')).not.toBe(seat)
  expect(again.parent!.children.map(n => n.userData.name)).toEqual(['Body', 'Interior'])
  session.dispose()
  session.dispose()
  expect(owned).toEqual([1, 1])
  expect(app).toEqual([0, 0, 0])
  expect(decoder.disposeCalls).toBe(0)
  expect(() => session.release('Interior')).toThrow(SelectionError)
})

test('caller plugin material and texture survive release and final disposal', async () => {
  const { loader, start } = fixture()
  const material = new MeshStandardMaterial({ map: new Texture() })
  const count = disposals(material, material.map!)
  loader.register(() => ({ name: 'app-material', loadMaterial: id => id === 1 ? Promise.resolve(material) : null }))
  const session = await start()
  const interior = await session.loadNode('Interior') as Mesh
  expect((interior.material as MeshStandardMaterial).map).toBe(material.map)
  session.release('Interior')
  session.dispose()
  expect(count).toEqual([0, 0])
})

test('release during I/O cannot mount a late result or invalidate its replacement', async () => {
  const { start } = fixture()
  const session = await start('slow/')
  const rejected = session.loadNode('Interior').then(() => undefined, error => error)
  await started.promise
  session.release('Interior')
  const reload = session.loadNode('Interior')
  gate.resolve()
  expect(await rejected).toMatchObject({ code: 'RELEASED', selector: 'Interior', ids: [2] })
  const node = await reload as Mesh
  expect(node.parent!.children).toHaveLength(2)
  expect(await session.loadNode('Interior')).toBe(node)
  const count = disposals(node.geometry)
  session.release('Interior')
  expect(count).toEqual([1])
  session.dispose()
})

test('lifecycle actions reject invalid roots and a pre-canceled wait cannot mount', async () => {
  const { start } = fixture()
  const session = await start()
  expect(() => session.detach('Body')).toThrow('UNSUPPORTED')
  expect(() => session.release('Seat')).toThrow('UNSUPPORTED')
  expect(() => session.release('Missing')).toThrow('MISSING')
  await expect(session.loadNode('Interior', { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
  expect(session.scene.getObjectByName('Interior')).toBeUndefined()
  session.dispose()
})

test('an abandoned load leaves the manager ready without reporting a failed transfer', async () => {
  const { start, loader } = fixture()
  const session = await start()
  const errors: string[] = []
  const done = Promise.withResolvers<void>()
  const controller = new AbortController()
  loader.manager.onStart = () => controller.abort()
  loader.manager.onError = url => errors.push(url)
  loader.manager.onLoad = done.resolve
  await expect(session.loadNode('Interior', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  await done.promise
  expect(errors).toEqual([])
  expect(session.scene.getObjectByName('Interior')).toBeUndefined()
  loader.manager.onStart = undefined
  expect((await session.loadNode('Interior')).parent!.name).toBe('Vehicle')
  session.dispose()
})
