// Regenerate with: bun tests/clips/fixtures/generate.ts
// Project-made, node-only documents. Every byte in their buffers is keyframe data.
const out = `${import.meta.dir}/`
const source = `${import.meta.dir}/../../animation/fixtures/synthetic/`

type Type = 'SCALAR' | 'VEC3' | 'VEC4'
const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }

function pack(uris: string[]) {
  const parts: Uint8Array[][] = uris.map(() => []), bufferViews: object[] = [], accessors: object[] = []
  const size = (buffer: number) => parts[buffer].reduce((sum, p) => sum + p.length, 0)
  function view(buffer: number, data: Float32Array | Int16Array | Uint16Array) {
    const bytes = new Uint8Array(Math.ceil(data.byteLength / 4) * 4)
    bytes.set(new Uint8Array(data.buffer))
    bufferViews.push({ buffer, byteOffset: size(buffer), byteLength: data.byteLength })
    parts[buffer].push(bytes)
    return bufferViews.length - 1
  }
  function add(buffer: number, type: Type, data: number[]) {
    const bounds = type === 'SCALAR' && { min: [Math.fround(Math.min(...data))], max: [Math.fround(Math.max(...data))] }
    return accessors.push({
      bufferView: view(buffer, new Float32Array(data)), componentType: 5126, count: data.length / width[type], type, ...bounds,
    }) - 1
  }
  /** Values of 0 and 1 survive normalized shorts exactly, so float truth still applies. */
  const short = (buffer: number, data: number[]) => accessors.push({
    bufferView: view(buffer, new Int16Array(data.map(v => v * 32767))), componentType: 5122, normalized: true, count: data.length / 4, type: 'VEC4',
  }) - 1
  /** Dense zeros with every nonzero vector stored sparsely. */
  function sparse(buffer: number, data: number[]) {
    const rows = Array.from({ length: data.length / 3 }, (_, i) => data.slice(i * 3, i * 3 + 3))
    const used = rows.flatMap((row, i) => row.some(v => v) ? [i] : [])
    return accessors.push({
      bufferView: view(buffer, new Float32Array(data.length)), componentType: 5126, count: rows.length, type: 'VEC3',
      sparse: {
        count: used.length,
        indices: { bufferView: view(buffer, new Uint16Array(used)), componentType: 5123 },
        values: { bufferView: view(buffer, new Float32Array(used.flatMap(i => rows[i]))) },
      },
    }) - 1
  }
  async function write(name: string, document: object) {
    for (const [i, uri] of uris.entries()) await Bun.write(out + uri, Buffer.concat(parts[i]))
    await save(name, {
      asset: { version: '2.0', generator: 'loader-clip-validation fixture' }, scene: 0, ...document,
      accessors, bufferViews, buffers: uris.map((uri, i) => ({ uri, byteLength: size(i) })),
    })
  }
  return { add, short, sparse, write }
}

async function save(name: string, document: object) {
  const lines = Object.entries(document).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`)
  await Bun.write(out + name, `{\n${lines.join(',\n')}\n}\n`)
}

type Path = 'translation' | 'rotation' | 'scale'
interface Track { node: number; path: Path; input: number; output: number; interpolation?: string }
const animation = (name: string | undefined, tracks: Track[]) => ({
  ...name !== undefined && { name },
  samplers: tracks.map(({ input, output, interpolation }) => ({ input, output, ...interpolation && { interpolation } })),
  channels: tracks.map(({ node, path }, sampler) => ({ sampler, target: { node, path } })),
})

// Half turns. Adjacent keys are exactly 180 degrees apart, except for `Past`, whose
// 190 degrees must be taken the short way round. The encoded twin holds the same motion.
for (const encoded of [false, true]) {
  const name = encoded ? 'turns-encoded' : 'turns', { add, short, sparse, write } = pack([`${name}.bin`])
  const exact = encoded ? short : (b: number, data: number[]) => add(b, 'VEC4', data)
  const vectors = encoded ? sparse : (b: number, data: number[]) => add(b, 'VEC3', data)
  const times = add(0, 'SCALAR', [0, 1, 2.5, 3]), rotation = 'rotation' as const
  const still = [0, 0, 0, 0], past = 95 * Math.PI / 180
  await write(`${name}.gltf`, {
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Root', children: [1, 2, 3, 4, 5] },
      { name: 'Axis' }, { name: 'Mixed' }, { name: 'Step' }, { name: 'Cubic' }, { name: 'Past' },
    ],
    animations: [animation('half-turns', [
      { node: 1, path: rotation, input: times, output: exact(0, [0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, -1, -1, 0, 0, 0]) },
      { node: 2, path: rotation, input: times, output: exact(0, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
      { node: 3, path: rotation, input: times, interpolation: 'STEP', output: exact(0, [0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0]) },
      { node: 4, path: rotation, input: times, interpolation: 'CUBICSPLINE', output: add(0, 'VEC4', [
        ...still, 0, 0, 0, 1, 0.25, 0, 0.5, 0,
        0, 0.25, 0, -0.5, 0, 0, 1, 0, 0, 0.25, 0, -0.5,
        0, 0, -0.5, 0, 0, 0, 0, -1, 0.5, 0, -0.5, 0,
        0, 0, 0, 0.5, 0, 0, -1, 0, ...still,
      ]) },
      { node: 5, path: rotation, input: times, output: add(0, 'VEC4', [
        0, 0, 0, 1, Math.sin(past), 0, 0, Math.cos(past), 0, 0, 0, 1, 0, Math.sin(past), 0, Math.cos(past)]) },
      { node: 1, path: 'translation', input: times, output: vectors(0, [0, 0, 0, 1, 2, 3, 0, 0, 0, -1, 0.5, 0]) },
    ])],
  })
}

// Three nodes are named Tip, in the initial scene and in two branches. Only original IDs
// tell them apart when a branch is parsed on its own. One motion file per owner.
{
  const { add, write } = pack(['motion-base.bin', 'motion-left.bin', 'motion-right.bin'])
  const [base, left, right] = [[0, 0.5, 1.5], [0, 1, 2], [0, 0.75, 1.25]].map((t, buffer) => ({
    buffer, input: add(buffer, 'SCALAR', t), vec3: (data: number[]) => add(buffer, 'VEC3', data),
  }))
  const baseMove: Track = { node: 1, path: 'translation', input: base.input, output: base.vec3([0, 0, 0, 1, 0, 0, 1, 2, 0]) }
  const leftTurn: Track = { node: 3, path: 'rotation', input: left.input, output: add(1, 'VEC4', [0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, -1]) }
  const leftMove: Track = { node: 2, path: 'translation', input: left.input, output: left.vec3([0, 0, 0, 0, 3, 0, 0, 0, 5]) }
  const rightSize: Track = { node: 5, path: 'scale', input: right.input, interpolation: 'STEP', output: right.vec3([1, 1, 1, 2, 2, 2, 1, 3, 1]) }
  const rightMove: Track = { node: 6, path: 'translation', input: right.input, interpolation: 'CUBICSPLINE', output: right.vec3([
    0, 0, 0, 0, 0, 0, 2, 0, 1, 1, 0, 0, 0, 4, 0, 0, -2, 0, 0, 3, 0, -3, 0, 2, 0, 0, 0]) }
  await write('branches.gltf', {
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Root', children: [1, 2, 4] },
      { name: 'Tip' },
      { name: 'Left', children: [3] }, { name: 'Tip', translation: [0, 1, 0] },
      { name: 'Right', children: [5, 6] }, { name: 'Tip', translation: [0, 0, 1] }, {},
    ],
    animations: [
      animation('base', [baseMove]), animation('left', [leftTurn, leftMove]), animation('right', [rightSize, rightMove]),
      animation('all', [baseMove, leftTurn, rightSize, rightMove]),
      animation(undefined, [baseMove]), animation('twin', [baseMove]), animation('twin', [leftTurn]),
    ],
  })
}

// names.gltf with node 5 added to the scene and nothing else changed. The original
// document's `outside` clip has no target to play on, so its times are played here.
{
  const document = await Bun.file(source + 'names.gltf').json() as { scenes: { nodes: number[] }[] }
  document.scenes[0].nodes.push(5)
  await save('names-mounted.gltf', document)
  await Bun.write(out + 'names.bin', Bun.file(source + 'names.bin'))
}
