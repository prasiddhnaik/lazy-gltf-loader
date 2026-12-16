export const examples = [
  ['split', 'Rig · one file per clip', '/motion/fixtures/rig-split.gltf', 2],
  ['motion', 'Rig · one motion file', '/animation/fixtures/synthetic/rig-separate.gltf', 2],
  ['shared', 'Rig · packed with mesh', '/animation/fixtures/synthetic/rig-shared.gltf', 2],
  ['banzi2', 'Two paddles · shared binary', '/examples/banzi2/banzi2.gltf', 0],
  ['rotation', 'Khronos · cubic rotation', '/animation/fixtures/khronos/Animation_Node_05.gltf', 0],
] as const
export const models = examples.map(([id, label, url, selected]) => ({ id, label, url, selected, optional: '' }))
