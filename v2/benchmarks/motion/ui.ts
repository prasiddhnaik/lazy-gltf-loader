import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { hardware } from '../lab/browser'
import { serve } from '../lab/server'

const server = await serve(0, true)
const browser = process.argv.includes('--hardware') ? (await hardware()).browser :
  await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage({ viewport: { width: 1320, height: 1060 } })
  const errors: string[] = [], network: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', r => { if (r.url().startsWith('http')) network.push(r.url()) })
  const q = (id: string) => page.locator('#' + id)
  const pixels = () => page.locator('canvas').evaluateAll(elements => elements.map(el => {
    const canvas = el as HTMLCanvasElement
    const ctx = canvas.getContext('webgl2')!
    const data = new Uint8Array(canvas.width * canvas.height * 4)
    ctx.readPixels(0, 0, canvas.width, canvas.height, ctx.RGBA, ctx.UNSIGNED_BYTE, data)
    return new Uint32Array(data.buffer).reduce((sum, value) => Math.imul(sum ^ value, 16777619), 0)
  }))
  const get = async (id: string) => {
    const [file] = await Promise.all([page.waitForEvent('download'), q(id).click()])
    return Bun.file(await file.path()).text()
  }
  await page.goto(server.url + 'motion')
  await expect(q('status')).toContainText('Scenes ready')
  const initial = await pixels()
  assert.equal(initial.length, 2)
  assert.equal(initial[0], initial[1])
  assert(initial[0])
  const start = network.length
  await q('load').click()
  await expect(q('play')).toBeEnabled()
  assert.deepEqual(network.slice(start).map(u => new URL(u).pathname), ['/motion/fixtures/wave.bin'])
  const [stock, lazy] = JSON.parse(await get('json'))
  assert.equal(stock.initial.built, 3)
  assert.equal(lazy.initial.built, 0)
  assert.equal(lazy.playback.stats.clips, 1)
  assert.equal(lazy.playback.stats.bytes, 240)
  assert.equal((await get('csv')).trim().split('\r\n').length, 3)
  await q('play').click()
  await expect(q('play')).toHaveText('Pause')
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('#time')!.valueAsNumber > 0)
  await q('play').click()
  await q('time').evaluate(el => {
    const input = el as HTMLInputElement
    input.valueAsNumber = Number(input.max) * .35
    input.dispatchEvent(new Event('input'))
  })
  const moved = await pixels()
  assert.equal(moved[0], moved[1])
  assert.notEqual(moved[1], initial[1])
  await page.screenshot({ path: 'output/animation-dashboard.png', fullPage: true })
  await q('reset').click()
  assert.deepEqual(await pixels(), initial)
  await q('release').click()
  await expect(q('play')).toBeDisabled()
  await expect(page.getByRole('row', { name: 'Resident clips 3 0' })).toBeVisible()
  for (const width of [320, 390, 800, 1320]) {
    await page.setViewportSize({ width, height: 940 })
    assert(await page.evaluate(() => document.getElementById('status')!.getBoundingClientRect().top >=
      document.getElementById('load')!.getBoundingClientRect().bottom))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, String(width))
  }
  for (const id of ['motion', 'shared', 'rotation', 'banzi2']) {
    await q('model').selectOption(id)
    await expect(q('status')).toContainText('Scenes ready')
    await q('load').click()
    await expect(q('play')).toBeEnabled()
    await q('time').press('End')
    const [left, right] = await pixels()
    assert.equal(left, right)
    assert(left)
  }
  const dir = 'benchmarks/motion/fixtures/'
  const before = network.length
  await q('files').setInputFiles(dir + 'rig-split.gltf')
  await expect(q('status')).toContainText('also needs')
  await q('files').setInputFiles(['rig-split.gltf','rig-mesh.bin','wave.bin','bend.bin','smile.bin'].map(f => dir + f))
  await expect(q('status')).toContainText('Scenes ready')
  await q('clip').selectOption('2')
  await q('load').click()
  await expect(q('play')).toBeEnabled()
  const rows = JSON.parse(await get('json'))
  assert.equal(rows[1].playback.fileBytes, 240)
  assert.equal(network.length, before)
  assert.deepEqual(errors, [])
  console.log('Playback, pose pixels, scrub, release, responsive layout, all models, exports and local files passed.', lazy.initial.renderer)
} finally {
  await browser.close()
  server.stop(true)
}
