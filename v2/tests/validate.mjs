import { validateBytes, version } from 'gltf-validator'
import { banzi, vehicle } from './manifest.ts'

const report = { validator: version(), files: {}, issues: {} }
const fixtures = ['animation', 'clips', 'extensions'].flatMap(dir =>
  [...new Bun.Glob(dir + '/fixtures/**/*.gltf').scanSync('tests')]).sort()
fixtures.push('motion/fixtures/rig-split.gltf')
for (const url of [banzi.url, vehicle.url, vehicle.glb, ...fixtures.map(path => '/' + path)]) {
  const base = url.startsWith('/examples/') ? '..' : url.startsWith('/motion/') ? 'benchmarks' : 'tests'
  async function read(path) {
    const bytes = await Bun.file(base + path).bytes()
    report.files[path] = {
      bytes: bytes.length,
      sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
    }
    return bytes
  }
  const { issues } = await validateBytes(await read(url), {
    uri: url,
    externalResourceFunction(uri) {
      if (url === vehicle.glb) throw new Error('GLB must be self-contained')
      return read(url.slice(0, url.lastIndexOf('/') + 1) + uri)
    },
  })
  report.issues[url] = issues
  console.log(`${url}: ${issues.numErrors} errors, ${issues.numWarnings} warnings`)
  if (issues.numErrors) {
    console.error(issues.messages)
    process.exitCode = 1
  }
}
await Bun.write('output/assets.json', JSON.stringify(report, null, 2) + '\n')
