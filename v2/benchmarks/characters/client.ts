import { sharedRig } from './shared'
import {
  AnimationMixer, Box3, Color, DirectionalLight, HemisphereLight, MeshNormalMaterial, PerspectiveCamera,
  PropertyBinding, Scene, Vector3, WebGLRenderer,
  type AnimationClip, type Material, type Mesh, type MeshStandardMaterial, type Object3D, type SkinnedMesh, type Texture,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createOpen, type AnimationSession } from '../../src'

type Kind = 'lazy' | 'stock' | 'original'
interface Actor {
  scene: Object3D
  clips: Map<number, AnimationClip>
  node(id: number): Object3D | undefined
  mixer: AnimationMixer
}
/** Clip index, normalized time and weight. */
export type Pose = [clip: number, fraction: number, weight: number][]

const size = 384
const renderer = new WebGLRenderer({ alpha: true, antialias: false, preserveDrawingBuffer: true })
renderer.setSize(size, size, false)
// Material IDs follow async creation order. Scene order is the same for all.
renderer.sortObjects = false
document.body.append(renderer.domElement)
const gl = renderer.getContext()
const camera = new PerspectiveCamera(40, 1, .01, 5000)
const surface = new MeshNormalMaterial({ flatShading: true })
// Application-owned decoders, configured once on the caller's loader.
const ktx2 = new KTX2Loader().setTranscoderPath('/decoders/basis/').detectSupport(renderer)
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2)
const actors = new Map<Kind, Actor>()
let session: AnimationSession

async function openLazy(url: string, exclude: string[]) {
  session = await createOpen(loader)(url, { exclude })
  actors.set('lazy', { scene: session.scene, clips: new Map(), node: id => session.getNodeById(id), mixer: new AnimationMixer(session.scene) })
}
async function openStock(kind: 'stock' | 'original', url: string) {
  // The original needs no decoder, so it cannot borrow one by mistake.
  const { scene, animations, parser } = await (kind === 'stock' ? loader : new GLTFLoader()).loadAsync(url)
  const nodes = new Map<number, Object3D>()
  scene.traverse(object => {
    const id = parser.associations.get(object)?.nodes
    if (id !== undefined) nodes.set(id, object)
  })
  actors.set(kind, { scene, clips: new Map(animations.entries()), node: id => nodes.get(id), mixer: new AnimationMixer(scene) })
}
async function attempt(work: () => Promise<unknown>) {
  try { await work(); return '' } catch (error) { return error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
}
const loadNode = (name: string) => attempt(() => session.loadNode(name))
const loadClip = (index: number) => attempt(async () => { actors.get('lazy')!.clips.set(index, await session.loadClip(index)) })

const meshes = (root: Object3D) => {
  const found: SkinnedMesh[] = []
  root.traverse(o => { if ((o as Mesh).isMesh) found.push(o as SkinnedMesh) })
  return found
}

function apply({ mixer, clips, scene }: Actor, pose: Pose) {
  mixer.stopAllAction()
  for (const [index, fraction, weight] of pose) {
    const clip = clips.get(index)!, action = mixer.clipAction(clip)
    action.play().setEffectiveWeight(weight)
    action.time = clip.duration * fraction
  }
  mixer.update(0)
  scene.updateMatrixWorld(true)
}

/** Every node matrix and every skinned vertex, in world space. */
function measure(actor: Actor, nodeCount: number) {
  const nodes = Array.from({ length: nodeCount }, (_, id) => actor.node(id)?.matrixWorld.elements.slice())
  const v = new Vector3()
  const parts = meshes(actor.scene).map(mesh => {
    if (!mesh.isSkinnedMesh) throw Error('Expected only skinned meshes')
    const { count } = mesh.geometry.attributes.position, points = new Float64Array(count * 3)
    for (let i = 0; i < count; i++) mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).toArray(points, i * 3)
    return points
  })
  return { nodes, parts }
}
type Measured = ReturnType<typeof measure>

function delta(a: Measured, b: Measured) {
  if (a.nodes.length !== b.nodes.length || a.parts.length !== b.parts.length) throw Error('Different structure')
  let nodes = 0, vertices = 0, count = 0
  a.nodes.forEach((matrix, id) => {
    const other = b.nodes[id]
    if (!matrix || !other) throw Error('Missing node ' + id)
    for (let i = 0; i < 16; i++) nodes = Math.max(nodes, Math.abs(matrix[i] - other[i]))
  })
  a.parts.forEach((points, p) => {
    const other = b.parts[p]
    if (points.length !== other.length) throw Error('Different vertex count')
    for (let i = 0; i < points.length; i++) {
      const d = Math.abs(points[i] - other[i])
      // Math.max would hide a NaN from a broken skin.
      if (!(d <= vertices)) vertices = d
    }
    count += points.length / 3
  })
  if (!Number.isFinite(nodes + vertices)) throw Error('Pose is not finite')
  return { nodes, vertices, count }
}

function frame(bounds: Box3) {
  const center = bounds.getCenter(new Vector3()), radius = bounds.getSize(new Vector3()).length() / 2
  camera.position.copy(center).add(new Vector3(1, .5, 1.2).normalize().multiplyScalar(radius * 3))
  camera.lookAt(center)
}
function draw({ scene }: Actor, mode: 'material' | 'surface') {
  const stage = new Scene(), sun = new DirectionalLight(new Color(1, 1, 1), 2)
  sun.position.set(1, 2, 3)
  stage.add(sun, new HemisphereLight(0xffffff, 0x8899aa, 1.5), scene)
  if (mode === 'surface') stage.overrideMaterial = surface
  renderer.render(stage, camera)
  const rgba = new Uint8Array(size * size * 4)
  gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
  if (gl.getError()) throw Error('WebGL error')
  scene.removeFromParent()
  return rgba
}
function pixels(a: Uint8Array, b: Uint8Array) {
  let different = 0, total = 0, max = 0, covered = 0
  for (let i = 0; i < a.length; i += 4) {
    let changed = false
    for (let c = i; c < i + 4; c++) {
      const d = Math.abs(a[c] - b[c])
      total += d
      max = Math.max(max, d)
      changed ||= d > 0
    }
    different += +changed
    covered += +(a[i + 3] > 0)
  }
  return { different, max, covered, mean: covered ? total / covered / 4 : 0 }
}

/** Apply one pose to each actor. The lazy actor is compared with both. */
function compare(pose: Pose, nodeCount: number) {
  const [lazy, stock, original] = (['lazy', 'stock', 'original'] as const).map(kind => {
    const actor = actors.get(kind)!
    actor.mixer.stopAllAction()
    actor.scene.updateMatrixWorld(true)
    const rest = measure(actor, nodeCount)
    apply(actor, pose)
    return { actor, rest, posed: measure(actor, nodeCount) }
  })
  const bounds = new Box3()
  for (const points of original.posed.parts) for (let i = 0; i < points.length; i += 3) bounds.expandByPoint(new Vector3().fromArray(points, i))
  frame(bounds)
  const [a, b, c] = [lazy, stock, original].map(({ actor }) => ({ material: draw(actor, 'material'), surface: draw(actor, 'surface') }))
  return {
    stock: delta(lazy.posed, stock.posed), original: delta(lazy.posed, original.posed),
    /** Proof that the clip moved the mesh, relative to its size. */
    movement: delta(original.posed, original.rest).vertices / bounds.getSize(new Vector3()).length(),
    pixels: {
      stock: pixels(a.material, b.material), original: pixels(a.material, c.material),
      stockSurface: pixels(a.surface, b.surface), originalSurface: pixels(a.surface, c.surface),
    },
  }
}

/** Negative control: the comparison must notice one slightly turned joint. */
function perturb(pose: Pose, nodeCount: number, joint: number) {
  const lazy = actors.get('lazy')!, original = actors.get('original')!
  apply(lazy, pose)
  apply(original, pose)
  lazy.node(joint)!.rotateX(1e-4)
  lazy.scene.updateMatrixWorld(true)
  return delta(measure(lazy, nodeCount), measure(original, nodeCount))
}

/** Channel targets by source node, and keyframes, for a loaded clip. */
function describe(kind: Kind, index: number, nodeCount: number) {
  const { clips, scene, node } = actors.get(kind)!, clip = clips.get(index)!
  const ids = new Map(Array.from({ length: nodeCount }, (_, id) => [node(id), id]))
  return {
    name: clip.name, duration: clip.duration,
    tracks: clip.tracks.map(track => {
      const dot = track.name.lastIndexOf('.')
      const target = PropertyBinding.findNode(scene, track.name.slice(0, dot)) as Object3D | undefined
      return { node: target && ids.get(target), path: track.name.slice(dot + 1), interpolation: track.getInterpolation(),
        type: track.constructor.name, times: track.times, values: track.values }
    }),
  }
}
function compareTracks(index: number, nodeCount: number) {
  const [lazy, stock, original] = (['lazy', 'stock', 'original'] as const).map(kind => describe(kind, index, nodeCount))
  const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.prototype.every.call(a, (n, i) => n === b[i])
  let keyframes = 0
  for (const other of [stock, original]) {
    if (lazy.name !== other.name || lazy.duration !== other.duration || lazy.tracks.length !== other.tracks.length) throw Error('Different clip')
    lazy.tracks.forEach((track, i) => {
      const { times, values, ...rest } = track, expected = other.tracks[i]
      if (track.node === undefined) throw Error('Unbound track ' + i)
      const { times: t, values: v, ...meta } = expected
      if (JSON.stringify(rest) !== JSON.stringify(meta) || !same(times, t) || !same(values, v)) throw Error('Different track ' + i)
      if (other === original) keyframes += times.length
    })
  }
  return { channels: lazy.tracks.length, keyframes, name: lazy.name }
}

/** Names are compared separately, because two are added to BrainStem. */
function structure(kind: Kind, nodeCount: number) {
  const { scene, node } = actors.get(kind)!
  const ids = new Map(Array.from({ length: nodeCount }, (_, id) => [node(id), id]))
  const order: unknown[] = []
  scene.traverse(o => order.push([o === scene ? 'Scene' : o.type, ids.get(o), o.children.length]))
  return JSON.stringify({ order, meshes: meshes(scene).map(mesh => {
    const { color, emissive, metalness, roughness, side, transparent, map, type } = mesh.material as MeshStandardMaterial
    return {
      joints: mesh.skeleton.bones.map(bone => ids.get(bone)), bind: mesh.bindMatrix.elements, mode: mesh.bindMode,
      inverses: mesh.skeleton.boneInverses.map(m => m.elements),
      attributes: Object.entries(mesh.geometry.attributes).map(([name, a]) => [name, a.count, a.itemSize, a.normalized]).sort(),
      index: mesh.geometry.index?.count, material: { type, color, emissive, metalness, roughness, side, transparent,
        map: map && [map.wrapS, map.wrapT, map.magFilter, map.minFilter, map.colorSpace, map.flipY] },
    }
  }) })
}

/** Identity of the mounted branch, to prove that a reload binds new objects. */
function bindings(root: number, joints: number[]) {
  const node = session.getNodeById(root)
  const mounted = node ? meshes(node) : []
  const [first] = mounted
  const map = first && (first.material as MeshStandardMaterial).map as Texture | null
  return {
    root: node?.uuid, skeletons: new Set(mounted.map(m => m.skeleton.uuid)).size, skeleton: first?.skeleton.uuid,
    geometries: mounted.map(m => m.geometry.uuid), materials: mounted.map(m => (m.material as Material).uuid),
    bones: joints.map(id => session.getNodeById(id)?.uuid),
    /** Each bone is the live source node, not a duplicate from the reload. */
    live: mounted.every(m => m.skeleton.bones.every((bone, i) => bone === session.getNodeById(joints[i]))),
    copies: node ? session.scene.getObjectsByProperty('uuid', node.uuid).length : 0,
    texture: map && { compressed: 'isCompressedTexture' in map, format: map.format, width: (map.image as { width: number }).width, mipmaps: map.mipmaps?.length },
  }
}
/** How many tracks of a clip find a target in the current lazy scene. */
const bound = (clip: AnimationClip) => clip.tracks.filter(({ name }) => {
  return !!PropertyBinding.findNode(session.scene, name.slice(0, name.lastIndexOf('.')))
}).length

let saved: AnimationClip[] = []
const characters = {
  sharedRig,
  openLazy, openStock, loadNode, loadClip, compare, perturb, compareTracks, structure, bindings,
  release(name: string) { session.release(name) },
  detach(name: string) { session.detach(name) },
  releaseClip(index: number) { session.releaseClip(index); actors.get('lazy')!.clips.delete(index) },
  /** Keep retired clips to show that they no longer bind. */
  saveClips() { saved = [...actors.get('lazy')!.clips.values()] },
  boundTracks: () => ({ saved: saved.map(bound), current: [...actors.get('lazy')!.clips.values()].map(bound),
    reused: [...actors.get('lazy')!.clips.values()].filter(clip => saved.includes(clip)).length }),
  stopLazy() { const { mixer, scene } = actors.get('lazy')!; mixer.stopAllAction(); mixer.uncacheRoot(scene) },
  /** Frames on the lazy scene only, to give early requests a chance to start. */
  async idle(milliseconds: number) {
    const end = performance.now() + milliseconds
    while (performance.now() < end) { draw(actors.get('lazy')!, 'material'); await new Promise(requestAnimationFrame) }
  },
  renderLazy() { draw(actors.get('lazy')!, 'material'); return { ...renderer.info.memory } },
  stats: () => session.getClipStats(),
  dispose() { characters.stopLazy(); session.dispose(); return { ...renderer.info.memory } },
  gpu: () => { const ext = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) },
}
Object.assign(window, { characters })
declare global { interface Window { characters: typeof characters } }
