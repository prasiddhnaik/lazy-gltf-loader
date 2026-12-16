// Isolate async material creation from decoding. Compare both orders on the
// same opaque scene, with the same camera, before moving to a fresh context.
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { hardware } from '../lab/browser'
import type {} from '../../tests/extensions/client'

process.env.PORT = '0'
process.env.LAB_BROWSER = chromium.executablePath()
const { server } = await import('../../tests/server')
const { browser, info } = await hardware()
const trials = []
try {
  let reference: Buffer | undefined
  for (let i=0; i<24; i++) {
    const page = await browser.newPage()
    await page.goto(server.url + 'extensions')
    const mode = i % 3 === 2 ? 'lazy' : 'eager'
    const shots = await page.evaluate(async lazy => {
      const api = window.extensions
      const error = await api.open('draco',lazy ? 'lazy' : 'eager')
      if (error) throw Error(error)
      await api.look(false)
      if (lazy) await api.session.loadNode('Interior')
      const out = []
      for (const sort of [false,true,false]) {
        const {draws,pixels,glError} = await api.look(true,sort)
        out.push({sort,draws,pixels,glError})
      }
      return out
    }, mode === 'lazy')
    await page.close()
    for (const {sort,draws,pixels,glError} of shots) {
      assert.equal(glError,0)
      const rgba = Buffer.from(pixels,'base64')
      reference ??= rgba
      const delta = []
      for (let p=0; p<rgba.length; p+=4) {
        if (rgba.readUInt32LE(p) === reference.readUInt32LE(p)) continue
        delta.push({x:p/4%256,y:Math.floor(p/1024),scene:[...reference.subarray(p,p+4)],actual:[...rgba.subarray(p,p+4)]})
      }
      trials.push({i,mode,order:sort?'default':'scene',draws,sha256:Bun.SHA256.hash(rgba,'hex'),different:delta.length,first:delta[0]})
    }
  }
  const {executablePath, ...gpu} = info
  await Bun.write('output/stage4/order.json',JSON.stringify({gpu,trials},null,2)+'\n')
  assert(trials.every(t => t.order !== 'scene' || t.different === 0))
  console.log('Exact scene matches',trials.filter(t=>t.order==='scene').length,
    'default differences',trials.filter(t=>t.different).length)
} finally { server.stop(true); await browser.close() }
