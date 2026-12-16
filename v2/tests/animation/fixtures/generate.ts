// Regenerate with: bun tests/animation/fixtures/generate.ts
const out = `${import.meta.dir}/synthetic/`

type Type = 'SCALAR' | 'VEC3' | 'VEC4' | 'MAT4'
const width = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }
const round = (v: number) => Math.fround(v)

/** Accessors with one tightly packed view each, in one or more buffers. */
function pack(uris: string[]) {
  const parts: Uint8Array[][] = uris.map(() => []), bufferViews: object[] = [], accessors: object[] = []
  const size = (buffer: number) => parts[buffer].reduce((sum, p) => sum + p.length, 0)
  function add(buffer: number, type: Type, data: number[], { index = false, bounds = false, target = 0 } = {}) {
    const bytes = new Uint8Array(index ? new Uint16Array([...data, ...(data.length % 2 ? [0] : [])]).buffer : new Float32Array(data).buffer)
    const n = width[type], column = (i: number) => data.filter((_, j) => j % n === i).map(round)
    bufferViews.push({ buffer, byteOffset: size(buffer), byteLength: data.length * (index ? 2 : 4), ...target && { target } })
    parts[buffer].push(bytes)
    const range = bounds && {
      min: Array.from({ length: n }, (_, i) => Math.min(...column(i))),
      max: Array.from({ length: n }, (_, i) => Math.max(...column(i))),
    }
    return accessors.push({
      bufferView: bufferViews.length - 1, componentType: index ? 5123 : 5126, count: data.length / n, type, ...range,
    }) - 1
  }
  async function write(name: string, document: object) {
    for (const [i, uri] of uris.entries()) await Bun.write(out + uri, Buffer.concat(parts[i]))
    const gltf = {
      asset: { version: '2.0', generator: 'loader-animation fixture' }, scene: 0, ...document,
      accessors, bufferViews, buffers: uris.map((uri, i) => ({ uri, byteLength: size(i) })),
    }
    const lines = Object.entries(gltf).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`)
    await Bun.write(out + name, `{\n${lines.join(',\n')}\n}\n`)
  }
  return { add, write }
}

const spin = (turns: number[], axis: 1 | 2) => turns.flatMap(t => {
  const q = [0, 0, 0, Math.cos(t * Math.PI)]
  q[axis] = Math.sin(t * Math.PI)
  return q
})

// Four nodes take distinct paths, so any wrong name resolution moves a visible distance.
{
  const { add, write } = pack(['names.bin'])
  const input = add(0, 'SCALAR', [0, 0.5, 1.25], { bounds: true })
  const path = (x: number, y: number, z: number) => add(0, 'VEC3', [0, 0, 0, x, y, z, 2 * x, 3 * y, 4 * z])
  const samplers = [path(1, 0, 0), path(0, 1, 0), path(0, 0, 1), path(1, 1, 1)].map(output => ({ input, output }))
  const channel = (sampler: number, node?: number) =>
    ({ sampler, target: { ...node !== undefined && { node }, path: 'translation' } })
  await write('names.gltf', {
    scenes: [{ nodes: [0] }], // Node 5 is in the document but in no scene.
    nodes: [
      { name: 'Root', children: [1, 2, 3, 4] },
      { name: 'Arm' }, { name: 'Arm' }, { name: 'Arm_1' }, {},
      { name: 'Elsewhere' },
    ],
    animations: [
      { name: 'duplicates', samplers, channels: [channel(0, 1), channel(1, 2), channel(3, 4)] },
      { name: 'targetless', samplers, channels: [channel(0, 1), channel(1)] },
      { name: 'outside', samplers, channels: [channel(0, 1), channel(1, 5)] },
      { name: 'collision', samplers, channels: [channel(0, 1), channel(1, 2), channel(2, 3), channel(3, 4)] },
    ],
  })
}

// One document stored twice: keyframes beside the geometry, then in their own file.
for (const [name, uris] of [['rig-shared', ['rig.bin']], ['rig-separate', ['rig-mesh.bin', 'rig-motion.bin']]] as const) {
  const { add, write } = pack([...uris]), motion = uris.length - 1
  const strip = (x: number) => [0, 0.5, 1, 1.5, 2].flatMap(y => [x, y, 0, x + 0.2, y, 0])
  const position = (data: number[]) => add(0, 'VEC3', data, { bounds: true, target: 34962 })
  const indices = add(0, 'SCALAR', [0, 1, 2, 3].flatMap(i => [0, 1, 2, 1, 3, 2].map(v => v + i * 2)), { index: true, target: 34963 })
  const joints = add(0, 'VEC4', [0, 1, 1, 1, 1].flatMap(tip => [0, tip, 0, 0, 0, tip, 0, 0]), { index: true, target: 34962 })
  const weights = add(0, 'VEC4', [0, 0.25, 0.5, 0.75, 1].flatMap(w => [1 - w, w, 0, 0, 1 - w, w, 0, 0]), { target: 34962 })
  const inverse = (y: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1]
  const inverseBindMatrices = add(0, 'MAT4', [...inverse(0), ...inverse(-1)])
  const left = position(strip(-0.5)), right = position(strip(0.5)), face = position([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const targets = [[0, 0, 0, 0.5, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0.5, 0.25]].map(data => ({ POSITION: position(data) }))
  const skinned = (POSITION: number) => ({ attributes: { POSITION, JOINTS_0: joints, WEIGHTS_0: weights }, indices })

  const track = (type: Type, times: number[], values: number[], interpolation = 'LINEAR') =>
    ({ input: add(motion, 'SCALAR', times, { bounds: true }), output: add(motion, type, values), interpolation })
  const bend = {
    samplers: [track('VEC4', [0, 0.5, 1.5], spin([0, 0.125, -0.0625], 2)), track('VEC3', [0, 1.5], [0, 0, 0, 0.25, 0, 0.5])],
    channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }, { sampler: 1, target: { node: 1, path: 'translation' } }],
  }
  const smile = {
    samplers: [track('SCALAR', [0, 0.75, 2], [0, 0.25, 1, 0.5, 0.2, 0.8])],
    channels: [{ sampler: 0, target: { node: 5, path: 'weights' } }],
  }
  const wave = { // Nonzero tangents, so cubic differs from linear between keys.
    samplers: [track('VEC4', [0, 1, 2], [
      0, 0, 0, 0, 0, 0, 0, 1, 0, 0.6, 0, 0,
      0, 0.4, 0, 0, ...spin([0.1], 1), 0, 0.4, 0, 0,
      0, -0.5, 0, 0, ...spin([0.2], 1), 0, 0, 0, 0,
    ], 'CUBICSPLINE'), track('SCALAR', [0, 1, 2], [
      0, 0, 0, 0.25, 1, 0, 0, 0.5, 1, 0, 0.5, -1, 0, 0, 0.1, 0.9, 0, 0,
    ], 'CUBICSPLINE')],
    channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }, { sampler: 1, target: { node: 5, path: 'weights' } }],
  }
  await write(name + '.gltf', {
    scenes: [{ nodes: [0, 3, 4, 5] }],
    nodes: [
      { name: 'Rig', children: [1] },
      { name: 'Hip', children: [2] },
      { name: 'Tip', translation: [0, 1, 0] },
      { name: 'Left', mesh: 0, skin: 0 },
      { name: 'Right', mesh: 1, skin: 0 },
      { name: 'Face', mesh: 2, translation: [2, 0, 0] },
    ],
    skins: [{ name: 'Spine', joints: [1, 2], inverseBindMatrices }],
    materials: [{ name: 'Skin' }, { name: 'Paint' }],
    meshes: [
      { name: 'LeftMesh', primitives: [skinned(left)] },
      { name: 'RightMesh', primitives: [skinned(right)] },
      { name: 'FaceMesh', weights: [0, 0.25], primitives: [0, 1].map(material => ({ attributes: { POSITION: face }, targets, material })) },
    ],
    animations: [{ name: 'bend', ...bend }, { name: 'smile', ...smile }, { name: 'wave', ...wave }],
  })
}
