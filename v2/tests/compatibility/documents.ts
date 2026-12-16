// Small glTF documents for stock features whose loader code differs between r185 and r187.
// All reuse the vehicle fixture, so Interior stays the optional branch. Nothing is written to disk.
import { join } from 'node:path'

const tests = join(import.meta.dir, '..')
const vehicle = await Bun.file(join(tests, 'fixtures/vehicle/vehicle.gltf')).json()
const basis = await Bun.file(join(tests, 'extensions/fixtures/ktx2/vehicle.gltf')).json()
const ktx2 = await Bun.file(join(tests, 'extensions/fixtures/ktx2/branches/interior/textures/interior.ktx2')).bytes()
const fabric = 1, interior = 2

type Files = Record<string, Uint8Array | string>
function document(source: typeof vehicle, edit: (json: typeof vehicle) => Files | void): Files {
  const json = structuredClone(source), files = edit(json) ?? {}
  return { ...files, 'model.gltf': JSON.stringify(json) }
}

export const documents: Record<string, Files> = {
  // r186 replaces the matrix of a rotated texture transform.
  'uv-rotation': document(vehicle, json => {
    json.extensionsUsed = ['KHR_texture_transform']
    json.materials[fabric].pbrMetallicRoughness.baseColorTexture.extensions =
      { KHR_texture_transform: { rotation: 0.5, offset: [0.1, 0.2], scale: [2, 0.5] } }
  }),
  // r186 stops writing instance attributes to geometry that Seat also uses.
  instancing: document(vehicle, json => {
    json.extensionsUsed = ['EXT_mesh_gpu_instancing']
    const buffer = json.buffers.push({ uri: 'instances.bin', byteLength: 48 }) - 1
    const attribute = (byteOffset: number) => json.accessors.push({
      bufferView: json.bufferViews.push({ buffer, byteOffset, byteLength: 24 }) - 1, componentType: 5126, count: 2, type: 'VEC3',
    }) - 1
    json.nodes[interior].extensions = { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: attribute(0), _TINT: attribute(24) } } }
    return { 'instances.bin': new Uint8Array(new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1]).buffer) }
  }),
  // r186 converts strips inside the shared geometry cache instead of once per mesh.
  strip: document(vehicle, json => {
    for (const mesh of [1, 2]) json.meshes[mesh].primitives[0].mode = 5
  }),
  // r187 adds diffuse roughness and renames the iridescence thickness parameters.
  materials: document(vehicle, json => {
    json.extensionsUsed = ['KHR_materials_iridescence', 'KHR_materials_diffuse_roughness']
    json.materials[fabric].extensions = {
      KHR_materials_iridescence: { iridescenceFactor: 0.5, iridescenceThicknessMinimum: 200, iridescenceThicknessMaximum: 300 },
      KHR_materials_diffuse_roughness: { diffuseRoughnessFactor: 0.7 },
    }
  }),
  // r187 hands an embedded KTX2 image to the decoder directly. Earlier revisions go through a blob URL.
  'embedded-ktx2': document(basis, json => {
    const buffer = json.buffers.push({ uri: 'image.bin', byteLength: ktx2.length }) - 1
    const bufferView = json.bufferViews.push({ buffer, byteOffset: 0, byteLength: ktx2.length }) - 1
    json.images = [{ bufferView, mimeType: 'image/ktx2', name: 'interior' }]
    return { 'image.bin': ktx2 }
  }),
}
