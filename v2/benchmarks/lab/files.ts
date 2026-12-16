import { hardware } from './browser'
import { serve } from './server'
import { models } from './models'
import assert from 'node:assert/strict'
import type { Mode, Model } from './engine'

// Exercise the same upload boundary the UI uses. No third-party URL is ever
// fetched. The initial same-origin fixture reads happen before the file test.
const server = await serve()
const { browser } = await hardware()
try {
  const page = await browser.newPage()
  const requested: string[] = []
  page.on('request', req => { if (!req.url().startsWith('blob:')) requested.push(req.url()) })
  await page.goto(server.url + 'trial')
  const paths = await page.evaluate(async model => {
    const read = async (url: string) => (await fetch(url)).blob()
    const root = new URL(model.url, location.href)
    const gltf = await (await read(root.href)).text()
    const data = JSON.parse(gltf)
    const files: Record<string, string> = {}
    for (const item of [...data.buffers, ...data.images]) {
      const file = URL.createObjectURL(await read(new URL(item.uri, root).href))
      item.uri = 'assets/' + item.uri
      files[item.uri] = file
    }
    return { url: URL.createObjectURL(new Blob([JSON.stringify(data)])),
      base: URL.createObjectURL(await read(model.base)), detail: URL.createObjectURL(await read(model.detail)),
      resources: files, id: 'upload', optional: model.optional, label: 'File test' }
  }, models[0])
  requested.length = 0
  const run = (model: Model, mode: Mode) => page.evaluate(({ model, mode }) => {
    const lab = (window as unknown as { lab: typeof import('./engine').default }).lab
    return lab.run(model, mode, document.querySelector('canvas')!)
  }, { model, mode })
  const stock = await run(paths, 'stock')
  for (const mode of ['lazy','split'] as const) {
    const sample = await run(paths, mode)
    assert.equal(stock.hash, sample.hash)
    assert.equal(stock.initial.hash, sample.initial.hash)
    assert.equal(sample.initialBytes + sample.activationBytes, 0)
  }
  const single = await run({ ...paths, url: paths.base, optional: '' }, 'stock')
  assert.equal(single.activationMs, null)
  assert.equal(single.hash, stock.initial.hash)
  await assert.rejects(run({ ...paths, resources: {} }, 'lazy'), /Missing local file/)
  assert.deepEqual(requested, [])
  console.log('Local stock and lazy glTF with nested dependencies, GLB pair, single GLB and missing file passed')
} finally {
  await browser.close()
  server.stop(true)
}
