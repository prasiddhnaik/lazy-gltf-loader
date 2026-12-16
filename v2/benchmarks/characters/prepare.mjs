// Run from v2: bun benchmarks/characters/prepare.mjs
// Repack the pinned Khronos rigs into lossless EXT_meshopt_compression. The
// accessor, node, channel and skin indices never change. Only storage does.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { validateBytes } from 'gltf-validator'
import { MeshoptEncoder } from 'meshoptimizer/encoder'
import { devDependencies } from '../../package.json'
import { hashes, revision } from '../validation/sources.json'
// Hash-verifies the sources, and downloads only what is missing.
import '../validation/prepare.mjs'

const source = 'output/validation/', out = 'output/characters/'
const extension = 'EXT_meshopt_compression'
const digest = data => new Bun.CryptoHasher('sha256').update(data).digest('hex')
const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }, widths = { 5123: 2, 5126: 4 }
await MeshoptEncoder.ready

async function read(path) {
  const bytes = await Bun.file(source + path).bytes()
  assert.equal(digest(bytes), hashes[path], path)
  return bytes
}

function encodeTexture(input, output) {
  const packages = createRequire(import.meta.url)
  const folder = dirname(packages.resolve('@gpu-tex-enc/basis/package.json'))
  const tool = join(folder, 'bin', process.platform + '-' + process.arch, 'basisu' + (process.platform === 'win32' ? '.exe' : ''))
  // One thread keeps the output identical between runs.
  const run = Bun.spawnSync([tool, '-ktx2', '-mipmap', '-no_multithreading', '-uastc', '-output_file', output, input])
  assert.equal(run.exitCode, 0, run.stdout.toString() + run.stderr.toString())
}

async function character(id, folder, binary, { names, optional, texture }) {
  const dir = out + id + '/'
  await mkdir(dir, { recursive: true })
  const sourceFiles = Object.keys(hashes).filter(path => path.startsWith(folder + '/'))
  const raw = await read(folder + '/' + binary)
  const original = JSON.parse(new TextDecoder().decode(await read(folder + '/' + folder + '.gltf')))
  const json = structuredClone(original)
  const files = {}
  for (const { node, name } of names) {
    assert.equal(json.nodes[node].name, undefined)
    json.nodes[node].name = name
  }
  json.extensionsUsed = json.extensionsRequired = [extension]
  // The uncompressed layout has no file. It must never be requested.
  const fallback = { byteLength: 0, extensions: { [extension]: { fallback: true } } }
  json.buffers = [fallback]
  json.bufferViews = []

  async function add(uri, role, encoding, bytes, rawBytes) {
    await Bun.write(dir + uri, bytes)
    files[uri] = { role, encoding, bytes: bytes.length, rawBytes, sha256: digest(bytes) }
  }

  /** One compressed view per attribute kind, in original accessor order. */
  async function pack(uri, role, groups) {
    const chunks = [], buffer = json.buffers.push({ uri, byteLength: 0 }) - 1
    let end = 0, total = 0
    for (const { ids, mode = 'ATTRIBUTES', target } of groups) {
      const stride = new Set(ids.map(i => components[original.accessors[i].type] * widths[original.accessors[i].componentType]))
      assert.equal(stride.size, 1)
      const [byteStride] = stride, parts = []
      let byteLength = 0
      for (const i of ids) {
        const accessor = original.accessors[i], view = original.bufferViews[accessor.bufferView]
        assert(!accessor.sparse && (view.byteStride ?? byteStride) === byteStride)
        assert.equal(json.accessors[i].bufferView, accessor.bufferView, 'accessor ' + i + ' packed twice')
        const start = view.byteOffset + (accessor.byteOffset ?? 0)
        parts.push(raw.subarray(start, start + accessor.count * byteStride))
        json.accessors[i].bufferView = 'packed:' + json.bufferViews.length
        json.accessors[i].byteOffset = byteLength
        byteLength += accessor.count * byteStride
      }
      const count = byteLength / byteStride
      const bytes = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(Buffer.concat(parts)), count, byteStride, mode, 0)
      const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4)
      padded.set(bytes)
      chunks.push(padded)
      fallback.byteLength = Math.ceil(fallback.byteLength / 4) * 4
      json.bufferViews.push({
        buffer: 0, byteOffset: fallback.byteLength, byteLength, target,
        // Only vertex attributes may declare a stride in the parent view.
        ...(target === 34962 ? { byteStride } : {}),
        extensions: { [extension]: { buffer, byteOffset: end, byteLength: bytes.length, byteStride, count, mode } },
      })
      fallback.byteLength += byteLength
      end += padded.length
      total += byteLength
    }
    json.buffers[buffer].byteLength = end
    await add(uri, role, extension, new Uint8Array(Buffer.concat(chunks)), total)
  }

  const primitives = original.meshes.flatMap(mesh => mesh.primitives)
  const attributes = [...new Set(primitives.flatMap(p => Object.keys(p.attributes)))]
  const indices = primitives.flatMap(p => p.indices ?? [])
  assert(primitives.every(p => (p.mode ?? 4) === 4 && !p.targets) && original.skins.length === 1)
  assert(indices.every(i => original.accessors[i].count % 3 === 0))
  await pack('mesh.bin', 'geometry', [
    ...attributes.map(name => ({ ids: primitives.flatMap(p => p.attributes[name] ?? []), target: 34962 })),
    ...(indices.length ? [{ ids: indices, mode: 'TRIANGLES', target: 34963 }] : []),
    { ids: [original.skins[0].inverseBindMatrices] },
  ])

  const clips = []
  for (const [index, { name, samplers, channels }] of original.animations.entries()) {
    const file = name ? name.toLowerCase() + '.bin' : 'motion.bin'
    const inputs = [...new Set(samplers.map(s => s.input))], outputs = samplers.map(s => s.output)
    const kinds = ['VEC3', 'VEC4'].map(type => ({ ids: outputs.filter(i => original.accessors[i].type === type) }))
    await pack(file, 'motion', [{ ids: inputs }, ...kinds.filter(({ ids }) => ids.length)])
    clips.push({
      index, name: name ?? 'animation_' + index, file, channels: channels.length,
      duration: Math.max(...inputs.map(i => original.accessors[i].max[0])),
      keyframes: samplers.reduce((sum, s) => sum + original.accessors[s.input].count, 0),
    })
  }
  for (const accessor of json.accessors) {
    assert.match(String(accessor.bufferView), /^packed:/)
    accessor.bufferView = Number(accessor.bufferView.slice(7))
  }

  if (texture) {
    await read(folder + '/' + texture)
    encodeTexture(source + folder + '/' + texture, dir + 'texture.ktx2')
    await add('texture.ktx2', 'texture', 'KHR_texture_basisu UASTC', await Bun.file(dir + 'texture.ktx2').bytes(), 1024 * 1024 * 4)
    json.extensionsUsed.push('KHR_texture_basisu')
    json.images = [{ uri: 'texture.ktx2', mimeType: 'image/ktx2' }]
    json.textures = original.textures.map(({ source, ...rest }) => ({ ...rest, extensions: { KHR_texture_basisu: { source } } }))
  }

  // JSON.stringify would silently turn the negative zeros in rotations into 0.
  const text = JSON.stringify(json, (_, value) => Object.is(value, -0) ? JSON.rawJSON('-0.0') : value)
  const bytes = new TextEncoder().encode(text)
  await add(id + '.gltf', 'document', 'none', bytes)
  const requested = []
  const { issues } = await validateBytes(bytes, { externalResourceFunction: uri => {
    requested.push(uri)
    return Bun.file(dir + uri).bytes()
  } })
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)))
  const count = i => original.accessors[i].count
  const sum = values => values.reduce((a, b) => a + b, 0)
  const vertices = sum(primitives.map(p => count(p.attributes.POSITION)))
  console.log(id, issues.numWarnings, 'validator warnings', Object.entries(files).map(([uri, f]) => uri + ' ' + f.bytes + (f.rawBytes ? '/' + f.rawBytes : '')).join(', '))
  return {
    url: '/characters/' + id + '/' + id + '.gltf',
    original: {
      url: '/validation/' + folder + '/' + folder + '.gltf',
      bytes: sum(sourceFiles.map(path => Bun.file(source + path).size)),
      files: Object.fromEntries(sourceFiles.map(path => [path, hashes[path]])),
    },
    names, decoders: texture ? ['meshopt', 'ktx2'] : ['meshopt'],
    optional: optional.map(choice => ({ ...choice, files: Object.keys(files).filter(uri => ['geometry', 'texture'].includes(files[uri].role)) })),
    clips,
    counts: {
      nodes: original.nodes.length, joints: original.skins[0].joints.length, primitives: primitives.length, vertices,
      triangles: sum(primitives.map(p => count(p.indices ?? p.attributes.POSITION))) / 3,
      materials: original.materials.length, accessors: original.accessors.length,
    },
    files,
  }
}

const models = {
  fox: await character('fox', 'Fox', 'Fox.bin', {
    names: [], texture: 'Texture.png',
    optional: [{ name: 'fox', node: 1, joints: 'initial' }],
  }),
  // The source has no node names. These two make its parts selectable.
  brainstem: await character('brainstem', 'BrainStem', 'BrainStem0.bin', {
    names: [{ node: 0, name: 'BrainStem' }, { node: 1, name: 'Body' }],
    optional: [{ name: 'Body', node: 1, joints: 'initial' }, { name: 'BrainStem', node: 0, joints: 'subtree' }],
  }),
}
await Bun.write(out + 'manifest.json', JSON.stringify({
  schema: 1, revision,
  encoders: Object.fromEntries(['meshoptimizer', '@gpu-tex-enc/basis'].map(name => [name, devDependencies[name]])),
  models,
}, null, 2) + '\n')
