import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { benchmarkProfile } from './browser'
import { models, directory } from './models'
import { prepare } from './prepare'
import { serve } from './server'
import { verifyTrial, signature } from './guards'
import { busySince, conditions, power } from './conditions'
import type { Mode, Model } from './engine'

const signatures = new Map<string, number[]>()
const slow = process.argv.includes('--slow')
const profiles = slow ? [{ name: '10 Mbps · 80 ms', latency: 80, mbps: 10 }] : [
  { name: 'Loopback', latency: 0, mbps: 0 },
  { name: '100 Mbps · 25 ms', latency: 25, mbps: 100 },
]
const orders: Mode[][] = [
  ['stock','lazy','split'], ['lazy','split','stock'], ['split','stock','lazy'],
  ['stock','split','lazy'], ['split','lazy','stock'], ['lazy','stock','split'],
]
const pilot = process.argv.includes('--check')
const output = 'output/' + (pilot ? 'check-' : 'matrix-') + Date.now()
mkdirSync(output)
await prepare()
const server = await serve()
const { context, info } = await benchmarkProfile()
console.log(output, info.version, info.devices[0].deviceString)
const modelHashes = await Bun.file(directory + '/hashes.json').json()
const rounds: { iteration: number; time: Date; power: ReturnType<typeof power> }[] = []
const meta = { started: new Date(), info, profiles, machine: cpus()[0].model, os: release(), modelHashes, rounds }
await Bun.write(output + '/metadata.json', JSON.stringify(meta, null, 2))

async function pair(model: Model, mode: Mode, profile: typeof profiles[number], iteration: number) {
  const page = await context.newPage()
  try {
    const cdp = await context.newCDPSession(page)
    page.on('pageerror', err => console.error(err))
    await cdp.send('Network.enable')
    await cdp.send('Network.clearBrowserCache')
    const speed = profile.mbps ? profile.mbps * 125000 : -1
    for (const cache of ['cold','warm']) {
      await page.goto(server.url + 'trial')
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: profile.latency, downloadThroughput: speed, uploadThroughput: speed,
      })
      const before = await conditions()
      const busy = busySince()
      const result = await page.evaluate(async ({ model, mode }) => {
        const lab = (window as unknown as { lab: typeof import('./engine').default }).lab
        return lab.run(model, mode, document.querySelector('canvas')!)
      }, { model, mode })
      const observation = { ...result, cache, network: profile.name, iteration, timestamp: new Date(),
        conditions: { ...before, busyDuring: busy() } }
      const accelerated = !/swiftshader|software|llvmpipe|unknown/i.test(result.renderer)
        && /Apple M\d|NVIDIA|AMD|Intel|Radeon/i.test(result.renderer)
        && info.devices.some(d => result.renderer.includes(d.driverVendor) || d.deviceString === result.renderer)
      if (accelerated) observation.acceleration = 'hardware'
      appendFileSync(output + '/samples.ndjson', JSON.stringify(observation) + '\n')
      if (pilot) console.log(model.id, mode, profile.name, cache, result.initial.covered, result.covered, result.initial.hash, result.hash,
        result.initial.triangles, result.triangles, result.initialBytes, result.activationBytes)
      verifyTrial(observation)
      if (!signatures.has(model.id)) signatures.set(model.id, signature(result))
      assert.deepEqual(signature(result), signatures.get(model.id), 'Rendered output differs for ' + model.id)
      if (profile.mbps) await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
      })
    }
  } finally { await page.close() }
}
try {
  // Fresh page and cleared HTTP cache per pair. The complete cold load primes the
  // matching warm navigation. Rotate method, profile and asset order.
  const selected = slow ? models.slice(0, 2) : models
  const blocks = profiles.flatMap(profile => selected.map(model => ({ profile, model })))
  for (let round = 0; round < (pilot ? 1 : 20); round++) {
    rounds.push({ iteration: round, time: new Date(), power: power() })
    await Bun.write(output + '/metadata.json', JSON.stringify(meta, null, 2))
    for (let i = 0; i < blocks.length; i++) {
      const block = (round + i) % blocks.length
      const { model, profile } = blocks[block]
      for (const mode of orders[(round + block) % orders.length])
        await pair(model, mode, profile, round)
    }
    console.log('Completed round', round + 1, new Date().toISOString())
  }
} finally {
  await context.close()
  server.stop(true)
}
