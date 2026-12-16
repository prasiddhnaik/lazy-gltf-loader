import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { mkdirSync } from 'node:fs'
import { median, medianInterval, summarize } from '../investigation/stats'
import { rowsCSV } from '../dashboard/export'
import { type Sample } from '../lab/engine'
import { models as staticModels } from '../lab/models'
import { models } from './models'

type Probe = typeof window.probe
type Cycle = Awaited<ReturnType<Probe['cycle']>> & { cycle: number; heap?: Record<string,number> }
type Row = { model: string; mode: string; cache: string; round: number; conditions: {
  busyBefore: number; busyDuring: number; waits: number; cores: number } } &
  ({ kind: 'static'; sample: Sample } | { kind: 'motion'; sample: Awaited<ReturnType<Probe['trial']>> })
const source = process.argv[2]
assert(source, 'bun run motion:report output/motion-<id> [destination]')
const dest = process.argv[3] ?? 'results/stage-3'
const meta = await Bun.file(source + '/metadata.json').json()
assert(!meta.pilot && meta.rounds.length === 20)
const lines = async (name: string) => (await Bun.file(source + '/' + name + '.ndjson').text())
  .trim().split('\n').map(line => JSON.parse(line))
const rows: Row[] = await lines('samples')
const cycleRows = await lines('cycles')
const initial: { start: Awaited<ReturnType<Probe['start']>> } = cycleRows[0]
const cycles: Cycle[] = cycleRows.slice(1)
assert.equal(rows.length, 640)
assert.equal(cycles.length, 100)
assert(rows.every(r => r.conditions.busyBefore < r.conditions.cores / 2))
const checkpoints = cycles.filter(r => r.heap).map(r => ({ cycle: r.cycle, ...r.heap }))
assert.equal(checkpoints.length, 11)
assert.equal(new Set(cycles.map(r => r.id)).size, 100)
for (const c of cycles) {
  assert(c.valid && !Object.values(c.after).some(Boolean))
  assert.deepEqual(c.retained, initial.start.memory)
  assert.deepEqual(c.pose, cycles[0].pose)
}
const flat = rows.map(r => {
  const { kind, mode, model, cache, round } = r
  const base = { kind, mode, model, cache, round, ...r.conditions }
  if (r.kind === 'static') {
    const s = r.sample
    return { ...base, initialMs: s.initialMs, initialReadyMs: s.initialReadyMs, initialBytes: s.initialBytes,
      initialDrawMs: s.initialDrawMs, activationMs: s.activationMs, activationBytes: s.activationBytes }
  }
  const { initial: a, playback: p } = r.sample
  return { ...base, initialMs: a.initialMs, initialReadyMs: a.readyMs, initialBytes: a.transfer.bytes,
    activationBytes: p.transfer.bytes, clipTransferMs: p.transfer.spanMs, constructionMs: p.constructionMs,
    clipReadyMs: p.readyMs, playMs: p.playMs, firstPlaybackMs: p.firstPlaybackMs }
})
type Metrics = Record<string, ReturnType<typeof summarize>>
const groups: { model: string; mode: string; cache: string; metrics: Metrics }[] = []
const paired: { model: string; cache: string; delta: number; interval: [number, number] }[] = []
for (const { id } of [...staticModels, ...models.slice(0,4)]) for (const cache of ['cold','warm']) {
  const scene = staticModels.some(m => m.id === id)
  const selections = (scene ? ['before','after'] : ['stock','lazy']).map(mode => {
    const group = flat.filter(r => r.model === id && r.cache === cache && r.mode === mode)
    assert.deepEqual(group.map(r => r.round), Array.from({ length: 20 }, (_, i) => i))
    const metrics: Metrics = {}
    for (const key of Object.keys(group[0]).filter(key => /Ms$|Bytes$/.test(key))) {
      const series = group.map(r => Reflect.get(r,key))
      if (series.every(x => x === null)) continue
      assert(series.every(Number.isFinite))
      metrics[key] = summarize(series)
    }
    groups.push({ model: id, mode, cache, metrics })
    return group
  })
  const diffs = selections[1].map((r,i) => r.initialMs - selections[0][i].initialMs)
  if (scene) assert.deepEqual(selections[0].map(r => r.initialBytes), selections[1].map(r => r.initialBytes))
  paired.push({ model: id, cache, delta: median(diffs), interval: medianInterval(diffs) })
}
const stats = { groups, paired, checkpoints, allocations: { start: initial.start.memory, live: cycles[0].live },
  cyclePlayback: summarize(cycles.map(c => c.playback.firstPlaybackMs)),
  conditions: { before: summarize(rows.map(r => r.conditions.busyBefore)), during: summarize(rows.map(r => r.conditions.busyDuring)),
    delayed: rows.filter(r => r.conditions.waits).length, waits: rows.reduce((n,r) => n + r.conditions.waits,0) } }
mkdirSync(dest, { recursive: true })
await Bun.write(dest + '/samples.json.gz', gzipSync(JSON.stringify(rows)))
await Bun.write(dest + '/samples.csv', rowsCSV(flat).replaceAll('\r\n','\n'))
await Bun.write(dest + '/cycles.json', JSON.stringify([initial,...cycles],null,2) + '\n')
await Bun.write(dest + '/metadata.json', JSON.stringify(meta,null,2) + '\n')
await Bun.write(dest + '/summary.json', JSON.stringify(stats,null,2) + '\n')
console.log('Saved', rows.length, 'samples with', groups.length, 'groups and', cycles.length, 'cycles to', dest)
