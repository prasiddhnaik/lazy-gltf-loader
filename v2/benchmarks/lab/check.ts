import { hardware } from './browser'
import { serve } from './server'
import assert from 'node:assert/strict'

const server = await serve(0, false, true)
const { browser } = await hardware()
try {
  const page = await browser.newPage()
  const requests: Record<string, number> = {}
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    requests[path] = (requests[path] ?? 0) + 1
  })
  await page.goto(server.url + 'stress')
  const result = await page.evaluate(() => (window as unknown as typeof import('./stress')).stress())
  assert.equal(requests['/examples/banzi2/banzi2.bin'], 1)
  assert.equal(requests['/examples/banzi2/lanse_banzi-1.jpg'], 100)
  assert.match(result.device, /Apple M\d|NVIDIA|AMD|Intel|Radeon/i)
  const { cycles, switchPairs, ...summary } = result
  console.log(summary, requests)
  await Bun.write('output/stress.json', JSON.stringify({ ...result, requests }, null, 2) + '\n')
} finally {
  await browser.close()
  server.stop(true)
}
