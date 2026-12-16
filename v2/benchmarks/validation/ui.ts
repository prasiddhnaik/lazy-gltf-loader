import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { hardware } from '../lab/browser'
import { serve } from '../lab/server'
import { models } from './models'

const server = await serve(0, true)
const { browser, info } = await hardware()
try {
  const page = await browser.newPage({ viewport:{ width:1320, height:960 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const q = (id: string) => page.locator('#' + id)
  const pixels = () => page.locator('canvas').evaluateAll(elements => elements.map(element => {
    const canvas = element as HTMLCanvasElement
    const gl = canvas.getContext('webgl2')!
    const rgba = new Uint8Array(canvas.width * canvas.height * 4)
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,rgba)
    return new Uint32Array(rgba.buffer).reduce((acc,n)=>Math.imul(acc^n,16777619),0)
  }))
  await page.goto(server.url + 'motion')
  await expect(q('status')).toContainText('Scenes ready')
  await expect(q('recorded')).toBeVisible()
  console.log(info.version, info.devices[0].deviceString)
  for (const { id, selected, clips } of models) {
    await q('model').selectOption(id)
    await expect(q('status')).toContainText('Scenes ready')
    assert.equal(await q('clip').inputValue(),String(selected))
    const [stock,lazy] = await pixels()
    assert(stock && stock === lazy)
    await q('load').click()
    await expect(q('play')).toBeEnabled()
    await q('play').click()
    await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('#time')!.valueAsNumber>0)
    await q('time').evaluate(el => {
      const slider = el as HTMLInputElement
      slider.valueAsNumber = Number(slider.max) * .35
      slider.dispatchEvent(new Event('input'))
    })
    const [left,right] = await pixels()
    assert(left && left===right && left!==stock)
    const [file] = await Promise.all([page.waitForEvent('download'),q('json').click()])
    const [a,b] = await Bun.file(await file.path()).json()
    assert.equal(a.initial.built, clips)
    assert.equal(b.initial.built, 0)
    assert.equal(b.playback.stats.clips, 1)
    assert.equal(b.playback.index, selected)
    await q('fixture').selectOption(id)
    for (const cache of ['cold','warm']) {
      await q('cache').selectOption(cache)
      await q('stat').selectOption('p95')
      const row = q('recorded').getByRole('row').filter({hasText:'Initial transfer'})
      await expect(row.locator('td').last()).toHaveText(cache==='cold' ? b.initial.transfer.bytes.toLocaleString('en-US')+' B' : '0 B')
    }
    console.log(id, 'scrubbed pose', left, 'matches, export and recorded measurements verified')
    if (id==='individual') {
      await page.screenshot({path:'output/validation/fox.png',fullPage:true})
      for (const width of [320,390,800,1320]) {
        await page.setViewportSize({width,height:960})
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth - innerWidth),0)
      }
    }
    await q('release').click()
    await expect(q('play')).toBeDisabled()
  }
  await page.goto(server.url + 'validation/report/index.html')
  await expect(page.locator('h1')).toBeVisible()
  for (const href of await page.locator('a[href]').evaluateAll(links => links.map(el => (el as HTMLAnchorElement).href))) {
    if (href.startsWith(server.url.href)) assert((await page.request.get(href)).ok(), href)
  }
  for (const width of [390,1320]) {
    await page.setViewportSize({width,height:960})
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth - innerWidth),0)
    await page.screenshot({path:'output/validation/report-'+width+'.png'})
  }
  assert.deepEqual(errors,[])
  console.log('Layout, report and local links passed')
} finally { await browser.close(); server.stop(true) }
