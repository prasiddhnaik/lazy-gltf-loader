import {
  AmbientLight, Cache, DirectionalLight, FileLoader, Mesh, PerspectiveCamera, Scene, Texture, Vector3, WebGLRenderer,
  type BufferGeometry, type Group, type Material, type MeshStandardMaterial, type Object3D,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen, type StaticSession } from '../../src/experimental'
import { sampleReleasedRoot } from './sample-released-root'
import { banzi, vehicle } from '../manifest'

export type Mode = 'eager' | 'lazy' | 'glb'
// Banzi swaps two boards. The vehicle interior is added beside its body.
const assets = {
  banzi: { ...banzi, glb: '', swap: true, eye: new Vector3(0, -0.036, 0.3), target: new Vector3(0, -0.036, 0) },
  vehicle: { ...vehicle, swap: false, eye: new Vector3(1.8, 2, 3.4), target: new Vector3(0.2, 0.2, 0) },
} as const
export type Asset = keyof typeof assets

const size = 256
const renderer = new WebGLRenderer({ alpha: true, antialias: false })
renderer.setSize(size, size)
document.body.append(renderer.domElement)
const gl = renderer.getContext()
const camera = new PerspectiveCamera(50, 1, 0.01, 100)
const stage = new Scene()
const sun = new DirectionalLight(0xffffff, 2)
sun.position.set(1, 2, 3)
stage.add(new AmbientLight(0xffffff, 1), sun)

let asset: (typeof assets)[Asset] = assets.banzi
let root: Group | undefined
let session: StaticSession | undefined
let selected = ''

const sourceName = (o: Object3D): string => o.userData.name ?? ''
const find = (name: string) => {
  const found: Object3D[] = []
  root?.traverse(o => { if (sourceName(o) === name) found.push(o) })
  return found
}
const materials = (mesh: Mesh): Material[] => [mesh.material].flat()
const maps = (material: Material) => Object.values(material).filter((v): v is Texture => v instanceof Texture)

function select(name: string) {
  selected = name
  for (const o of find(asset.initial)) o.visible = !asset.swap || name === asset.initial
  for (const o of find(asset.optional)) o.visible = name === asset.optional
}

/** Every mesh of the selection has vertices, and each assigned map is decoded. */
function ready() {
  const nodes = find(selected)
  let meshes = 0, complete = nodes.length > 0
  for (const node of nodes) node.traverse(o => {
    if (!(o instanceof Mesh)) return
    meshes++
    complete &&= o.geometry.attributes.position?.count > 0
      && materials(o).every(m => maps(m).every(t => (t.image as ImageBitmap | null)?.width))
  })
  return complete && meshes > 0
}

// One continuous loop. A waiter gets the first frame that shows a ready selection.
// Reading one pixel waits for the GPU, so `end` includes upload and rasterization.
interface Frame { end: number; uploadAndDrawMs: number }
let waiter: ((frame: Frame) => void) | undefined
let last = performance.now(), gap = 0
function tick(now: number) {
  requestAnimationFrame(tick)
  gap = Math.max(gap, now - last)
  last = now
  const begin = performance.now()
  renderer.render(stage, camera)
  if (!waiter || !ready()) return
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
  const end = performance.now()
  waiter({ end, uploadAndDrawMs: end - begin })
  waiter = undefined
}
requestAnimationFrame(tick)
const frame = () => new Promise<Frame>(resolve => { waiter = resolve })
const settle = async () => { for (let i = 0; i < 3; i++) await frame() }

async function open(name: Asset, mode: Mode) {
  asset = assets[name]
  camera.position.copy(asset.eye)
  camera.lookAt(asset.target)
  const loader = new GLTFLoader()
  const start = performance.now()
  let glb: { transferMs: number; decodeMs: number } | undefined
  if (mode === 'lazy') {
    session = await createOpen(loader)(asset.url, { exclude: [asset.optional] })
    root = session.scene
  } else if (mode === 'glb') {
    const data = await new FileLoader().setResponseType('arraybuffer').loadAsync(asset.glb) as ArrayBuffer
    const transferred = performance.now()
    root = (await loader.parseAsync(data, '')).scene
    glb = { transferMs: transferred - start, decodeMs: performance.now() - transferred }
  } else {
    root = (await loader.loadAsync(asset.url)).scene
  }
  stage.add(root)
  select(asset.initial)
  const { end, uploadAndDrawMs } = await frame()
  return { firstFrameMs: end - start, uploadAndDrawMs, glb }
}

async function activate() {
  await settle()
  const start = performance.now()
  gap = 0
  await session?.loadNode(asset.optional)
  select(asset.optional)
  const { end, uploadAndDrawMs } = await frame()
  // Work in the shown frame delays the next one, so watch a few more.
  await settle()
  return { activationMs: end - start, uploadAndDrawMs, maxRafGapMs: gap }
}

async function switches(count: number) {
  for (let i = 0; i < count; i++) {
    select(asset.initial)
    await frame()
    await session?.loadNode(asset.optional)
    select(asset.optional)
    await frame()
  }
}

/** Render now and read the whole canvas. Transparent pixels are background. */
function snapshot() {
  renderer.render(stage, camera)
  const pixels = new Uint8Array(size * size * 4)
  gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  const colors = new Set(new Uint32Array(pixels.buffer))
  let covered = 0, binary = ''
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) covered++
  for (const byte of pixels) binary += String.fromCharCode(byte)
  return { covered, colors: colors.size, pixels: btoa(binary), png: renderer.domElement.toDataURL() }
}

interface Tree { name: string; type: string; world: number[]; mesh?: object; children: Tree[] }
/** Compare authored order and source names, including nested world transforms. */
function tree(o: Object3D): Tree {
  return {
    name: sourceName(o),
    type: o.type,
    world: o.matrixWorld.elements.map(n => +n.toFixed(6) + 0),
    mesh: o instanceof Mesh ? {
      vertices: o.geometry.attributes.position.count,
      indices: o.geometry.index?.count,
      materials: materials(o).map(m => ({ name: m.name, type: m.type, maps: maps(m).map(t => t.name).sort() })),
    } : undefined,
    children: o.children.map(tree),
  }
}

/** Decoded resources come from the scene graph. Allocated counts come from the renderer. */
function resources() {
  const geometries = new Set<BufferGeometry>(), textures = new Set<Texture>()
  root?.traverse(o => {
    if (!(o instanceof Mesh)) return
    geometries.add(o.geometry)
    for (const m of materials(o)) for (const t of maps(m)) textures.add(t)
  })
  const geometryBytes = [...geometries].flatMap(g => [...Object.values(g.attributes), ...g.index ? [g.index] : []])
    .reduce((sum, a) => sum + a.array.byteLength, 0)
  const textureBytes = [...textures].map(t => t.image as ImageBitmap).reduce((sum, i) => sum + i.width * i.height * 4, 0)
  return {
    decoded: { geometries: geometries.size, textures: textures.size, geometryBytes, textureBytes },
    allocated: { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures },
    geometryIds: [...geometries].map(g => g.uuid).sort(),
    textureIds: [...textures].map(t => t.uuid).sort(),
  }
}

function graph() {
  stage.updateMatrixWorld(true)
  const mounts = find(asset.optional)
  return {
    tree: root && tree(root),
    mounts: mounts.map(o => ({ id: o.uuid, parent: o.parent === root ? '(scene)' : o.parent && sourceName(o.parent) })),
    optionalMaps: mounts.flatMap(o => {
      const found: string[] = []
      o.traverse(m => { if (m instanceof Mesh) found.push(...materials(m).filter(x => (x as MeshStandardMaterial).map).map(x => x.name)) })
      return found
    }),
  }
}

const gpu = () => {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown'
}

export const viewer = {
  open, activate, switches, snapshot, resources, graph, gpu, select, frame, sampleReleasedRoot, cache: Cache,
  get session() {
    if (!session) throw new Error('Open a lazy asset first')
    return session
  },
}
declare global { interface Window { viewer: typeof viewer } }
window.viewer = viewer
