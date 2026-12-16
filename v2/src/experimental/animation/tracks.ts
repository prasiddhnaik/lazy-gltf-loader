import { AnimationClip, BufferAttribute, type KeyframeTrack, type Mesh, type Object3D } from 'three'
import type { ClipContext } from '../clip-api'
import { meshopt, missingMeshopt, type Compression, type View } from '../meshopt'
import { SelectionError } from '../contract'

interface Extensible { extensions?: Record<string, unknown> }
interface Accessor extends Extensible {
  bufferView?: number
  byteOffset?: number
  componentType: keyof typeof components
  count: number
  type: keyof typeof sizes
  normalized?: boolean
  sparse?: {
    count: number
    indices: { bufferView: number; byteOffset?: number; componentType: keyof typeof components }
    values: { bufferView: number; byteOffset?: number }
  }
}
interface Sampler extends Extensible { input: number; output: number; interpolation?: string }
interface Target extends Extensible { node?: number; path: string }
export interface Source {
  extensionsRequired?: string[]
  accessors?: Accessor[]
  bufferViews?: View[]
  buffers?: (Extensible & { uri?: string })[]
  meshes?: { primitives: unknown[] }[]
  nodes?: { mesh?: number; children?: number[] }[]
  animations?: (Extensible & {
    name?: string
    channels: (Extensible & { sampler: number; target: Target })[]
    samplers: Sampler[]
    extras?: unknown
  })[]
}

interface Channel { id: number; node: Object3D; target: Target; sampler: Sampler }
export interface Plan { channels: Channel[]; nodes: Set<number>; buffers: Set<number>; compressed: Map<number, Compression> }

/** The r187 parser method that builds tracks. It only reads its arguments and the prototype. */
interface TrackFactory {
  _createAnimationTracks(
    node: object, input: BufferAttribute, output: BufferAttribute, sampler: Sampler, target: Target,
  ): KeyframeTrack[]
}

const components = {
  5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array,
}
const sizes = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }
const paths = ['translation', 'rotation', 'scale', 'weights']

/** Resolve a clip against the live tree without any I/O. */
export function planClip(context: ClipContext, index: number, name: string): Plan {
  const { accessors, bufferViews, buffers, animations, extensionsRequired }: Source = context.json
  const animation = animations![index]
  const plan: Plan = { channels: [], nodes: new Set(), buffers: new Set(), compressed: new Map() }
  const unresolved = new Set<number>()
  const supported = <T extends Extensible>(item: T) => {
    const extension = Object.keys(item.extensions ?? {})[0]
    if (extension) throw new SelectionError('UNSUPPORTED', `${name} ${extension}`, [index])
    return item
  }
  const need = (view: number | undefined) => {
    if (view === undefined) return
    const def = bufferViews![view]
    const ext = meshopt(def)
    let { buffer } = def
    if (ext && Object.keys(def.extensions!).length === 1) {
      const { data } = ext
      if (context.loader.meshoptDecoder?.supported) {
        if (data.count * data.byteStride !== def.byteLength || data.byteStride < 1 || data.byteStride > 256)
          throw new SelectionError('UNSUPPORTED', 'invalid Meshopt view', [view])
        plan.compressed.set(view, data)
        buffer = data.buffer
      } else if (extensionsRequired?.includes(ext.name) || !buffers![buffer].uri) throw missingMeshopt()
    } else supported(def)
    const source = buffers![buffer]
    // An optional compressed view may point at a real fallback file.
    // Its marker describes the raw bytes and needs no decoding.
    const marker = ext && (source.extensions?.[ext.name] as { fallback?: boolean } | undefined)
    if (marker?.fallback !== true || plan.compressed.has(view) || Object.keys(source.extensions!).length !== 1)
      supported(source)
    plan.buffers.add(buffer)
  }

  supported(animation)
  for (const channel of animation.channels) {
    const target = supported(supported(channel).target)
    // Core glTF ignores a channel without a node, and so does r187.
    if (target.node === undefined) continue
    if (!paths.includes(target.path)) throw new SelectionError('UNSUPPORTED', `${name} ${target.path}`, [index])
    const sampler = supported(animation.samplers[channel.sampler])
    for (const id of [sampler.input, sampler.output]) {
      const { bufferView, sparse } = supported(accessors![id])
      need(bufferView)
      need(sparse?.indices.bufferView)
      need(sparse?.values.bufferView)
    }
    const node = context.getNodeById(target.node)
    if (!node) unresolved.add(target.node)
    else plan.channels.push({ id: target.node, node, target, sampler })
    plan.nodes.add(target.node)
  }
  if (unresolved.size) throw new SelectionError('UNRESOLVED_TARGET', name, [...unresolved])
  return plan
}

/** Build one clip synchronously. Its keyframes are copies, so no track aliases a binary buffer. */
export function buildClip(
  context: ClipContext, index: number, name: string, { channels }: Plan, buffers: ReadonlyMap<number, ArrayBuffer>,
  decoded?: ReadonlyMap<number, Uint8Array>,
) {
  const json: Source = context.json
  const factory = context.parserPrototype as unknown as TrackFactory
  // Channels share an accessor's array within a clip, as they do in r187.
  const read = new Map<number, BufferAttribute>()
  const accessor = (id: number) => {
    const values = read.get(id) ?? readAccessor(json, id, buffers, decoded)
    read.set(id, values)
    return values
  }
  const tracks = channels.flatMap(({ id, node, target, sampler }) => factory._createAnimationTracks(
    // Stand-ins without names make r187 bind by UUID. Live names stay as authored.
    { uuid: node.uuid, isGroup: true, children: target.path === 'weights' ? morphs(json, id, node) : [] },
    accessor(sampler.input), accessor(sampler.output), sampler, target,
  ))
  const clip = new AnimationClip(name, undefined, tracks)
  const { extras } = json.animations![index]
  // Copied, because the document outlives the clip and can build it again.
  if (extras && typeof extras === 'object') Object.assign(clip.userData, structuredClone(extras))
  return clip
}

/** The node's own morph meshes. Three adds them before child nodes and later
 * application objects, so the authored primitive count excludes both. */
function morphs({ nodes, meshes }: Source, id: number, node: Object3D) {
  const found: { uuid: string; morphTargetInfluences: number[] }[] = []
  node.traverse(object => {
    const { uuid, morphTargetInfluences } = object as Partial<Mesh> & Object3D
    if (morphTargetInfluences) found.push({ uuid, morphTargetInfluences })
  })
  const { mesh } = nodes![id]
  return found.slice(0, mesh === undefined ? 0 : meshes![mesh].primitives.length)
}

function readAccessor({ accessors, bufferViews }: Source, id: number, buffers: ReadonlyMap<number, ArrayBuffer>,
  decoded?: ReadonlyMap<number, Uint8Array>) {
  const { bufferView, byteOffset, componentType, count, type, normalized, sparse } = accessors![id]
  const size = sizes[type]

  /** Copy packed or strided items into a tight, aligned array. */
  function copy(component: typeof componentType, length: number, items: number, view: number, offset = 0) {
    const array = new components[component](items * length)
    const bytes = new Uint8Array(array.buffer)
    const width = length * array.BYTES_PER_ELEMENT
    const { buffer, byteOffset = 0, byteStride } = bufferViews![view]
    const stride = byteStride || width
    const slice = decoded?.get(view)
    const source = slice?.buffer ?? buffers.get(buffer)!
    const start = (slice?.byteOffset ?? byteOffset) + offset
    if (stride === width) bytes.set(new Uint8Array(source, start, bytes.length))
    else for (let i = 0; i < items; i++) bytes.set(new Uint8Array(source, start + i * stride, width), i * width)
    return array
  }

  const array = bufferView === undefined
    ? new components[componentType](count * size)
    : copy(componentType, size, count, bufferView, byteOffset)
  if (sparse) {
    const { indices, values } = sparse
    const replacements = copy(componentType, size, sparse.count, values.bufferView, values.byteOffset)
    copy(indices.componentType, 1, sparse.count, indices.bufferView, indices.byteOffset).forEach((target, i) =>
      array.set(replacements.subarray(i * size, (i + 1) * size), target * size))
  }
  return new BufferAttribute(array, size, normalized)
}
