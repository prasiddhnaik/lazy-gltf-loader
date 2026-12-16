import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { visit, load, look, watch } from './support'
import manifest from './resources.json' with { type:'json' }

for (const name of ['draco','ktx2','meshopt'] as const) {
  test(name + ' retries a corrupt buffer view while another branch is still downloading', async ({page}) => {
    const files = manifest.variants[name].resources
    const asset = files.find(f => f.branch === 'Interior' && f.encoding !== 'none')!
    const body = files.find(f => f.branch === 'Body')!
    const bytes = await readFile(join(import.meta.dirname,'fixtures',name,asset.uri))
    await page.route('**/' + name + '/vehicle.gltf', async route => {
      const response = await route.fetch()
      const doc = await response.json()
      // Keep the scene buffer cache active, as it is in animated scenes.
      const motion = Buffer.from(new Float32Array([0,1,0,0,0,1,0,0]).buffer)
      const uri = 'data:application/octet-stream;base64,' + motion.toString('base64')
      const buffer = doc.buffers.push({uri,byteLength:32}) - 1
      const time = doc.bufferViews.push({buffer,byteLength:8}) - 1
      const move = doc.bufferViews.push({buffer,byteOffset:8,byteLength:24}) - 1
      const input = doc.accessors.push({bufferView:time,componentType:5126,count:2,type:'SCALAR',min:[0],max:[1]}) - 1
      const output = doc.accessors.push({bufferView:move,componentType:5126,count:2,type:'VEC3'}) - 1
      doc.animations = [{name:'unused', samplers:[{input,output}],
        channels:[{sampler:0,target:{node:0,path:'translation'}}]}]
      if (name === 'ktx2') {
        const buffer = doc.buffers.push({uri:asset.uri,byteLength:bytes.length}) - 1
        const bufferView = doc.bufferViews.push({buffer,byteLength:bytes.length}) - 1
        doc.images = [{bufferView,mimeType:'image/ktx2'}]
      }
      await route.fulfill({ response, json:doc })
    })
    const held = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
    await page.route('**/' + body.uri, async route => {
      held.resolve()
      await resume.promise
      await route.continue()
    })
    await page.route('**/' + asset.uri, route => route.fulfill({
      body:bytes.subarray(0,bytes.length >> 1), contentType:'application/octet-stream',
    }), {times:1})
    const net = watch(page)
    await visit(page)
    expect(await page.evaluate(v => window.extensions.open(v,'lazy',{exclude:['Body','Interior']}),name)).toBe('')
    const pending = page.evaluate(async () => { await window.extensions.session.loadNode('Body') })
    try {
      await held.promise
      expect(await load(page)).not.toBe('')
      expect((await look(page)).interior).toBeUndefined()
      expect(await load(page)).toBe('')
      expect(net.count(asset.uri)).toBe(2)
      expect(await page.evaluate(()=>!!window.extensions.session.getNodeById(1))).toBe(false)
    } finally {
      resume.resolve()
      await pending
    }
    const result = await look(page)
    expect(result.interior?.textures).toHaveLength(1)
    expect(result.body.geometries).toHaveLength(1)
    expect(result.glError).toBe(0)
  })
}
