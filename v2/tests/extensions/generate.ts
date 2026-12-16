// Regenerate with: bun tests/extensions/generate.ts
// Compresses tests/fixtures/vehicle with the pinned encoders. Every optional
// resource has its own file, so a request for it proves that Interior loaded.
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { MeshoptEncoder } from 'meshoptimizer/encoder'

const packages = createRequire(import.meta.url)
const source = join(import.meta.dir, '../fixtures/vehicle'), out = join(import.meta.dir, 'fixtures')
const base = await Bun.file(join(source, 'vehicle.gltf')).json()
const raw = { body: await Bun.file(join(source, 'body.bin')).bytes(), interior: await Bun.file(join(source, 'interior.bin')).bytes() }
type Part = keyof typeof raw
const first = { body: 0, interior: 4 } as const

const draco = await packages('draco3dgltf').createEncoderModule()
await MeshoptEncoder.ready

/** One Draco mesh with POSITION, NORMAL and TEXCOORD_0 as attributes 0, 1 and 2. */
function encodeDraco(bytes: Uint8Array) {
  const floats = new Float32Array(bytes.slice(0, 768).buffer), indices = new Uint16Array(bytes.slice(768).buffer)
  const builder = new draco.MeshBuilder(), mesh = new draco.Mesh(), encoder = new draco.ExpertEncoder(mesh)
  builder.AddFloatAttribute(mesh, draco.POSITION, 24, 3, floats.subarray(0, 72))
  builder.AddFloatAttribute(mesh, draco.NORMAL, 24, 3, floats.subarray(72, 144))
  builder.AddFloatAttribute(mesh, draco.TEX_COORD, 24, 2, floats.subarray(144, 192))
  for (const [id, bits] of [14, 10, 12].entries()) encoder.SetAttributeQuantization(id, bits)
  builder.AddFacesToMesh(mesh, 12, indices)
  encoder.SetSpeedOptions(5, 5)
  encoder.SetTrackEncodedProperties(true)
  encoder.SetEncodingMethod(draco.MESH_EDGEBREAKER_ENCODING)
  const data = new draco.DracoInt8Array(), length = encoder.EncodeToDracoBuffer(true, data)
  if (length <= 0 || encoder.GetNumberOfEncodedPoints() !== 24 || encoder.GetNumberOfEncodedFaces() !== 12)
    throw new Error('Draco changed the vertex or face count')
  return Uint8Array.from({ length }, (_, i) => data.GetValue(i))
}

async function encodeKTX2(file: string, flags: string[]) {
  const folder = dirname(packages.resolve('@gpu-tex-enc/basis/package.json'))
  const tool = join(folder, 'bin', `${process.platform}-${process.arch}`, 'basisu' + (process.platform === 'win32' ? '.exe' : ''))
  await mkdir(dirname(file), { recursive: true })
  // One thread keeps the output identical between runs.
  const run = Bun.spawnSync([tool, '-ktx2', '-mipmap', '-no_multithreading', ...flags, '-output_file', file, join(source, 'interior.png')])
  if (run.exitCode) throw new Error(run.stdout.toString() + run.stderr.toString())
}

interface View { buffer: number; byteOffset: number; byteLength: number; [key: string]: unknown }
interface Resource { uri: string; encoding: string; branch: 'Body' | 'Interior'; bytes: number; rawBytes: number; sha256: string }

function variant(name: string, used: string[]) {
  const json = structuredClone(base)
  Object.assign(json.asset, { generator: 'loader-extensions fixture' })
  Object.assign(json, { extensionsUsed: used, extensionsRequired: used, buffers: [], bufferViews: [] })
  const buffers: { uri?: string; byteLength: number; extensions?: object }[] = json.buffers
  const views: View[] = json.bufferViews
  const files = new Map<string, Uint8Array>(), resources: Omit<Resource, 'bytes' | 'sha256'>[] = []
  let fallback: { byteLength: number } | undefined

  function file(uri: string, bytes: Uint8Array, encoding: string, part: Part) {
    files.set(uri, bytes)
    resources.push({ uri, encoding, branch: part === 'body' ? 'Body' : 'Interior', rawBytes: raw[part].length })
    return buffers.push({ uri, byteLength: bytes.length }) - 1
  }

  /** Copy the original bytes and views. Unchanged accessors point at them. */
  function plain(part: Part, uri: string) {
    const buffer = file(uri, raw[part], 'none', part)
    for (let i = first[part]; i < first[part] + 4; i++)
      json.accessors[i].bufferView = views.push({ ...base.bufferViews[i], buffer }) - 1
  }

  /** Lossless EXT_meshopt_compression, one compressed view per attribute. */
  function meshopt(part: Part, uri: string, accessors: number = first[part]) {
    const chunks: Uint8Array[] = [], defs = []
    let end = 0
    for (let i = 0; i < 4; i++) {
      const { byteOffset, byteLength, target } = base.bufferViews[first[part] + i]
      const count = i === 3 ? 36 : 24, byteStride = byteLength / count, mode = i === 3 ? 'TRIANGLES' : 'ATTRIBUTES'
      const bytes = MeshoptEncoder.encodeGltfBuffer(raw[part].subarray(byteOffset, byteOffset + byteLength), count, byteStride, mode)
      const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4)
      padded.set(bytes)
      chunks.push(padded)
      defs.push({ byteOffset: end, byteLength: bytes.length, byteStride, count, mode, target })
      end += padded.length
    }
    const buffer = file(uri, new Uint8Array(Buffer.concat(chunks)), 'EXT_meshopt_compression', part)
    if (!fallback) {
      // Encoders write this placeholder without a URI. It must never be requested.
      fallback = { byteLength: 0 }
      buffers.push(Object.assign(fallback, { extensions: { EXT_meshopt_compression: { fallback: true } } }))
    }
    const placeholder = buffers.indexOf(fallback)
    defs.forEach(({ target, ...def }, i) => {
      const byteLength = def.count * def.byteStride
      json.accessors[accessors + i].bufferView = views.push({
        buffer: placeholder, byteOffset: fallback!.byteLength, byteLength, target,
        extensions: { EXT_meshopt_compression: { buffer, ...def } },
      }) - 1
      fallback!.byteLength += byteLength
    })
  }

  function dracoPart(part: Part, uri: string, meshes: number[]) {
    const bytes = encodeDraco(raw[part]), buffer = file(uri, bytes, 'KHR_draco_mesh_compression', part)
    const bufferView = views.push({ buffer, byteOffset: 0, byteLength: bytes.length }) - 1
    for (let i = first[part]; i < first[part] + 4; i++) delete json.accessors[i].bufferView
    for (const mesh of meshes) json.meshes[mesh].primitives[0].extensions = {
      KHR_draco_mesh_compression: { bufferView, attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 } },
    }
  }

  async function png(uri: string) {
    const bytes = await Bun.file(join(source, 'interior.png')).bytes()
    files.set(uri, bytes)
    json.images[0].uri = uri
    resources.push({ uri, encoding: 'none', branch: 'Interior', rawBytes: bytes.length })
  }

  async function ktx2(uri: string, mode: 'ETC1S' | 'UASTC', flags: string[]) {
    await encodeKTX2(join(out, name, uri), flags)
    files.set(uri, await Bun.file(join(out, name, uri)).bytes())
    json.images = [{ uri, mimeType: 'image/ktx2', name: 'interior' }]
    json.textures = [{ sampler: 0, extensions: { KHR_texture_basisu: { source: 0 } } }]
    resources.push({ uri, encoding: `KHR_texture_basisu ${mode}`, branch: 'Interior', rawBytes: 64 * 64 * 4 })
  }

  async function write() {
    for (const [uri, bytes] of files) await Bun.write(join(out, name, uri), bytes)
    await Bun.write(join(out, name, 'vehicle.gltf'), JSON.stringify(json, null, 2) + '\n')
    return {
      url: `/extensions/fixtures/${name}/vehicle.gltf`,
      extensions: used,
      resources: resources.map((r): Resource => {
        const bytes = files.get(r.uri)!
        return { ...r, bytes: bytes.length, sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex') }
      }),
    }
  }
  return { json, plain, meshopt, draco: dracoPart, png, ktx2, write }
}

const interior = 'branches/interior/'
const dracoOnly = variant('draco', ['KHR_draco_mesh_compression'])
dracoOnly.draco('body', 'geometry/body.drc', [0])
dracoOnly.draco('interior', interior + 'interior.drc', [1, 2])
await dracoOnly.png(interior + 'textures/interior.png')

const meshoptOnly = variant('meshopt', ['EXT_meshopt_compression'])
meshoptOnly.plain('body', 'geometry/body.bin')
meshoptOnly.meshopt('interior', interior + 'interior.bin')
await meshoptOnly.png(interior + 'textures/interior.png')

const ktx2Only = variant('ktx2', ['KHR_texture_basisu'])
ktx2Only.plain('body', 'geometry/body.bin')
ktx2Only.plain('interior', interior + 'interior.bin')
await ktx2Only.ktx2(interior + 'textures/interior.ktx2', 'ETC1S', ['-q', '255'])

// Seat gets its own meshopt copy, so one branch needs all three decoders.
const combined = variant('combined', ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu'])
combined.json.accessors.push(...structuredClone(base.accessors.slice(4)))
combined.json.meshes[2].primitives[0] = { attributes: { POSITION: 8, NORMAL: 9, TEXCOORD_0: 10 }, indices: 11, material: 1 }
combined.meshopt('body', 'geometry/body.bin')
combined.draco('interior', interior + 'interior.drc', [1])
combined.meshopt('interior', interior + 'seat/seat.bin', 8)
await combined.ktx2(interior + 'textures/interior.ktx2', 'UASTC', ['-uastc'])

const { devDependencies } = await Bun.file(join(import.meta.dir, '../../package.json')).json()
await Bun.write(join(import.meta.dir, 'resources.json'), JSON.stringify({
  source: '/fixtures/vehicle/vehicle.gltf',
  encoders: Object.fromEntries(['draco3dgltf', 'meshoptimizer', '@gpu-tex-enc/basis'].map(name => [name, devDependencies[name]])),
  variants: {
    draco: await dracoOnly.write(), meshopt: await meshoptOnly.write(),
    ktx2: await ktx2Only.write(), combined: await combined.write(),
  },
}, null, 2) + '\n')
