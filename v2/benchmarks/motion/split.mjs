// Repackage the frozen rig in channel order without changing any accessors.
import assert from 'node:assert/strict'
import { validateBytes } from 'gltf-validator'

const src = 'tests/animation/fixtures/synthetic/', dest = 'benchmarks/motion/fixtures/'
const json = await Bun.file(src + 'rig-separate.gltf').json()
const motion = await Bun.file(src + json.buffers.pop().uri).bytes()
await Bun.write(dest + 'rig-mesh.bin', Bun.file(src + 'rig-mesh.bin'))
const used = new Set()
for (const { name, samplers } of json.animations) {
  const views = samplers.flatMap(({ input, output }) => [input, output])
    .map(i => json.bufferViews[json.accessors[i].bufferView])
  const start = Math.min(...views.map(view => view.byteOffset))
  const end = Math.max(...views.map(view => view.byteOffset + view.byteLength))
  for (const view of views) {
    assert(!used.has(view))
    used.add(view)
    view.buffer = json.buffers.length
    view.byteOffset -= start
  }
  const uri = name + '.bin'
  await Bun.write(dest + uri, motion.slice(start, end))
  json.buffers.push({ uri, byteLength: end - start })
}
const bytes = new TextEncoder().encode(JSON.stringify(json, null, 2) + '\n')
const { issues } = await validateBytes(bytes, { externalResourceFunction: uri => Bun.file(dest + uri).bytes() })
assert.equal(issues.numErrors + issues.numWarnings, 0, JSON.stringify(issues))
await Bun.write(dest + 'rig-split.gltf', bytes)
