import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { relative } from 'node:path'
import manifest from '../package.json'

const file = Bun.file(process.argv[2] ?? 'output/lazy-gltf-loader-' + manifest.version + '.tgz')
const bytes = await file.bytes()
const files = await new Bun.Archive(bytes).files()
const entry = (name: string) => {
  const contents = files.get('package/' + name)
  assert(contents, 'Missing ' + name)
  return contents
}
const pkg = await entry('package.json').json()
assert.equal(pkg.name, 'lazy-gltf-loader')
assert.equal(pkg.version, manifest.version)
assert.equal(pkg.private, true)
assert.equal(pkg.type, 'module')
assert.deepEqual(pkg.exports, { '.': { types:'./dist/index.d.ts', import:'./dist/index.js' } })
assert.deepEqual(pkg.peerDependencies, { three:'0.187.0' })
assert.deepEqual(pkg.dependencies ?? {}, {})
assert(!pkg.bundledDependencies && !pkg.bundleDependencies)
for (const name of ['preinstall','install','postinstall']) assert(!pkg.scripts?.[name])

const required = ['dist/index.js','dist/index.d.ts','dist/experimental/contract.d.ts',
  'dist/experimental/clip-api.d.ts','src/index.ts','migration.html','README.md']
for (const name of required) entry(name)
const allowed = new Set(['package.json',...required])
for (const name of files.keys()) {
  const path = relative('package',name)
  assert(name === 'package/' + path && (allowed.has(path) || /^src\/experimental\/(?:[a-z]+\/)?[\w-]+\.ts$/.test(path)),
    'Unexpected package member ' + name)
  if (path !== 'package.json') assert.deepEqual(await entry(path).bytes(), await Bun.file(path).bytes(),path)
}
const js = await entry('dist/index.js').text()
const imports = new Bun.Transpiler({ loader:'js' }).scan(js)
assert.deepEqual(imports.exports.sort(),['SelectionError','createOpen'])
assert.deepEqual([...new Set(imports.imports.map(i=>i.path))],['three'])
const report = { name:pkg.name, version:pkg.version, sha256:createHash('sha256').update(bytes).digest('hex'),
  bytes:bytes.length, esmBytes:entry('dist/index.js').size, files:[...files.keys()].sort(), exports:pkg.exports,
  runtimeExports:imports.exports, peer:pkg.peerDependencies }
await Bun.write('output/stage4/archive.json',JSON.stringify(report,null,2)+'\n')
console.log('Verified tarball', report.version, report.sha256, report.bytes, 'bytes')
