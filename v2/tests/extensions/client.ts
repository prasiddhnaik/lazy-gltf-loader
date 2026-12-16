import {
  AmbientLight, Cache, CompressedTexture, DirectionalLight, Mesh, PerspectiveCamera, Scene, Texture, WebGLRenderer,
  type BufferGeometry, type Group, type MeshStandardMaterial, type Object3D,
} from 'three'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createOpen, type StaticSession } from '../../src/experimental'
import manifest from './resources.json'

export type Decoder = 'draco' | 'meshopt' | 'ktx2'
export type Variant = keyof typeof manifest.variants | 'source'
export type Mode = 'eager' | 'lazy'

const size = 256
const renderer = new WebGLRenderer({ alpha: true, antialias: false })
renderer.setSize(size, size)
document.body.append(renderer.domElement)
const gl = renderer.getContext()
const camera = new PerspectiveCamera(50, 1, 0.01, 100)
camera.position.set(1.8, 2, 3.4)
camera.lookAt(0.2, 0.2, 0)
const stage = new Scene()
const sun = new DirectionalLight(0xffffff, 2)
sun.position.set(1, 2, 3)
stage.add(new AmbientLight(0xffffff, 1), sun)

// One set of caller-owned decoders serves every open on this page.
const loader = new GLTFLoader()
const draco = new DRACOLoader().setDecoderPath('/decoders/draco/')
const ktx2 = new KTX2Loader().setTranscoderPath('/decoders/basis/').detectSupport(renderer)
const decoderDisposals: Decoder[] = []
for (const [name, decoder] of [['draco', draco], ['ktx2', ktx2]] as const) {
  const dispose = decoder.dispose.bind(decoder)
  decoder.dispose = () => { decoderDisposals.push(name); return dispose() }
}
const configure = (decoder: Decoder) => void {
  draco: () => loader.setDRACOLoader(draco),
  meshopt: () => loader.setMeshoptDecoder(MeshoptDecoder),
  ktx2: () => loader.setKTX2Loader(ktx2),
}[decoder]()

let root: Group | undefined
let session: StaticSession | undefined
const seen = new Set<BufferGeometry | Texture>()
const disposed: string[] = []

const find = (name: string) => root?.getObjectByName(name)
const materials = (mesh: Mesh) => [mesh.material].flat() as MeshStandardMaterial[]
const meshes = (from?: Object3D) => {
  const found: Mesh[] = []
  from?.traverse(o => { if (o instanceof Mesh) found.push(o) })
  return found
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
/** Failures are results here, so a test can look at the page afterwards. */
async function attempt(work: () => Promise<unknown>) {
  try { await work(); return '' } catch (error) { return message(error) }
}

function open(variant: Variant, mode: Mode, { without = [] as Decoder[], exclude = ['Interior'] } = {}) {
  const url = variant === 'source' ? manifest.source : manifest.variants[variant].url
  loader.setDRACOLoader(null).setMeshoptDecoder(null).setKTX2Loader(null)
  for (const decoder of ['draco', 'meshopt', 'ktx2'] as const) if (!without.includes(decoder)) configure(decoder)
  root?.removeFromParent()
  session = root = undefined
  return attempt(async () => {
    if (mode === 'lazy') {
      session = await createOpen(loader)(url, { exclude })
      root = session.scene
    } else root = (await loader.loadAsync(url)).scene
    stage.add(root)
  })
}

const active = () => {
  if (!session) throw new Error('Open a lazy variant first')
  return session
}

const digest = async (values: ArrayLike<number>) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', Float64Array.from(values)))]
    .map(n => n.toString(16).padStart(2, '0')).join('')

async function describeMesh(mesh: Mesh) {
  const { index, attributes } = mesh.geometry
  const values = await Promise.all(Object.entries(attributes).map(async ([name, attribute]) =>
    [name, attribute.count, await digest(attribute.array)]))
  return {
    values, index: index && [index.count, await digest(index.array)],
    materials: materials(mesh).map(m => ({ name: m.name, type: m.type, map: m.map && {
      compressed: m.map instanceof CompressedTexture, format: m.map.format, type: m.map.type, colorSpace: m.map.colorSpace,
      mips: m.map.mipmaps?.length ?? 0, width: (m.map.image as ImageBitmap).width, height: (m.map.image as ImageBitmap).height,
      minFilter: m.map.minFilter, flipY: m.map.flipY,
    } })),
  }
}

type Tree = { name: string; type: string; world: number[]; mesh?: Awaited<ReturnType<typeof describeMesh>>; children: Tree[] }
async function tree(o: Object3D): Promise<Tree> {
  return {
    name: o.name, type: o.type, world: [...o.matrixWorld.elements],
    mesh: o instanceof Mesh ? await describeMesh(o) : undefined,
    children: await Promise.all(o.children.map(tree)),
  }
}

/** Identities, so a test can tell a remount from a fresh decode. */
function identities(from?: Object3D) {
  const geometries = new Set<string>(), textures = new Set<string>()
  for (const mesh of meshes(from)) {
    const maps = materials(mesh).flatMap(m => m.map ?? [])
    for (const resource of [mesh.geometry, ...maps]) {
      if (!seen.has(resource)) {
        seen.add(resource)
        const { uuid } = resource
        const note = () => { disposed.push(uuid) }
        if (resource instanceof Texture) resource.addEventListener('dispose', note)
        else resource.addEventListener('dispose', note)
      }
    }
    geometries.add(mesh.geometry.uuid)
    for (const map of maps) textures.add(map.uuid)
  }
  return { root: from?.uuid, geometries: [...geometries], textures: [...textures] }
}

/** Draw now and describe everything. `optional` shows or hides an eager Interior. */
async function look(optional = true, sortByMaterial = false) {
  // The opaque Body and Interior intersect. r187 sorts by material ID,
  // which depends on decode completion order. Use scene order on both
  // sides of the pixel comparison. The order study also runs the default.
  renderer.sortObjects = sortByMaterial
  const draws: string[] = []
  for (const mesh of meshes(root)) mesh.onBeforeRender = () => { draws.push(mesh.name) }
  const interior = find('Interior')
  if (interior) interior.visible = optional
  stage.updateMatrixWorld(true)
  renderer.render(stage, camera)
  const pixels = new Uint8Array(size * size * 4)
  gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  const colors = new Set(new Uint32Array(pixels.buffer))
  let covered = 0, binary = ''
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) covered++
  for (const byte of pixels) binary += String.fromCharCode(byte)
  return {
    draws, pixels: btoa(binary), png: renderer.domElement.toDataURL(), covered, colors: colors.size, glError: gl.getError(),
    tree: root && await tree(root),
    body: identities(find('Body')), interior: interior && identities(interior),
    disposed: [...disposed], decoderDisposals: [...decoderDisposals],
    allocated: { ...renderer.info.memory },
  }
}

// Reuse the same decoder and cached KTX2 task across two simultaneously
// live scenes. Releasing one session must leave the other drawable.
async function sharing() {
  Cache.enabled = true
  const hooks: number[] = []
  const hook = () => ({
    name: 'ObserveDeferredNodes',
    createNodeAttachment(id: number) { hooks.push(id); return null },
  })
  loader.register(hook).setKTX2Loader(ktx2)
  const open = createOpen(loader)
  const start = () => open(manifest.variants.ktx2.url, { exclude: ['Interior'] })
  const a = await start(), b = await start()
  const events = () => hooks.filter(id => id === 2).length
  const counts = [events()]
  const map = (o: Object3D) => materials(meshes(o)[0])[0].map!
  const left = map(await a.loadNode('Interior'))
  const right = map(await b.loadNode('Interior'))
  counts.push(events())
  const disposal = [0, 0]
  left.addEventListener('dispose', () => disposal[0]++)
  right.addEventListener('dispose', () => disposal[1]++)
  root = b.scene
  stage.add(root)
  const before = await look()
  a.release('Interior')
  a.dispose()
  const after = await look()
  const released = [...disposal]
  b.detach('Interior')
  await b.loadNode('Interior')
  counts.push(events())
  b.release('Interior')
  const reloaded = map(await b.loadNode('Interior'))
  counts.push(events())
  const again = await look()
  b.scene.removeFromParent()
  b.dispose()
  loader.unregister(hook)
  Cache.enabled = false
  Cache.clear()
  return { sharedImage: left.image === right.image, independent: left !== right && reloaded !== right,
    covered: before.covered, unchanged: before.pixels === after.pixels && before.pixels === again.pixels,
    released, disposal, counts, decoderDisposals }
}

async function samplers() {
  Cache.enabled = true
  loader.setKTX2Loader(ktx2)
  const open = createOpen(loader)
  const paths = [33071,33648,10497,33071]
  const base = manifest.variants.ktx2.url
  const sessions = await Promise.all(paths.map((s,i) => open(base + '?wrap=' + s + '&id=' + i, {exclude:['Interior']})))
  try {
    const interiors = await Promise.all(sessions.map(s => s.loadNode('Interior')))
    return interiors.map(n => materials(meshes(n)[0])[0].map!.wrapS)
  } finally {
    sessions.forEach(s => s.dispose())
    Cache.enabled = false
    Cache.clear()
  }
}

const extensions = {
  samplers,
  sharing,
  open, configure, look,
  load: () => attempt(() => active().loadNode('Interior')),
  detach: () => active().detach('Interior'),
  release: () => active().release('Interior'),
  /** The application removes the scene. Drawing disposed resources uploads them again. */
  dispose: () => { active().scene.removeFromParent(); active().dispose() },
  get session() { return active() },
}
declare global { interface Window { extensions: typeof extensions } }
window.extensions = extensions
