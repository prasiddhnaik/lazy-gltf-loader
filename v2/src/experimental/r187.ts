import { Cache, Texture, type Bone, type Skeleton, type SkinnedMesh, type BufferGeometry, type Material, type Mesh, type Object3D } from 'three'
import type { GLTFLoader, GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import { meshopt, missingMeshopt } from './meshopt'
import type { Resource } from './contract'

function cached<K, V>(entries: Map<K, Promise<V>>, key: K, load: () => Promise<V>) {
  const existing = entries.get(key)
  if (existing) return existing
  const request = load().catch(error => {
    if (entries.get(key) === request) entries.delete(key)
    throw error
  })
  entries.set(key, request)
  return request
}

// Keep eviction closures outside the plugin scope. An active material or
// texture must not keep an abandoned parser and its node cache reachable.
function forgetKey<T>(cache: Map<string,T>, key: string) {
  return () => cache.delete(key)
}

// A failed dependency or a released root invalidates Three's node cache.
// Session-local hooks reuse only resources still held by live branches.
export async function parseStatic(
  loader: GLTFLoader, path: string, document: (empty: boolean) => string, external?: Iterable<Resource>,
  live?: ReadonlyMap<number, Object3D>, clipBuffer?: (id: number) => Promise<ArrayBuffer> | undefined,
) {
  const borrowed = new WeakSet(external ?? [])
  const owned = new Set<Resource>()
  const views = new Map<number, Promise<ArrayBuffer>>()
  const sceneBuffers = new Map<number, Promise<ArrayBuffer>>()
  const viewBuffers = new Map<number, number>()
  const viewCounts = new Map<number, number>()
  const skinDefs = new WeakMap<Skeleton, { id: number; joints: number[]; views: number[] }>()
  const skins = new Map<number, Skeleton>()
  const skeletons = new Map<Skeleton, { id: number; views: number[] }>()
  const images = new Map<string, Promise<Texture>>()
  const geometryDefs = new WeakMap<BufferGeometry, { key: string; views: number[]; share: boolean }>()
  const variants = new WeakMap<Material, string>()
  const geometries = new Map<string, BufferGeometry>()
  const materials = new Map<string, Material>()
  const viewOwners = new Map<number, number>()
  const evict = new WeakMap<Resource, () => void>()
  // Transformed and resampled maps may share one decoded source. Only a
  // session-owned ImageBitmap needs an explicit close after the last use.
  const decoded = new Map<object, { bases: Set<Texture>; bindings: Set<Texture>; bitmap?: ImageBitmap }>()
  const imageOf = new WeakMap<Texture, object>()
  const imageViews = new WeakMap<Texture, number>()
  const failed = new WeakSet<GLTFParser>()
  let active: Promise<GLTFParser> | undefined
  let closed = false
  let reading = 1 // Includes the initial parse.
  let needsSweep = false

  function own(resource: Resource) {
    if (borrowed.has(resource)) return
    if (closed) resource.dispose()
    else owned.add(resource)
  }

  function free(resource: Resource) {
    // Caller plugins and application replacements never passed through our
    // creation hooks. Never walk arbitrary application objects or decoders.
    evict.get(resource)?.()
    evict.delete(resource)
    if (owned.delete(resource)) resource.dispose()
    if (!(resource instanceof Texture)) return
    const view = imageViews.get(resource)
    if (view !== undefined) {
      imageViews.delete(resource)
      releaseViews([view])
    }
    const image = imageOf.get(resource)
    const group = image && decoded.get(image)
    if (image && group && group.bindings.delete(resource) && !group.bindings.size) {
      decoded.delete(image)
      for (const base of group.bases) free(base)
      group.bitmap?.close()
    }
  }

  function bindImages(material: Material, stock: boolean) {
    const values = Object.values(material)
    const { uniforms } = material as Material & { uniforms?: Record<string, { value: unknown }> }
    if (uniforms) for (const u of Object.values(uniforms)) values.push(...[u.value].flat())
    for (const texture of values) {
      if (!(texture instanceof Texture) || borrowed.has(texture)) continue
      const image = texture.image as object
      const group = decoded.get(image)
      if (!group) continue
      group.bindings.add(texture)
      imageOf.set(texture, image)
      if (stock) own(texture)
    }
  }

  function retainViews(ids: number[]) {
    for (const id of ids) viewOwners.set(id, (viewOwners.get(id) ?? 0) + 1)
  }

  function dropView(id: number) {
    views.delete(id)
    const buffer = viewBuffers.get(id)
    if (buffer === undefined) return
    viewBuffers.delete(id)
    const remaining = viewCounts.get(buffer)! - 1
    if (remaining) viewCounts.set(buffer, remaining)
    else {
      viewCounts.delete(buffer)
      sceneBuffers.delete(buffer)
    }
  }

  function releaseViews(ids: number[]) {
    for (const id of ids) {
      const count = viewOwners.get(id)! - 1
      if (count) { viewOwners.set(id, count); continue }
      viewOwners.delete(id)
      dropView(id)
    }
  }

  // A failed sibling may already have fetched entire geometry or motion
  // buffers. Other reads can still adopt them until the last one settles.
  function sweepUnused() {
    for (const id of views.keys()) if (!viewOwners.has(id)) dropView(id)
    for (const id of viewBuffers.keys()) if (!viewOwners.has(id)) dropView(id)
    for (const [image, group] of decoded) {
      if (group.bindings.size) continue
      decoded.delete(image)
      for (const base of group.bases) free(base)
      group.bitmap?.close()
    }
    needsSweep = false
  }

  function rememberGeometry(geometry: BufferGeometry, key: string, ids: number[]) {
    if (evict.has(geometry)) return
    own(geometry)
    retainViews(ids)
    evict.set(geometry, () => {
      geometries.delete(key)
      releaseViews(ids)
    })
  }

  function freeSkeleton(skeleton: Skeleton) {
    const record = skeletons.get(skeleton)
    if (!record) return
    if (skins.get(record.id) === skeleton) skins.delete(record.id)
    skeletons.delete(skeleton)
    releaseViews(record.views)
    skeleton.dispose()
  }

  function close() {
    closed = true
    active = undefined
    // Partial or failed reads may have created resources without a root.
    for (const resource of owned) free(resource)
    for (const group of decoded.values()) group.bitmap?.close()
    decoded.clear()
    views.clear()
    sceneBuffers.clear()
    viewBuffers.clear()
    viewCounts.clear()
    for (const skeleton of skeletons.keys()) freeSkeleton(skeleton)
    skins.clear()
    images.clear()
    materials.clear()
    geometries.clear()
    viewOwners.clear()
  }

  function plugin(parser: GLTFParser): GLTFLoaderPlugin {
    const stockMaterials = new Set<number>()
    const { json } = parser
    function accessorViews(indices: unknown[]) {
      const ids: number[] = []
      for (const index of indices) {
        if (typeof index !== 'number') continue
        const { bufferView, sparse } = json.accessors[index]
        if (bufferView !== undefined) ids.push(bufferView)
        if (sparse) ids.push(sparse.indices.bufferView, sparse.values.bufferView)
      }
      return ids
    }
    // r187 resolves buffers and skins directly, outside the plugin dispatcher.
    // Reuse only bytes already needed for geometry. A separate motion file
    // belongs to the clip store and is never requested by this parser.
    if (clipBuffer) {
      const load = parser.loadBuffer.bind(parser)
      parser.loadBuffer = id => reading && !closed
        ? cached(sceneBuffers, id, async () => clipBuffer(id) ?? load(id))
        : load(id)
    }
    if (json.extensionsUsed?.includes('EXT_mesh_gpu_instancing')) {
      // r187 finalizes the instanced mesh a second time and may clone the
      // stock material again. Preserve ownership of that distinct variant.
      const finalize = parser.assignFinalMaterial.bind(parser)
      parser.assignFinalMaterial = mesh => {
        const input = mesh.material as Material
        finalize(mesh)
        const variant = variants.get(input)
        if (variant && mesh.material !== input) variants.set(mesh.material as Material, 'instance:' + variant)
      }
    }
    if (json.skins?.length) {
      const load = parser.loadSkin.bind(parser)
      parser.loadSkin = async id => {
        const skeleton = await load(id)
        const { joints, inverseBindMatrices } = json.skins[id]
        skinDefs.set(skeleton, { id, joints, views: accessorViews([inverseBindMatrices]) })
        return skeleton
      }
    }
    // Draco and Basis cache even a rejected decode by ArrayBuffer identity.
    // Retire the exact failed input immediately. The normal sweep may be
    // blocked indefinitely by an unrelated download. Never evict a retry.
    function decoding<T>(id: number, task: Promise<T>) {
      const view = views.get(id)
      const buffer = viewBuffers.get(id)
      const bytes = buffer === undefined ? undefined : sceneBuffers.get(buffer)
      return task.catch(error => {
        if (view && views.get(id) === view && !viewOwners.has(id)) dropView(id)
        if (buffer !== undefined && sceneBuffers.get(buffer) === bytes) sceneBuffers.delete(buffer)
        throw error
      })
    }

    // Meshopt runs before user plugins. Capture its decoded view and count
    // the compressed source buffer, never the optional fallback layout.
    function loadView(id: number, buffer: number, load: () => Promise<ArrayBuffer>) {
      if (!reading || closed) return load()
      if (failed.has(parser)) needsSweep = true
      return cached(views, id, () => {
        if (clipBuffer && !viewBuffers.has(id)) {
          viewBuffers.set(id, buffer)
          viewCounts.set(buffer, (viewCounts.get(buffer) ?? 0) + 1)
        }
        return load()
      })
    }
    if (json.extensionsUsed?.some((name: string) => name.endsWith('_meshopt_compression'))) {
      const get = parser.getDependency.bind(parser)
      parser.getDependency = (type, id) => {
        if (type !== 'bufferView') return get(type, id)
        const view = json.bufferViews[id]
        const ext = meshopt(view)
        if (!ext) return get(type, id)
        if (parser.options.meshoptDecoder?.supported)
          return decoding(id, loadView(id, ext.data.buffer, () => get(type, id)))
        if (json.extensionsRequired?.includes(ext.name)) return Promise.reject(missingMeshopt())
        return loadView(id, view.buffer, () => parser.loadBufferView(id))
      }
    }

    // A shared KTX2 task may supply one texture to several sessions.
    // Clone before r187 writes the sampler, name and color space.
    const sourceImage = parser.loadImageSource.bind(parser)
    parser.loadImageSource = (source, decoder) => {
      const task = sourceImage(source, decoder)
      if (decoder !== parser.options.ktx2Loader) return task
      const id = json.images[source].bufferView
      return (id === undefined ? task : decoding(id, task))
        .then(texture => borrowed.has(texture) ? texture : texture.clone())
    }

    // Both the stock image path and KHR_texture_basisu pass this boundary.
    // r187 converts download and transcode failures into a null map.
    const loadImage = parser.loadTextureImage.bind(parser)
    parser.loadTextureImage = (id, source, decoder) => {
      const { uri, bufferView } = json.images[source]
      // Match r187's URI (or view) + sampler cache. Two glTF image
      // indices can name one file and return the same texture instance.
      const key = JSON.stringify([uri ?? bufferView, json.textures[id].sampler])
      return cached(images, key, async () => {
        const texture = await loadImage(id, source, decoder)
        if (!texture) throw new Error(`Failed to load texture ${uri ?? source}`)
        const ktx = decoder === parser.options.ktx2Loader
        if ((ktx || decoder === parser.textureLoader) && !borrowed.has(texture)) {
          own(texture)
          const image = texture.image as object
          const bitmap = !Cache.enabled && typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap
            ? image : undefined
          if (closed) bitmap?.close()
          else {
            if (image) {
              if (!decoded.has(image)) decoded.set(image, { bases: new Set(), bindings: new Set(), bitmap })
              decoded.get(image)!.bases.add(texture)
            }
            if (bufferView !== undefined) {
              retainViews([bufferView])
              imageViews.set(texture, bufferView)
            }
          }
        }
        evict.set(texture, forgetKey(images, key))
        if (failed.has(parser)) needsSweep = true
        if (!reading && !closed) sweepUnused()
        return texture
      })
    }
    return {
      name: 'StaticSessionResources',
      beforeRoot() {
        // The parser creates the Draco extension after plugin registration.
        const name = 'KHR_draco_mesh_compression'
        const draco = parser.extensions[name]
        if (draco) {
          const decode = draco.decodePrimitive.bind(draco)
          draco.decodePrimitive = (primitive: { extensions: Record<string, { bufferView: number }> }, ctx: GLTFParser) =>
            decoding(primitive.extensions[name].bufferView, decode(primitive, ctx))
        }
        return null
      },
      loadBufferView: id => loadView(id, json.bufferViews[id].buffer, () => parser.loadBufferView(id)),
      loadMaterial(id) {
        // Earlier caller-supplied plugins can provide their own material instead.
        stockMaterials.add(id)
        return parser.loadMaterial(id)
      },
      async loadMesh(id) {
        const mesh = await parser.loadMesh(id)
        const primitives = json.meshes[id].primitives
        const parts = primitives.length === 1 ? [mesh] : mesh.children
        parts.forEach((part, i) => {
          const primitive = primitives[i]
          const item = part as Mesh<BufferGeometry, Material>
          if (primitive.material === undefined || stockMaterials.has(primitive.material)) {
            // Match the variants that assignFinalMaterial creates in r187.
            const { normal, tangent, color } = item.geometry.attributes
            // Mesh and SkinnedMesh can use the exact same material, as
            // can Line and LineSegments. Key by the final material class.
            variants.set(item.material, [primitive.material, item.material.type, !!normal, !!tangent, !!color].join(':'))
          }
          const indices = [...Object.values(primitive.attributes), primitive.indices]
          for (const target of primitive.targets ?? []) indices.push(...Object.values(target))
          const ids = accessorViews(indices)
          // Draco transfers its input and caches the geometry by ArrayBuffer
          // identity. Evict that view with the last live geometry.
          const draco = primitive.extensions?.KHR_draco_mesh_compression
          if (draco) ids.push(draco.bufferView)
          geometryDefs.set(item.geometry, {
            key: JSON.stringify({ ...primitive, material: undefined }),
            views: ids,
            share: !primitive.extensions && !primitive.targets,
          })
        })
        return mesh
      },
    }
  }

  // Meshes can resolve after a sibling failed or a caller left. A retired
  // parser may even hold a closed bitmap. Only complete, wanted subtrees
  // publish resources. Until then the definitions above are weak references.
  function adopt(root: Object3D) {
    root.traverse(object => {
      const mesh = object as SkinnedMesh<BufferGeometry, Material>
      const variant = variants.get(mesh.material)
      if (variant) {
        const shared = materials.get(variant)
        if (shared) mesh.material = shared
        else {
          materials.set(variant, mesh.material)
          own(mesh.material)
          bindImages(mesh.material, true)
          evict.set(mesh.material, forgetKey(materials, variant))
        }
      } else if (mesh.material) {
        // Caller materials can still use parser-owned images. A live binding
        // protects the bitmap without transferring ownership of the material.
        for (const material of [mesh.material].flat()) bindImages(material, false)
      }
      const geometry = geometryDefs.get(mesh.geometry)
      if (geometry) {
        const shared = geometry.share && geometries.get(geometry.key)
        if (shared) mesh.geometry = shared
        else {
          if (geometry.share) geometries.set(geometry.key, mesh.geometry)
          rememberGeometry(mesh.geometry, geometry.key, geometry.views)
        }
      }
      // A skin index identifies the data. Bone identity selects the live rig.
      if (!mesh.isSkinnedMesh || !mesh.skeleton) return
      const original = mesh.skeleton
      const def = skinDefs.get(original)
      if (!def) return
      const shared = skins.get(def.id)
      const bones = def.joints.map((joint,i) => live?.get(joint) as Bone | undefined ?? original.bones[i])
      if (shared && bones.every((bone, i) => shared.bones[i] === bone)) {
        mesh.skeleton = shared
        return
      }
      original.bones = bones
      if (skeletons.has(original)) return
      retainViews(def.views)
      skeletons.set(original, { id: def.id, views: def.views })
      skins.set(def.id, original)
    })
  }

  function parse(empty: boolean) {
    // r187 instantiates the plugins synchronously inside parseAsync. Remove
    // our factory before yielding so another session can use the same loader.
    loader.register(plugin)
    try {
      return loader.parseAsync(document(empty), path)
    } finally {
      loader.unregister(plugin)
    }
  }

  const { scene, parser } = await parse(false).catch(error => {
    close()
    throw error
  })
  adopt(scene)
  reading--
  active = Promise.resolve(parser)
  async function read(id: number, signal: AbortSignal) {
    signal.throwIfAborted()
    const current = active ??= parse(true).then(result => result.parser)
    reading++
    let reader: GLTFParser | undefined
    try {
      reader = await current
      signal.throwIfAborted()
      // Three shares in-flight FileLoader requests across loaders. Aborting a
      // manager here would cancel unrelated consumers. Drain late completions.
      const node: Object3D = await reader.getDependency('node', id)
      signal.throwIfAborted()
      adopt(node)
      return { node, parser: reader }
    } catch (error) {
      if (reader) failed.add(reader)
      if (active === current) active = undefined
      needsSweep = true
      throw error
    } finally {
      reading--
      if (!reading && needsSweep) sweepUnused()
    }
  }
  return { scene, parser, read, invalidate() { active = undefined }, free, freeSkeleton, close,
    sharedBuffer: (id: number) => sceneBuffers.get(id) }
}
