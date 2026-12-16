import { expect, test } from '@playwright/test'
import { vehicle } from '../manifest'
import { start, watch } from './support'

// Fault isolation only. This page routes a request and never contributes a timing sample.
test('rapid selection changes abandon pending mounts and share one final download', async ({ page }) => {
  await start(page, 'vehicle', 'lazy')
  const net = watch(page)
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  await page.route('**/interior.bin', async route => {
    await gate
    await route.continue()
  })
  const pending = page.waitForRequest('**/interior.bin')
  const actions = page.evaluate(async optional => {
    const s = window.viewer.session
    const results = []
    for (let i = 0; i < 20; i++) {
      const loading = s.loadNode(optional).then(() => 'stale', error => error.code)
      await new Promise(resolve => requestAnimationFrame(resolve))
      if (i % 2) s.detach(optional)
      else s.release(optional)
      results.push(await loading)
      if (window.viewer.graph().mounts.length) throw Error('An abandoned candidate mounted')
    }
    const final = s.loadNode(optional)
    const event = document.createElement('span')
    event.id = 'replaced'
    document.body.append(event)
    const node = await final
    return { results, root: node.uuid, mounts: window.viewer.graph().mounts }
  }, vehicle.optional)
  try {
    await pending
    await page.locator('#replaced').waitFor({ state: 'attached', timeout: 10000 })
  } finally {
    resume()
  }
  const { results, root, mounts } = await actions
  expect(results).toEqual(Array(20).fill('RELEASED'))
  expect(mounts).toEqual([{ id: root, parent: vehicle.parent }])
  expect(net.count('interior.bin')).toBe(1)
  expect(net.failed).toEqual([])
})
