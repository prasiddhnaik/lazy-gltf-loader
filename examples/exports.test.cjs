// Smoke-test both file formats as an r129 consumer, outside the browser suite.
const assert = require('node:assert/strict')
const THREE = require('three')
const manifest = require('../package.json')

async function check(api) {
  assert.deepEqual(Object.keys(api).sort(), ['LazyGLTFLoader', 'LazyGLTFParser'])
  const loader = new api.LazyGLTFLoader()
  assert(loader instanceof THREE.Loader)
  const file = JSON.stringify({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'Base' }, { name: 'Detail' }],
  })
  const model = await new Promise((resolve, reject) =>
    loader.parse(file, '', resolve, reject, undefined, { exclude: ['Detail'] }),
  )
  assert(model.parser instanceof api.LazyGLTFParser)
  assert.equal(model.scene.children.length, 1)
  const detail = await model.parser.lazyNode('Detail')
  assert.equal(detail.parent, model.scene)
  model.parser.dispose()
}

async function main() {
  assert.equal(THREE.REVISION, '129')
  assert.equal(manifest.main, manifest.miniprogram)
  await check(require('..'))
  await check(await import('../' + manifest.module))
  console.log('Legacy CommonJS and ESM entry points passed')
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
