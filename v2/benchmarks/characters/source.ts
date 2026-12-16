// Independent offline check. Reads the generated files and the Khronos
// sources as plain glTF, without Three or any code from prepare.mjs.
import assert from 'node:assert/strict'
import { MeshoptDecoder } from 'meshoptimizer/decoder'
import { hashes } from '../validation/sources.json'
import type { Character } from './contract'

interface Accessor { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }
interface Packed { buffer: number; byteOffset: number; byteLength: number; byteStride: number; count: number; mode: string }
interface View { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: { EXT_meshopt_compression: Packed } }
interface Document {
  accessors: Accessor[]; bufferViews: View[]; buffers: { uri?: string; byteLength: number }[]
  nodes: { name?: string }[]; textures?: { source?: number; extensions?: { KHR_texture_basisu: { source: number } } }[]
  meshes: { primitives: { attributes: Record<string, number>; indices?: number }[] }[]
  skins: { inverseBindMatrices: number }[]
  animations: { samplers: { input: number; output: number }[] }[]
  [key: string]: unknown
}
const digest = (data: Uint8Array) => new Bun.CryptoHasher('sha256').update(data).digest('hex')
const sizes: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16, 5123: 2, 5126: 4 }

export async function checkSource(model: Character) {
  for (const [path, sha256] of Object.entries(model.original.files)) {
    assert.equal(sha256, (hashes as Record<string, string>)[path])
    assert.equal(digest(await Bun.file('output/validation/' + path).bytes()), sha256, path)
  }
  const dir = 'output' + model.url.slice(0, model.url.lastIndexOf('/') + 1)
  for (const [uri, file] of Object.entries(model.files)) {
    const bytes = await Bun.file(dir + uri).bytes()
    assert.deepEqual([bytes.length, digest(bytes)], [file.bytes, file.sha256], uri)
  }
  const open = async (url: string) => {
    const json: Document = await Bun.file('output' + url).json()
    const folder = 'output' + url.slice(0, url.lastIndexOf('/') + 1)
    const buffers = await Promise.all(json.buffers.map(b => b.uri === undefined ? undefined : Bun.file(folder + b.uri).bytes()))
    json.buffers.forEach((b, i) => assert(!buffers[i] || buffers[i].length === b.byteLength))
    return { json, buffers }
  }
  const before = await open(model.original.url), after = await open(model.url)

  // Definitions must match field by field, apart from the declared names,
  // the texture source and the storage location of each accessor.
  const expected = structuredClone(before.json)
  for (const { node, name } of model.names) expected.nodes[node].name = name
  const storage = new Set(['accessors', 'bufferViews', 'buffers', 'images', 'textures', 'extensionsUsed', 'extensionsRequired'])
  const definitions = (json: Document) => Object.fromEntries(Object.entries(json).filter(([key]) => !storage.has(key)))
  assert.deepEqual(definitions(after.json), definitions(expected))
  const layout = ({ bufferView: _, byteOffset: __, ...rest }: Accessor) => rest
  assert.deepEqual(after.json.accessors.map(layout), before.json.accessors.map(layout))
  assert.deepEqual(after.json.textures?.map(({ extensions, ...t }) => ({ ...t, source: extensions?.KHR_texture_basisu.source })),
    before.json.textures)

  await MeshoptDecoder.ready
  const views = after.json.bufferViews.map(view => {
    const packed = view.extensions!.EXT_meshopt_compression
    assert.equal(after.json.buffers[view.buffer].uri, undefined, 'uncompressed layout has no file')
    assert.equal(packed.count * packed.byteStride, view.byteLength)
    const target = new Uint8Array(view.byteLength)
    const bytes = after.buffers[packed.buffer]!.subarray(packed.byteOffset, packed.byteOffset + packed.byteLength)
    MeshoptDecoder.decodeGltfBuffer(target, packed.count, packed.byteStride, bytes, packed.mode)
    return { target, uri: after.json.buffers[packed.buffer].uri!, mode: packed.mode }
  })
  const fileOf = (id: number) => views[after.json.accessors[id].bufferView].uri
  let exact = 0, triangles = 0, rotated = 0
  before.json.accessors.forEach((accessor, id) => {
    const length = accessor.count * sizes[accessor.type] * sizes[accessor.componentType]
    const view = before.json.bufferViews[accessor.bufferView], moved = after.json.accessors[id]
    const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
    const a = before.buffers[view.buffer]!.slice(start, start + length)
    const b = views[moved.bufferView].target.slice(moved.byteOffset, (moved.byteOffset ?? 0) + length)
    assert.equal(b.length, length)
    if (views[moved.bufferView].mode !== 'TRIANGLES') {
      assert(Buffer.from(a).equals(b), 'accessor ' + id)
      exact++
      return
    }
    // The codec may start a triangle at another corner. Order and winding stay.
    const x = new Uint16Array(a.buffer), y = new Uint16Array(b.buffer)
    for (let i = 0; i < x.length; i += 3) {
      const turn = [0, 1, 2].find(r => [0, 1, 2].every(k => x[i + (k + r) % 3] === y[i + k]))
      assert(turn !== undefined, `accessor ${id} triangle ${i / 3}`)
      if (turn) rotated++
      triangles++
    }
  })

  // A clip file holds exactly one clip. Nothing else shares it.
  const owners = new Map<number, string>()
  const own = (id: number | undefined, uri: string) => {
    if (id === undefined) return
    assert((owners.get(id) ?? uri) === uri, 'accessor shared between files')
    owners.set(id, uri)
  }
  for (const { primitives } of before.json.meshes) for (const p of primitives)
    for (const id of [...Object.values(p.attributes), p.indices]) own(id, 'mesh.bin')
  for (const skin of before.json.skins) own(skin.inverseBindMatrices, 'mesh.bin')
  before.json.animations.forEach(({ samplers }, i) => {
    for (const { input, output } of samplers) for (const id of [input, output]) own(id, model.clips[i].file)
  })
  assert.equal(owners.size, before.json.accessors.length)
  owners.forEach((uri, id) => assert.equal(fileOf(id), uri))
  assert.equal(exact + model.counts.primitives * (triangles ? 1 : 0), before.json.accessors.length)
  return { accessors: before.json.accessors.length, byteExact: exact, indexedTriangles: triangles, rotatedTriangles: rotated }
}
