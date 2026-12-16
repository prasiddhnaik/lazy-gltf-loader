// Measure from open to the first animation frame that renders the initial
// selection with its geometry and maps ready. Activation ends on the first
// rendered frame showing the requested selection under the same camera/light.
export const banzi = {
  url: '/examples/banzi2/banzi2.gltf',
  initial: 'FENDI_PAIZI',
  optional: 'FENDI_PAIZI.001',
  startup: ['banzi2.bin', 'morenhuang_banzi-1.jpg'],
  delayed: ['lanse_banzi-1.jpg'],
} as const

export const vehicle = {
  url: '/fixtures/vehicle/vehicle.gltf',
  glb: '/fixtures/vehicle/vehicle.glb',
  initial: 'Body',
  optional: 'Interior',
  parent: 'Vehicle',
  startup: ['body.bin'],
  delayed: ['interior.bin', 'interior.png'],
} as const
