import assert from 'node:assert/strict'
import type { Sample } from './engine'

// Fixed manifest. In particular the truck defers *no* unique resources.
const cuts: Record<string, [string[], string[]]> = {
  vehicle: [['body.bin'], ['interior.bin','interior.png']],
  CesiumMilkTruck: [['CesiumMilkTruck_data.bin','CesiumMilkTruck.jpg'], []],
  ToyCar: [['ToyCar.bin','ToyCar_basecolor.png','ToyCar_clearcoat.png','ToyCar_emissive.png',
    'ToyCar_normal.png','ToyCar_occlusion_roughness_metallic.png'],
    ['Fabric_baseColor.png','Fabric_normal.png','Fabric_occlusion.png']],
  AntiqueCamera: [['AntiqueCamera.bin','camera_camera_BaseColor.png','camera_camera_Normal.png','camera_camera_Roughness.png'],
    ['camera_tripod_BaseColor.png','camera_tripod_Normal.png','camera_tripod_Roughness.png']],
}

export function verifyTrial(r: Sample) {
  assert.equal(r.acceleration, 'hardware')
  assert(r.frameMs.length >= 6 && r.frameMs.every(t => t > 0))
  assert(r.initial.covered > 100 && r.covered > 100)
  assert(r.initial.triangles > 0 && r.triangles > r.initial.triangles)
  assert(r.activationMs !== null && r.initialMs > 0 && r.activationMs > 0)
  const [common, unique] = cuts[r.model]
  const base = r.mode === 'split' ? ['base.glb'] : ['scene.gltf', ...common, ...(r.mode === 'stock' ? unique : [])]
  const detail = r.mode === 'split' ? ['detail.glb'] : r.mode === 'lazy' ? [...unique] : []
  assert.deepEqual(r.startup.map(t => t.file).sort(), base.sort())
  assert.deepEqual(r.activation.map(t => t.file).sort(), detail.sort())
  for (const t of [...r.startup, ...r.activation]) {
    assert(t.body > 0, JSON.stringify(t))
    assert.equal(t.bytes > 0, r.cache === 'cold', JSON.stringify(t))
  }
}
export function signature(r: Sample) {
  return [r.initial.hash, r.hash, r.initial.covered, r.covered, r.initial.triangles, r.triangles]
}
