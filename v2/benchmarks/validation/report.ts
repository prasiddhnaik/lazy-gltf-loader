import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { mkdirSync } from 'node:fs'
import { summarize } from '../investigation/stats'
import { rowsCSV } from '../dashboard/export'
import { models } from './models'
import { models as scenes } from '../lab/models'
import { compareStartup } from './startup'
import type { Sample } from '../lab/engine'
import type {} from './probe'

type Row = Awaited<ReturnType<typeof window.validation.trial>> & {
  model: string; mode: string; round: number; cache: string; requests: string[]
  before: { busyBefore: number; cores: number; waits: number }; busyDuring: number
}
type Crowd = { mode: string; samples: { frames: number[]; cpu: number[]; fps: number; calls: number;
  geometries: number; textures: number }[]; vertexSamples: number; worstError: number }
type Control = { kind: string; mode: string; model: string; round: number; cache: string; sample: Sample }
const [rigs, original, memory, webkit, dest = 'results/stage-3.5'] = process.argv.slice(2)
assert(webkit, 'bun run validation:report output/rigs-… output/motion-… output/retention-….json output/webkit-… [destination]')
const read = async (source: string, file: string) => Bun.file(source + '/' + file + '.json').json()
const lines = async (source: string, file = 'samples') =>
  (await Bun.file(source + '/' + file + '.ndjson').text()).trim().split('\n').map(s => JSON.parse(s))
const rows: Row[] = await lines(rigs)
const meta = await read(rigs, 'metadata')
const controls: Control[] = await lines(original)
const baseline = await read(original, 'metadata')
const cycles = await lines(original, 'cycles')
const retention = await Bun.file(memory).json()
const crowd: { runs: Crowd[] } = await read(rigs, 'crowd')
assert.equal(meta.head, baseline.head)
assert.equal(baseline.baseline, '31ed4aad9ffa2c8aa2432e82f42472572f34f968')
assert(!meta.check && !baseline.pilot)
assert.equal(rows.length, 320)
assert.equal(controls.length, 640)
assert.equal(cycles.length, 101)
assert.equal(retention.checkpoints.at(-1).count, 2000)
assert.equal(retention.faults.at(-1).count, 100)
assert.equal(crowd.runs.length, 2)
assert(rows.every(r => r.before.busyBefore < r.before.cores / 2))
const flat = rows.map(r => {
  const { model, mode, cache, round, initial: a, playback: p } = r
  return { model, mode, cache, round, ...r.before, busyDuring: r.busyDuring, initialMs: a.initialMs,
    initialReadyMs: a.readyMs, initialBytes: a.transfer.bytes, built: a.built, clip: p.name,
    activationBytes: p.transfer.bytes, clipTransferMs: p.transfer.spanMs, constructionMs: p.constructionMs,
    clipReadyMs: p.readyMs, playMs: p.playMs, firstPlaybackMs: p.firstPlaybackMs, ...r.memory }
})
const rounds = Array.from({length:20},(_,i)=>i)
const groups = []
for (const { id } of models) for (const cache of ['cold','warm']) for (const mode of ['stock','lazy']) {
  const selected = flat.filter(r => r.model === id && r.cache === cache && r.mode === mode)
  assert.deepEqual(selected.map(r => r.round), rounds)
  const metrics: Record<string,ReturnType<typeof summarize>> = {}
  for (const key of Object.keys(selected[0]).filter(k => /Ms$|Bytes$/.test(k))) {
    const values = selected.map(r => Reflect.get(r,key))
    if (values.every(v => v === null)) continue
    assert(values.every(Number.isFinite))
    metrics[key] = summarize(values)
  }
  groups.push({ model:id, mode, cache, metrics })
}
const startup = []
for (const { id } of scenes) for (const cache of ['cold','warm']) {
  const [before, after] = ['before','after'].map(mode => {
    const subset = controls.filter(r => r.kind === 'static' && r.model === id && r.cache === cache && r.mode === mode)
    assert.deepEqual(subset.map(r=>r.round), rounds)
    return subset.map(r => r.sample.initialMs)
  })
  startup.push({ model:id, cache, before:summarize(before), after:summarize(after), ...compareStartup(before,after) })
}
const sustained = crowd.runs.map(({ mode, vertexSamples, worstError, samples }) => {
  assert.equal(samples.length,20)
  assert(samples.every(s => s.frames.length === 60 && s.cpu.length === 60 && s.calls === 8))
  assert(worstError <= 1e-5)
  return { mode, vertexSamples, worstError, fps:summarize(samples.map(s=>s.fps)),
    frameMs:summarize(samples.flatMap(s=>s.frames)), cpuMs:summarize(samples.flatMap(s=>s.cpu)),
    geometries:summarize(samples.map(s=>s.geometries)), textures:summarize(samples.map(s=>s.textures)) }
})
const summary = { groups, startup, sustained, conditions: {
  before:summarize(rows.map(r=>r.before.busyBefore)), during:summarize(rows.map(r=>r.busyDuring)),
  waits:rows.reduce((n,r)=>n+r.before.waits,0) } }
mkdirSync(dest, { recursive:true })
const save = (path:string, data:object) => Bun.write(dest + '/' + path, path.endsWith('.gz') ?
  gzipSync(JSON.stringify(data)) : JSON.stringify(data,null,2)+'\n')
await save('summary.json',summary)
await save('samples.json.gz',rows)
await Bun.write(dest+'/samples.csv',rowsCSV(flat).replaceAll('\r\n','\n'))
await save('controls.json.gz',{ metadata:baseline, samples:controls, cycles })
await save('crowd.json',crowd)
await save('metadata.json',meta)
await save('manifest.json',await read('output/validation','manifest'))
await save('retention.json',retention)
await save('webkit.json.gz',{ metadata:await read(webkit,'metadata'), samples:await lines(webkit), crowd:await read(webkit,'crowd') })
console.log('Saved', rows.length, 'rig trials and', controls.length, 'controls in', dest)
