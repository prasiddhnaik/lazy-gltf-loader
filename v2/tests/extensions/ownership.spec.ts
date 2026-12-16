import { ClampToEdgeWrapping, MirroredRepeatWrapping, RepeatWrapping,
  type Mesh, type BufferGeometry, type MeshStandardMaterial } from 'three'
import { expect, test } from '@playwright/test'
import { visit } from './support'
import { record } from '../browser/support'

test('shared KTX2 tasks have separate lifetimes and preserve caller hooks', async ({page}) => {
  await visit(page)
  const result = await page.evaluate(() => window.extensions.sharing())
  await record('extensions-sharing', result)
  expect(result.covered).toBeGreaterThan(1000)
  expect(result).toMatchObject({
    sharedImage: true, independent: true, unchanged: true, counts: [0,2,2,3],
    released: [1,0], disposal: [1,1], decoderDisposals: [],
  })
})

test('two image indices for the same file cannot resurrect a closed bitmap on reload', async ({ page }) => {
  // r187 coalesces these references by URI and sampler, even though the
  // source indices differ. Both cache entries must leave with the branch.
  await page.route('**/draco/vehicle.gltf', async route => {
    const response = await route.fetch()
    const doc = await response.json()
    doc.images.push(doc.images[0])
    doc.textures.push({...doc.textures[0], source:1})
    const material = structuredClone(doc.materials[1])
    material.pbrMetallicRoughness.baseColorTexture.index = 1
    doc.materials.push(material)
    doc.meshes[2].primitives[0].material = 2
    await route.fulfill({ response, json:doc })
  })
  await visit(page)
  const result = await page.evaluate(async () => {
    const api = window.extensions
    const error = await api.open('draco','lazy')
    if (error) throw Error(error)
    const inspect = async () => {
      const root = await api.session.loadNode('Interior')
      const maps = [root,root.children[0]].map(node =>
        (node as Mesh<BufferGeometry, MeshStandardMaterial>).material.map!)
      return { ids: maps.map(m=>m.uuid), widths: maps.map(m=>(m.image as ImageBitmap).width) }
    }
    const first = await inspect()
    api.release()
    const second = await inspect()
    api.dispose()
    return {first,second}
  })
  expect(result.first.widths).toEqual([64,64])
  expect(result.second.widths).toEqual([64,64])
  expect(result.second.ids.some(id=>result.first.ids.includes(id))).toBe(false)
})

test('one KTX2 transcode supports different wrap modes in concurrent sessions', async ({ page }) => {
  await page.route('**/ktx2/vehicle.gltf?wrap=*', async route => {
    const response = await route.fetch()
    const doc = await response.json()
    doc.samplers[0].wrapS = Number(new URL(route.request().url()).searchParams.get('wrap'))
    await route.fulfill({ response, json:doc })
  })
  await visit(page)
  const modes = await page.evaluate(() => window.extensions.samplers())
  expect(modes).toEqual([ClampToEdgeWrapping, MirroredRepeatWrapping, RepeatWrapping, ClampToEdgeWrapping])
})
