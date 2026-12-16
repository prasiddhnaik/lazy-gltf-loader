import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { relative } from 'node:path'
import { benchmarkProfile } from '../lab/browser'
import { busySince, conditions, power } from '../lab/conditions'
import { models as scenes } from '../lab/models'
import { prepare } from '../lab/prepare'
import { serve } from '../lab/server'
import { verifyTrial, signature } from '../lab/guards'
import { models } from './models'
import type {} from './probe'

const baseline = '31ed4aad9ffa2c8aa2432e82f42472572f34f968'
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const pilot = process.argv.includes('--check')
const output = 'output/motion-' + (pilot ? 'pilot-' : '') + Date.now()
mkdirSync(output, { recursive: true })
const write = (name: string, data: unknown) =>
  appendFileSync(output + '/' + name + '.ndjson', JSON.stringify(data) + '\n')

// Resolve r187 and all other dependencies from the same frozen installation.
// Only the Stage 2.5 engine and loader implementation come from Git.
async function bundle(path: string, original = false) {
  const build = await Bun.build({ entrypoints: [path], target: 'browser', minify: true,
    plugins: original ? [{ name: 'stage-2.5', setup(build) {
      build.onLoad({ filter: /\/(src\/experimental\/.*|benchmarks\/lab\/engine)\.ts$/ }, ({ path }) =>
        ({ contents: git('show', baseline + ':v2/' + relative(process.cwd(), path)), loader: 'ts' }))
    } }] : [] })
  if (!build.success) throw new AggregateError(build.logs)
  return build.outputs[0]
}
await prepare()
const before = await bundle('benchmarks/lab/engine.ts', true)
const extras = new Map([['/before.js', before], ['/playback.js', await bundle('benchmarks/motion/probe.ts')]])
const server = await serve(0, false, false, extras)
const { context, info } = await benchmarkProfile()
const signatures = new Map<string, unknown>()
const rounds: object[] = []
const metadata = { baseline, head: git('rev-parse', 'HEAD'), pilot, info, started: new Date(), rounds,
  bundleBytes: { before: before.size, after: (await bundle('benchmarks/lab/engine.ts')).size },
  hashes: await Bun.file('output/lab-assets/hashes.json').json() }
console.log(output, info.version, info.devices[0].deviceString, metadata.bundleBytes)
function verifyGPU(renderer: string) {
  assert(!/swiftshader|software|llvmpipe|unknown/i.test(renderer) && /Apple M\d|NVIDIA|AMD|Intel|Radeon/i.test(renderer)
    && info.devices.some(d => renderer.includes(d.driverVendor) || d.deviceString === renderer), renderer)
}
function match(id: string, data: unknown) {
  if (!signatures.has(id)) signatures.set(id, data)
  assert.deepEqual(data, signatures.get(id), id + ' output changed')
}
const jobs = [
  ...scenes.map(model => ({ model, kind: 'static' as const, modes: ['before', 'after'] as const })),
  ...models.slice(0,4).map(model => ({ model, kind: 'motion' as const, modes: ['stock','lazy'] as const })),
]
async function pair({ model, kind }: typeof jobs[number], mode: string, round: number) {
  const page = await context.newPage()
  try {
    const cdp = await context.newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.clearBrowserCache')
    for (const cache of ['cold', 'warm']) {
      await page.goto(server.url + (kind === 'motion' ? 'playback' : mode === 'before' ? 'baseline' : 'trial'))
      const pre = await conditions(), busy = busySince()
      const record = (sample: object) => write('samples', { kind, mode, model: model.id, cache, round, sample,
        timestamp: new Date(), conditions: { ...pre, busyDuring: busy() } })
      if (kind === 'static') {
        const sample = await page.evaluate(model => {
          const lab = (window as unknown as { lab: typeof import('../lab/engine').default }).lab
          return lab.run(model, 'lazy', document.querySelector('canvas')!)
        }, model)
        verifyGPU(sample.renderer)
        Object.assign(sample, { cache, network: 'Loopback', acceleration: 'hardware' })
        record(sample)
        verifyTrial(sample)
        match(model.id, signature(sample))
      } else {
        assert(mode === 'stock' || mode === 'lazy')
        const sample = await page.evaluate(([id, mode]) => window.probe.trial(id, mode), [model.id, mode] as const)
        record(sample)
        const { initial, playback, rest, pose } = sample
        verifyGPU(initial.renderer)
        assert.equal(initial.built, mode === 'lazy' ? 0 : 3)
        assert.notEqual(rest.hash, pose.hash, 'Animation did not move any pixels')
        match(model.id, [rest, pose, playback.duration, playback.tracks])
        const start = initial.transfer.entries, activation = playback.transfer.entries
        const motion = model.id === 'motion' ? ['rig-motion.bin'] : model.id === 'split' ? ['wave.bin'] : []
        const all = model.id === 'split' ? ['bend.bin','smile.bin','wave.bin'] : motion
        const files = model.id === 'banzi2' ? ['banzi2.bin'] : model.id === 'shared' ? ['rig.bin'] : ['rig-mesh.bin']
        assert.deepEqual(start.map(e => e.file).filter(f => f.endsWith('.bin')).sort(),
          [...files, ...(mode === 'stock' ? all : [])].sort())
        assert.deepEqual(activation.map(e => e.file), mode === 'lazy' ? motion : [])
        assert.equal(playback.constructionMs !== null, mode === 'lazy')
        if (mode === 'lazy') assert.equal(playback.stats?.clips, 1)
        for (const entry of [...start, ...activation]) {
          assert(entry.body > 0)
          assert.equal(entry.bytes > 0, cache === 'cold', JSON.stringify(entry))
        }
      }
    }
  } finally { await page.close() }
}

async function cycles() {
  const page = await context.newPage()
  try {
    const cdp = await context.newCDPSession(page)
    await page.goto(server.url + 'playback')
    const start = await page.evaluate(() => window.probe.start())
    verifyGPU(start.renderer)
    write('cycles', { start })
    const ids = new Set<string>()
    for (let cycle = 1; cycle <= (pilot ? 3 : 100); cycle++) {
      const sample = await page.evaluate(() => window.probe.cycle())
      const heap = await (async () => {
        if (cycle !== 1 && cycle % 10 !== 0) return
        await cdp.send('HeapProfiler.collectGarbage')
        return { ...await cdp.send('Runtime.getHeapUsage'), ...await cdp.send('Memory.getDOMCounters') }
      })()
      write('cycles', { cycle, ...sample, heap })
      assert(!ids.has(sample.id) && sample.valid)
      ids.add(sample.id)
      match('cycled', sample.pose)
      assert.deepEqual(sample.after, { clips: 0, pending: 0, buffers: 0, bytes: 0 })
      assert.deepEqual(sample.retained, start.memory)
      assert.deepEqual(sample.playback.transfer.entries.map(e => e.file), ['wave.bin'])
    }
    await page.evaluate(() => window.probe.close())
    console.log('Passed', ids.size, 'release and rebind cycles')
  } finally { await page.close() }
}
try {
  for (let round = 0; round < (pilot ? 1 : 20); round++) {
    rounds.push({ round, time: new Date(), power: power() })
    await Bun.write(output + '/metadata.json', JSON.stringify(metadata, null, 2))
    for (let i = 0; i < jobs.length; i++) {
      const index = (i + round) % jobs.length
      const job = jobs[index]
      const order = [...job.modes]
      if ((round + index) % 2) order.reverse()
      for (const mode of order) await pair(job, mode, round)
    }
    console.log('Completed round', round + 1, new Date().toISOString())
  }
  await cycles()
} finally {
  await context.close()
  server.stop(true)
}
