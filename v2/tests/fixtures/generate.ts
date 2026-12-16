// Regenerate with: bun tests/fixtures/generate.ts
import { deflateSync } from 'node:zlib'

const out = `${import.meta.dir}/vehicle/`
const align = (bytes: Uint8Array, pad = 0) => {
  const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4).fill(pad)
  padded.set(bytes)
  return padded
}
const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts))

/** A box as POSITION, NORMAL, TEXCOORD_0 and indices, tightly packed in that order. */
function box(x: number, y: number, z: number) {
  const position: number[] = [], normal: number[] = [], uv: number[] = [], index: number[] = []
  for (let axis = 0; axis < 3; axis++) for (const side of [-1, 1]) {
    const first = position.length / 3
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const corner = [0, 0, 0], n = [0, 0, 0]
      n[axis] = corner[axis] = side
      corner[(axis + 1) % 3] = (u * 2 - 1) * side
      corner[(axis + 2) % 3] = v * 2 - 1
      position.push(corner[0] * x, corner[1] * y, corner[2] * z)
      normal.push(...n)
      uv.push(u, v)
    }
    index.push(...[0, 1, 2, 0, 2, 3].map(i => first + i))
  }
  return join(...[new Float32Array(position), new Float32Array(normal), new Float32Array(uv), new Uint16Array(index)]
    .map(a => new Uint8Array(a.buffer)))
}

/** 64 x 64 RGB checkerboard. */
function png() {
  const size = 64, rows = Buffer.alloc(size * (1 + size * 3))
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++)
    rows.set((x >> 3) + (y >> 3) & 1 ? [240, 180, 40] : [30, 60, 160], y * (1 + size * 3) + 1 + x * 3)
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), crc = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    crc.writeUInt32BE(Bun.hash.crc32(body))
    return Buffer.concat([head, body, crc])
  }
  const header = Buffer.from([0, 0, 0, size, 0, 0, 0, size, 8, 2, 0, 0, 0])
  return join(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array()))
}

const half = { body: [1, 0.35, 0.5], interior: [0.45, 0.3, 0.3] } as const
const body = box(...half.body), interior = box(...half.interior), image = png()
const views = (buffer: number) => [[0, 288], [288, 288], [576, 192], [768, 72]].map(([byteOffset, byteLength], i) =>
  ({ buffer, byteOffset, byteLength, target: i === 3 ? 34963 : 34962 }))
const accessors = (first: number, size: readonly number[]) => [
  { bufferView: first, componentType: 5126, count: 24, type: 'VEC3', min: size.map(n => Math.fround(-n)), max: size.map(Math.fround) },
  { bufferView: first + 1, componentType: 5126, count: 24, type: 'VEC3' },
  { bufferView: first + 2, componentType: 5126, count: 24, type: 'VEC2' },
  { bufferView: first + 3, componentType: 5123, count: 36, type: 'SCALAR' },
]
const primitive = (first: number, material: number) =>
  ({ attributes: { POSITION: first, NORMAL: first + 1, TEXCOORD_0: first + 2 }, indices: first + 3, material })

const gltf = {
  asset: { version: '2.0', generator: 'loader-evidence fixture' },
  scene: 0,
  scenes: [{ name: 'Garage', nodes: [0] }],
  nodes: [
    { name: 'Vehicle', children: [1, 2], translation: [0.2, -0.1, 0.1], rotation: [0, 0.25881904, 0, 0.96592583], scale: [1.2, 1.2, 1.2] },
    { name: 'Body', mesh: 0 },
    { name: 'Interior', mesh: 1, children: [3], translation: [-0.2, 0.6, 0], rotation: [0, 0.38268343, 0, 0.92387953] },
    { name: 'Seat', mesh: 2, translation: [0.8, 0, 0], scale: [0.5, 0.5, 0.5] },
  ],
  meshes: [
    { name: 'BodyMesh', primitives: [primitive(0, 0)] },
    { name: 'InteriorMesh', primitives: [primitive(4, 1)] },
    { name: 'SeatMesh', primitives: [primitive(4, 1)] },
  ],
  materials: [
    { name: 'Paint', pbrMetallicRoughness: { baseColorFactor: [0.7, 0.05, 0.05, 1], metallicFactor: 0, roughnessFactor: 0.6 } },
    { name: 'Fabric', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.9 } },
  ],
  textures: [{ sampler: 0, source: 0 }],
  samplers: [{ magFilter: 9729, minFilter: 9987 }],
  accessors: [...accessors(0, half.body), ...accessors(4, half.interior)],
}

await Bun.write(out + 'body.bin', body)
await Bun.write(out + 'interior.bin', interior)
await Bun.write(out + 'interior.png', image)
await Bun.write(out + 'vehicle.gltf', JSON.stringify({
  ...gltf,
  images: [{ uri: 'interior.png', mimeType: 'image/png', name: 'interior' }],
  bufferViews: [...views(0), ...views(1)],
  buffers: [{ uri: 'body.bin', byteLength: body.length }, { uri: 'interior.bin', byteLength: interior.length }],
}, null, 2) + '\n')

// The same document with every resource in the single GLB chunk.
const binary = align(join(body, interior, image)), imageOffset = body.length + interior.length
const json = align(new TextEncoder().encode(JSON.stringify({
  ...gltf,
  images: [{ bufferView: 8, mimeType: 'image/png', name: 'interior' }],
  bufferViews: [
    ...views(0),
    ...views(0).map(view => ({ ...view, byteOffset: view.byteOffset + body.length })),
    { buffer: 0, byteOffset: imageOffset, byteLength: image.length },
  ],
  buffers: [{ byteLength: binary.length }],
})), 0x20)
const u32 = (...values: number[]) => new Uint8Array(new Uint32Array(values).buffer)
await Bun.write(out + 'vehicle.glb', join(
  u32(0x46546c67, 2, 28 + json.length + binary.length),
  u32(json.length, 0x4e4f534a), json,
  u32(binary.length, 0x004e4942), binary,
))
