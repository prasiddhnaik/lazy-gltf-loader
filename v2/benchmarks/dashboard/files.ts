import type { Model } from './contract'

export interface Entry { path: string; file: File }

interface GLTF {
  asset?: { version?: string }
  scene?: number
  scenes?: { nodes?: number[] }[]
  nodes?: { name?: string; mesh?: number; skin?: number; children?: number[] }[]
  animations?: unknown[]
  extensionsRequired?: string[]
  buffers?: { uri?: string }[]
  images?: { uri?: string }[]
}

/** A model file whose sidecars have all been found. */
export interface Source {
  entry: Entry
  kind: 'gltf' | 'glb'
  /** Uniquely named parts that hold some, but not all, of the meshes. */
  parts: string[]
  restriction?: string
  /** Both the normalized path and the spelling used in the glTF. */
  sidecars: Map<string, File>
}

/** Collapse "." and "..". A leading ".." stays, because it leaves the glTF's folder. */
export function normalize(path: string): string {
  const parts: string[] = []
  for (const part of path.replaceAll('\\', '/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

function decode(uri: string) {
  const path = uri.replace(/[?#].*$/, '')
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

export const isModelFile = ({ path }: Entry) => /\.(?:gltf|glb)$/i.test(path)
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export const fromInput = (files: Iterable<File>): Entry[] =>
  [...files].map(file => ({ path: normalize(file.webkitRelativePath || file.name), file }))

/** Read dropped files and folders. The item list is only valid during the event. */
export async function fromDrop(transfer: DataTransfer): Promise<Entry[]> {
  const roots = [...transfer.items].map(item => item.webkitGetAsEntry()).filter(entry => entry !== null)
  if (!roots.length) return fromInput(transfer.files)
  const entries: Entry[] = []
  async function walk(entry: FileSystemEntry) {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
      entries.push({ path: normalize(entry.fullPath), file })
      return
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // Browsers return a folder in batches and finish with an empty one.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      if (!batch.length) return
      for (const child of batch) await walk(child)
    }
  }
  for (const root of roots) await walk(root)
  return entries
}

async function readGLB(file: File): Promise<string> {
  const header = new DataView(await file.slice(0, 20).arrayBuffer())
  if (header.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67) throw new Error(`${file.name} isn’t a GLB file.`)
  if (header.getUint32(4, true) !== 2) throw new Error(`${file.name} uses glTF ${header.getUint32(4, true)}. Only glTF 2.0 is supported.`)
  const length = header.getUint32(12, true)
  if (header.getUint32(16, true) !== 0x4e4f534a || 20 + length > file.size) throw new Error(`${file.name} is damaged or incomplete.`)
  return file.slice(20, 20 + length).text()
}

async function readJSON(file: File, glb: boolean): Promise<GLTF> {
  const text = glb ? await readGLB(file) : await file.text()
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`${file.name} doesn’t contain valid JSON.`)
  }
  const gltf = json as GLTF | null
  if (typeof gltf !== 'object' || !gltf?.asset?.version?.startsWith?.('2')) {
    throw new Error(`${file.name} isn’t a glTF 2.0 file.`)
  }
  const unsupported = gltf.extensionsRequired?.find(ext =>
    ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'KHR_texture_basisu'].includes(ext))
  if (unsupported) throw new Error(`${file.name} requires ${unsupported}. Export an uncompressed model for this benchmark.`)
  return gltf
}

const externals = (json: GLTF) => [...new Set([...json.buffers ?? [], ...json.images ?? []]
  .map(item => item.uri).filter(uri => uri !== undefined && !/^data:/i.test(uri)))] as string[]

/** Parts that would leave something to see first, and that a name identifies. */
function findParts(json: GLTF): string[] {
  const nodes = json.nodes ?? [], scene = json.scenes?.[json.scene ?? 0]
  const names = new Map<string, number>(), meshes = new Map<number, number>()
  const visit = (id: number): number => {
    const node = nodes[id]
    if (!node || meshes.has(id)) return 0
    meshes.set(id, 0)
    if (node.name) names.set(node.name, (names.get(node.name) ?? 0) + 1)
    const total = (node.children ?? []).reduce((sum, child) => sum + visit(child), node.mesh === undefined ? 0 : 1)
    meshes.set(id, total)
    return total
  }
  const total = (scene?.nodes ?? []).reduce((sum, id) => sum + visit(id), 0)
  return [...meshes].flatMap(([id, held]) => {
    const name = nodes[id].name
    return name && names.get(name) === 1 && held > 0 && held < total ? [name] : []
  })
}

export async function inspect(entry: Entry, entries: readonly Entry[]): Promise<Source> {
  const glb = /\.glb$/i.test(entry.path)
  const json = await readJSON(entry.file, glb)
  const files = new Map(entries.map(item => [item.path, item.file]))
  const folder = entry.path.slice(0, -baseName(entry.path).length)
  const sidecars = new Map<string, File>(), missing: string[] = []
  const uris = externals(json)
  const paths = new Set(uris.map(uri => normalize(decode(uri))))
  for (const uri of uris) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(uri)) {
      throw new Error(`${baseName(entry.path)} refers to ${uri}. Only files you select can be used.`)
    }
    const key = normalize(decode(uri))
    // Files picked one by one carry no folder. Match those by name alone,
    // unless the glTF uses that name in two folders.
    const unique = [...paths].filter(path => baseName(path) === baseName(key)).length === 1
    const file = files.get(normalize(folder + key)) ?? (unique ? files.get(baseName(key)) : undefined)
    if (!file) missing.push(key)
    else for (const name of [key, uri]) sidecars.set(name, file)
  }
  if (missing.length) {
    throw new Error(`${baseName(entry.path)} also needs ${missing.join(', ')}. Add the missing files, or select the whole folder.`)
  }
  const restriction = json.animations?.length ? 'Use Animations to compare playback, or export a static version for this view.'
    : json.nodes?.some(node => node.skin !== undefined) ? 'Use Animations to compare animated skins. This view only benchmarks static cuts.'
    : json.scenes && json.scenes.length > 1 ? 'Lazy v2 needs a model with one scene.'
    : undefined
  return { entry, kind: glb ? 'glb' : 'gltf', parts: glb || restriction ? [] : findParts(json), sidecars, restriction }
}

/** Half of a manual pair. It loads alone, so it can't point at other files. */
export async function inspectHalf(file: File): Promise<File> {
  const json = await readJSON(file, true)
  if (json.animations?.length) throw Error('Use static GLBs for the manual pair.')
  const [uri] = externals(json)
  if (uri) throw new Error(`${file.name} refers to ${uri}. Export it with its textures embedded.`)
  return file
}

export interface Own {
  source?: Source
  optional: string
  swap: boolean
  base?: File
  detail?: File
}

export interface Opened { model: Model; close(): void }

/** Object URLs last for one run. Fresh URLs also stop runs from sharing a URL-keyed cache. */
export function open(own: Own, id: string, label: string): Opened {
  const urls: string[] = []
  const fileSizes: Record<string, number> = {}
  const url = (file: File) => {
    const created = URL.createObjectURL(file)
    fileSizes[created] = file.size
    urls.push(created)
    return created
  }
  const shared = new Map<File, string>()
  const resources: Record<string, string> = Object.create(null)
  for (const [key, file] of own.source?.sidecars ?? []) {
    if (!shared.has(file)) shared.set(file, url(file))
    resources[key] = shared.get(file)!
  }
  return {
    model: {
      id, label, resources, fileSizes,
      url: own.source ? url(own.source.entry.file) : '',
      optional: own.source?.kind === 'gltf' ? own.optional : '',
      swap: own.swap,
      ...own.base && own.detail && { base: url(own.base), detail: url(own.detail) },
    },
    close() { for (const item of urls.splice(0)) URL.revokeObjectURL(item) },
  }
}
