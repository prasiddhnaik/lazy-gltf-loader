export const rigs = [
  ['fox', 'Fox · packed', 'Fox/Fox', 1, 3],
  ['individual', 'Fox · file per clip', 'Fox/split', 1, 3],
  ['library', 'Fox · 96 playback-rate variants', 'Fox/library', 73, 96],
  ['robot', 'BrainStem · 59 primitives', 'BrainStem/BrainStem', 0, 1],
] as const
export const models = rigs.map(([id, label, path, selected, clips]) =>
  ({ id, label, url: '/validation/' + path + '.gltf', selected, clips, optional: '' }))
