import { FileLoader, Loader, LoaderUtils, REVISION, type Object3D } from 'three'
import { createLifecycle } from '../resources'
import { createClips } from '../animation'
import type { ClipStore } from '../clip-api'
import { validateBuffers, type View } from '../meshopt'
import { parseStatic } from '../r187'
import type { GLTFParser, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { SelectionError, type CreateOpen } from '../contract'

interface NodeDef {
  name?: string
  children?: number[]
  skin?: number
  mesh?: number
  extras?: { pivot?: unknown } | null
}

interface Source {
  scene?: number
  scenes?: { nodes?: number[] }[]
  nodes?: NodeDef[]
  images?: { uri?: string }[]
  buffers?: { uri?: string; byteLength: number }[]
  bufferViews?: View[]
  extensionsRequired?: string[]
  skins?: { joints: number[] }[]
  meshes?: unknown[]
  animations?: { name?: string }[]
}

interface Place {
  parent?: number
  siblings: readonly number[]
}

let warned = false

export const createOpen: CreateOpen = loader => async (url, { exclude, external, onClipBuilt }) => {
  // Older FileLoaders lack setPriority and setCache. Fail before even
  // notifying the manager, so an incompatible app cannot start a transfer.
  if (Number(REVISION) < 187)
    throw new SelectionError('UNSUPPORTED', 'requires at least Three.js 0.187.0 (r187), found r' + REVISION)
  if (Number(REVISION) > 187 && !warned) {
    warned = true
    console.warn('lazy-gltf-loader was tested with Three.js r187, found r' + REVISION +
      '. Report issues at https://github.com/prasiddhnaik/lazy-gltf-loader/issues')
  }
  // A foreign GLTFLoader can resolve a different revision than this module.
  if (!(loader instanceof Loader))
    throw new SelectionError('UNSUPPORTED', 'use one shared copy of Three.js r187 or later for GLTFLoader and lazy-gltf-loader')
  const path = resourcePath(loader, url)
  const { scene, state } = await tracked(loader, url, async () => {
    const json = readSource(await fetchSource(loader, url))
    validateResourceOrigins(json, loader.path + url, path)
    const plan = createPlan(json, exclude)
    const sceneSource = splitMixedInstances(json)
    const live = new Map<number, Object3D>()
    let store: ClipStore | undefined
    const { scene, parser, read: readBranch, invalidate: resetParser, free, freeSkeleton, close, sharedBuffer } =
      await parseStatic(loader, path, empty => prune(sceneSource, empty ? [] : plan.roots, plan.deferred),
        external, live, json.animations?.length ? id => store?.retainForScene(id) : undefined)
    indexNodes(scene, parser, live)
    const subtrees = new WeakMap<Object3D, Map<number, Object3D>>()
    const parserPrototype = Object.getPrototypeOf(parser)
    const clips = () => store ??= createClips({
      json, loader, path, parserPrototype, sharedBuffer, onClipBuilt,
      getNodeById: id => live.get(id),
      run: work => tracked(loader, url, work),
    })

    function unindex(id: number) {
      const root = live.get(id)
      const ids = root && subtrees.get(root)
      if (!ids) return
      store?.invalidate(ids.keys())
      ids.forEach((_, child) => live.delete(child))
    }

    const lifecycle = createLifecycle({
      initial: scene,
      run: (_, work) => tracked(loader, url, work),
      async read(id, signal) {
        const { node, parser } = await readBranch(id, signal)
        const ids = new Map<number, Object3D>()
        indexNodes(node, parser, ids)
        subtrees.set(node, ids)
        return node
      },
      mount(id, node) {
        const { parent: parentId, siblings } = plan.places.get(id)!
        const parent = parentId === undefined ? scene : live.get(parentId)!
        const next = siblings.slice(siblings.indexOf(id) + 1).map(sibling => live.get(sibling))
          .find(sibling => sibling?.parent === parent)
        subtrees.get(node)!.forEach((object, child) => live.set(child, object))
        parent.add(node)
        if (next && next.parent === parent && node.parent === parent) {
          parent.children.splice(parent.children.indexOf(node), 1)
          parent.children.splice(parent.children.indexOf(next), 0, node)
        }
        node.updateWorldMatrix(true, true)
      },
      invalidate(id) {
        unindex(id)
        resetParser()
      },
      free,
      freeSkeleton,
    })
    return { scene, state: { plan, lifecycle, live, unindex, clips, disposeClips: () => store?.dispose(), close } }
  })

  let session: typeof state | undefined = state
  function optional(name: string) {
    if (!session) throw new SelectionError('DISPOSED', name)
    const id = session.plan.select(name)
    if (!session.plan.deferred.has(id)) throw new SelectionError('UNSUPPORTED', name, [id])
    return { id, lifecycle: session.lifecycle, unindex: session.unindex }
  }

  return {
    scene,
    get clipNames() { return session?.clips().clipNames ?? [] },
    async loadClip(selector, options) {
      if (!session) throw new SelectionError('DISPOSED', String(selector))
      return session.clips().loadClip(selector, options)
    },
    async loadClips(selectors, options) {
      if (!session) throw new SelectionError('DISPOSED')
      return session.clips().loadClips(selectors, options)
    },
    releaseClip(selector) { session?.clips().releaseClip(selector) },
    getClipStats() { return session?.clips().getClipStats() ?? { clips: 0, pending: 0, buffers: 0, bytes: 0 } },
    getNodeById(id) { return session?.live.get(id) },
    async loadNode(name, { signal } = {}) {
      if (!session) throw new SelectionError('DISPOSED', name)
      if (signal?.aborted) throw new DOMException('The load was aborted.', 'AbortError')
      const id = session.plan.select(name)
      if (session.plan.deferred.has(id)) {
        try {
          return await session.lifecycle.load(id, signal)
        } catch (error) {
          if (error instanceof SelectionError && !error.selector) throw new SelectionError(error.code, name, [id])
          throw error
        }
      }
      const node = session.live.get(id)
      if (!node) throw new SelectionError('UNSUPPORTED', name, [id])
      return node
    },
    detach(name) {
      const { id, lifecycle, unindex } = optional(name)
      unindex(id)
      lifecycle.detach(id)
    },
    release(name) {
      const { id, lifecycle } = optional(name)
      lifecycle.release(id)
    },
    dispose() {
      if (!session) return
      const { lifecycle, close, live, disposeClips } = session
      session = undefined
      disposeClips()
      lifecycle.dispose()
      live.clear()
      close()
    },
  }
}

// A model may reference the app's model and resource origins, but cannot add a host.
// Use Three's own resolution rules before it starts any deferred or immediate loads.
function validateResourceOrigins({ buffers = [], images = [] }: Source, model: string, path: string) {
  const base = globalThis.document?.baseURI ?? globalThis.location?.href
  const modelOrigin = URL.parse(model, base)?.origin
  const resourceOrigin = URL.parse(path, base)?.origin
  for (const { uri } of [...buffers, ...images]) {
    if (!uri) continue
    const resolved = LoaderUtils.resolveURL(uri, path)
    const target = URL.parse(resolved, base)
    if (target?.protocol === 'data:' || target?.protocol === 'blob:') continue
    if (target ? target.origin !== modelOrigin && target.origin !== resourceOrigin : resolved.startsWith('//'))
      throw new SelectionError('UNSUPPORTED', 'resource origin must match the model or configured resource path')
  }
}

/** Same base URL rules as GLTFLoader.load(). */
function resourcePath(loader: GLTFLoader, url: string): string {
  if (loader.resourcePath) return loader.resourcePath
  const base = LoaderUtils.extractUrlBase(url)
  return loader.path ? LoaderUtils.resolveURL(base, loader.path) : base
}

/** Like GLTFLoader.load(), hold one manager item so onLoad waits for the whole parse. */
async function tracked<T>({ manager }: GLTFLoader, url: string, work: () => Promise<T>): Promise<T> {
  manager.itemStart(url)
  try {
    return await work()
  } catch (error) {
    const canceled = error instanceof DOMException && error.name === 'AbortError'
    const closed = error instanceof SelectionError && (error.code === 'DISPOSED' || error.code === 'RELEASED')
    if (!canceled && !closed) manager.itemError(url)
    throw error
  } finally {
    manager.itemEnd(url)
  }
}

function fetchSource(loader: GLTFLoader, url: string): Promise<string | ArrayBuffer> {
  return new FileLoader(loader.manager)
    .setPath(loader.path)
    .setResponseType('arraybuffer')
    .setRequestHeader(loader.requestHeader)
    .setWithCredentials(loader.withCredentials)
    .setPriority(loader.priority)
    .setCache(loader.cache)
    .loadAsync(url)
}

function readSource(data: string | ArrayBuffer): Source {
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
  if (text.startsWith('glTF')) throw new SelectionError('UNSUPPORTED', 'GLB')
  return JSON.parse(text)
}

/** Index the authored tree and validate every exclusion before resources load. */
function createPlan(json: Source, exclude: readonly string[]) {
  const scene = json.scenes?.length === 1 ? json.scenes[json.scene ?? 0] : undefined
  if (!scene) throw new SelectionError('UNSUPPORTED', 'scene count')
  validateBuffers(json)

  const roots = scene.nodes ?? []
  const places = new Map<number, Place>()
  const byName = new Map<string, number[]>()
  const visit = (siblings: readonly number[], parent?: number) => {
    for (const id of siblings) {
      const node = json.nodes?.[id]
      if (!node || places.has(id) || (node.skin !== undefined && !json.skins?.[node.skin]?.joints?.length))
        throw new SelectionError('UNSUPPORTED', node?.name, [id])
      places.set(id, { parent, siblings })
      if (node.name !== undefined) {
        const ids = byName.get(node.name) ?? []
        ids.push(id)
        byName.set(node.name, ids)
      }
      visit(node.children ?? [], id)
    }
  }
  visit(roots)

  function select(name: string) {
    const ids = byName.get(name)
    if (!ids) throw new SelectionError('MISSING', name)
    if (ids.length > 1) throw new SelectionError('AMBIGUOUS', name, [...ids].sort((a, b) => a - b))
    return ids[0]
  }
  const deferred = new Set(exclude.map(select))
  for (const id of deferred) {
    const { parent, siblings } = places.get(id)!
    const name = json.nodes?.[id].name
    for (let outer = parent; outer !== undefined; outer = places.get(outer)!.parent) {
      if (deferred.has(outer)) throw new SelectionError('UNSUPPORTED', name, [outer, id])
    }
    // Three folds a pivot parent's first child into the parent while parsing.
    if (parent !== undefined && siblings[0] === id && json.nodes?.[parent].extras?.pivot !== undefined) {
      throw new SelectionError('UNSUPPORTED', name, [parent, id])
    }
  }
  if (json.skins?.length) {
    // Bones need their ancestor chain for correct world transforms. A joint
    // must live in the initial scene or travel with its skinned mesh.
    const owner = (id: number) => {
      for (let i: number | undefined = id; i !== undefined; i = places.get(i)?.parent)
        if (deferred.has(i)) return i
    }
    for (const id of places.keys()) {
      const node = json.nodes![id]
      if (node.skin === undefined) continue
      const unsupported = json.skins[node.skin].joints.filter(joint =>
        !places.has(joint) || (owner(joint) !== undefined && owner(joint) !== owner(id)))
      if (unsupported.length) throw new SelectionError('UNSUPPORTED', node.name, [id, ...unsupported])
    }
  }
  return { roots, places, deferred, select }
}

// r187 flags the entire mesh definition as skinned when any instance has
// a skin. Give ordinary instances a separate definition in the parser copy.
// The adapter still shares the underlying geometry. Node IDs never change.
function splitMixedInstances(json: Source): Source {
  if (!json.skins?.length || !json.meshes || !json.nodes) return json
  const skinned = new Set(json.nodes.filter(n => n.skin !== undefined).map(n => n.mesh))
  const meshes = [...json.meshes]
  const ordinary = new Map<number,number>()
  const nodes = json.nodes.map(node => {
    if (node.skin !== undefined || node.mesh === undefined || !skinned.has(node.mesh)) return node
    if (!ordinary.has(node.mesh)) ordinary.set(node.mesh, meshes.push(meshes[node.mesh]) - 1)
    return { ...node, mesh: ordinary.get(node.mesh) }
  })
  return { ...json, meshes, nodes }
}

// Remove edges, not definitions. r187 marks shared mesh references before
// parsing, and can later resolve a deferred subtree by its original index.
function prune(json: Source, roots: number[], omit: ReadonlySet<number>) {
  const included = (id: number) => !omit.has(id)
  const nodes = json.nodes?.map(node =>
    node.children ? { ...node, children: node.children.filter(included) } : node)
  return JSON.stringify({
    ...json, nodes, scenes: [{ ...json.scenes![0], nodes: roots.filter(included) }],
    animations: undefined,
  })
}

function indexNodes(root: Object3D, parser: GLTFParser, live: Map<number, Object3D>) {
  root.traverse(object => {
    const id = parser.associations.get(object)?.nodes
    if (id !== undefined) live.set(id, object)
  })
}
