import assert from 'node:assert/strict'
import { validateBytes } from 'gltf-validator'
import { revision, hashes } from './sources.json'

// Only the manifest and measurements belong in Git. The local files come
// from the same Khronos revision as the Stage 2.5 scene controls.
const dir = 'output/validation/'
const digest = data => new Bun.CryptoHasher('sha256').update(data).digest('hex')
for (const [path, expected] of Object.entries(hashes)) {
  const file = Bun.file(dir + path)
  if (await file.exists() && digest(await file.bytes()) === expected) continue
  const [name, asset] = path.split('/')
  const url = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/' + revision + '/Models/' + name + '/glTF/' + asset
  const response = await fetch(url)
  assert(response.ok, path + ' ' + response.status)
  const bytes = await response.bytes()
  assert.equal(digest(bytes), expected, path)
  await Bun.write(file, bytes)
}

// This repackager intentionally knows the pinned Fox layout. Split the
// animation accessors out of the three shared views without changing channels.
const fox = await Bun.file(dir + 'Fox/Fox.gltf').json()
const packed = await Bun.file(dir + 'Fox/Fox.bin').bytes()
const cut = fox.bufferViews[4].byteOffset
await Bun.write(dir + 'Fox/mesh.bin', packed.slice(0, cut))
for (const repeats of [1, 32]) {
  const doc = structuredClone(fox)
  doc.accessors.length = 5
  doc.bufferViews.length = 4
  doc.buffers = [{ uri: 'mesh.bin', byteLength: cut }]
  doc.animations = []
  for (let repeat = 0; repeat < repeats; repeat++) for (const original of fox.animations) {
    const clip = structuredClone(original)
    const factor = 1 + repeat / 32
    if (repeats > 1) clip.name += '-' + repeat
    const uri = original.name + '-' + repeat + '.bin'
    const chunks = [], ids = new Map()
    let byteOffset = 0
    for (const s of clip.samplers) for (const key of ['input','output']) {
      const id = s[key]
      if (!ids.has(id)) {
        const acc = structuredClone(fox.accessors[id])
        const view = fox.bufferViews[acc.bufferView]
        assert(!view.byteStride && !acc.sparse && acc.componentType === 5126)
        const start = view.byteOffset + (acc.byteOffset ?? 0)
        const count = acc.count * ({ SCALAR: 1, VEC3: 3, VEC4: 4 })[acc.type]
        const bytes = packed.slice(start, start + count * 4)
        assert.equal(bytes.length, count * 4)
        if (key === 'input') {
          const times = new Float32Array(bytes.buffer)
          for (let i = 0; i < times.length; i++) times[i] /= factor
          acc.max = [times.at(-1)]
        }
        acc.byteOffset = 0
        acc.bufferView = doc.bufferViews.push({ buffer: doc.buffers.length, byteOffset, byteLength: bytes.length }) - 1
        byteOffset += bytes.length
        chunks.push(bytes)
        ids.set(id, doc.accessors.push(acc) - 1)
      }
      s[key] = ids.get(id)
    }
    await Bun.write(dir + 'Fox/' + uri, new Blob(chunks))
    doc.buffers.push({ uri, byteLength: byteOffset })
    doc.animations.push(clip)
  }
  await Bun.write(dir + 'Fox/' + (repeats === 1 ? 'split' : 'library') + '.gltf', JSON.stringify(doc))
}
const manifest = {}
for (const path of ['Fox/Fox','Fox/split','Fox/library','BrainStem/BrainStem']) {
  const bytes = await Bun.file(dir + path + '.gltf').bytes()
  const document = JSON.parse(new TextDecoder().decode(bytes))
  const files = {}
  const { issues } = await validateBytes(bytes, { externalResourceFunction: async uri => {
    const data = await Bun.file(dir + path.split('/')[0] + '/' + uri).bytes()
    files[uri] = { bytes: data.length, sha256: digest(data) }
    return data
  } })
  console.log(path, document.animations.length, 'clips,', issues.numErrors, 'errors,', issues.numWarnings, 'warnings')
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)))
  manifest[path] = { bytes: bytes.length, sha256: digest(bytes), files, errors: issues.numErrors,
    warnings: issues.numWarnings, messages: issues.messages.filter(m => m.severity <= 1).slice(0, 5) }
}
await Bun.write(dir + 'manifest.json', JSON.stringify(manifest, null, 2) + '\n')
