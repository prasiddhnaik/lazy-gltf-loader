// Run from v2/:  bun benchmarks/investigation/analyze.ts
// Reads the newest raw file of each study. Rewrites only samples.csv and summary.json.
import { caches, median, medianInterval, modes, phases, summarize, views, type Cell } from './stats'
import type { Observation } from './vehicle.study'

interface Study { study: string; gpu: string; browser: string; machine: string; power: string; sequences: Record<string, string[]>; runs: Observation[] }
const folder = `${import.meta.dir}/results/`
async function newest(study: string) {
  const name = [...new Bun.Glob(`${study}-*.json`).scanSync(folder)].sort().at(-1)
  if (!name) throw new Error(`No ${study} results`)
  return { name, data: await Bun.file(folder + name).json() as Study }
}
const files = { rotated: await newest('rotated'), contended: await newest('contended'), overloaded: await newest('overloaded') }
const timed = (study: Study) => study.runs.filter(r => r.phase === 'timed')
const rotated = timed(files.rotated.data), contended = timed(files.contended.data), overloaded = timed(files.overloaded.data)

const metrics = {
  firstFrameMs: (r: Observation) => r.firstFrameMs,
  beforeDrawMs: (r: Observation) => r.firstFrameMs - r.uploadAndDrawMs,
  drawMs: (r: Observation) => r.uploadAndDrawMs,
  repeatDrawMs: (r: Observation) => r.repeatDrawMs,
  gpuProcessCpuMs: (r: Observation) => r.gpuCpuMs,
}
type Metric = keyof typeof metrics
const cell = (runs: Observation[], { view, mode, cache }: Cell) =>
  runs.filter(r => r.view === view && r.mode === mode && r.cache === cache).sort((a, b) => a.round - b.round)

/** b minus a, matched by round. `slower` counts rounds where b took longer. */
function paired(a: Observation[], b: Observation[], read: (r: Observation) => number) {
  const deltas = b.map((r, i) => {
    if (a[i].round !== r.round) throw new Error('Unmatched rounds')
    return read(r) - read(a[i])
  })
  return { median: median(deltas), ci95: medianInterval(deltas), slower: deltas.filter(d => d > 0).length, n: deltas.length }
}
const each = <K extends string, V>(keys: readonly K[], value: (key: K) => V) =>
  Object.fromEntries(keys.map(key => [key, value(key)])) as Record<K, V>
const metricNames = Object.keys(metrics) as Metric[]

function compare(runs: Observation[], view: Cell['view'], cache: Cell['cache']) {
  const [eager, lazy] = modes.map(mode => cell(runs, { view, mode, cache }))
  return {
    ...each(modes, mode => each(metricNames, m => summarize(cell(runs, { view, mode, cache }).map(metrics[m])))),
    lazyMinusEager: each(metricNames, m => paired(eager, lazy, metrics[m])),
  }
}

function phaseTable(mode: Cell['mode'], cache: Cell['cache']) {
  const rows = cell(rotated, { view: 'probed', mode, cache }).map(r => phases(r.diagnosis!))
  const { critical, within } = rows[0]
  return {
    total: summarize(rows.map(r => r.total)),
    critical: each(Object.keys(critical) as (keyof typeof critical)[], key => summarize(rows.map(r => r.critical[key]))),
    within: each(Object.keys(within) as (keyof typeof within)[], key => summarize(rows.map(r => r.within[key]))),
  }
}

function trace(mode: Cell['mode'], cache: Cell['cache']) {
  const rows = cell(rotated, { view: 'traced', mode, cache }).map(r => r.trace!)
  return {
    rendererWaitMs: summarize(rows.map(r => r.readPixels.ms)), rendererCpuMs: summarize(rows.map(r => r.readPixels.cpu)),
    deviceFinishMs: summarize(rows.map(r => r.finish.ms)), gpuMainCpuMs: summarize(rows.map(r => r.finish.cpu)),
  }
}

/** The committed batches, recomputed from their CSV rows. */
async function history(stage: string, file: string) {
  const rows = (await Bun.file(`${import.meta.dir}/../../results/${file}`).text()).trim().split('\n').slice(1).map(l => l.split(','))
  const pick = (mode: string, cache: string) => {
    const runs = rows.filter(r => r[0] === `Vehicle ${mode}` && r[1] === cache)
    return {
      firstFrameMs: summarize(runs.map(r => +r[3])), drawMs: summarize(runs.map(r => +r[4])),
      beforeDrawMs: summarize(runs.map(r => +r[3] - +r[4])),
    }
  }
  return { stage, ...each(caches, cache => {
    const [eager, lazy] = [pick('eager', cache), pick('lazy', cache)]
    return { eager, lazy, lazyVersusEager: lazy.firstFrameMs.median / eager.firstFrameMs.median - 1 }
  }) }
}

const commandLists = each(modes, mode => {
  const counts: Record<string, number> = {}
  for (const r of rotated) if (r.diagnosis && r.mode === mode) {
    const [hash] = r.diagnosis.frame.sequence
    counts[hash] = (counts[hash] ?? 0) + 1
  }
  return counts
})

const { gpu, browser, machine, power, sequences } = files.rotated.data
const summary = {
  raw: each(['rotated', 'contended', 'overloaded'] as const, s => files[s].name),
  environment: { gpu, browser, machine, power },
  history: [await history('Stage 1', 'samples.csv'), await history('Stage 2', 'stage-2-samples.csv')],
  rotated: each(views, view => each(caches, cache => compare(rotated, view, cache))),
  contended: compare(contended, 'plain', 'cold'),
  overloaded: compare(overloaded, 'plain', 'cold'),
  phases: each(modes, mode => each(caches, cache => phaseTable(mode, cache))),
  trace: each(modes, mode => each(caches, cache => trace(mode, cache))),
  phasesLazyMinusEager: each(caches, cache => {
    const [eager, lazy] = modes.map(mode => cell(rotated, { view: 'probed', mode, cache }))
    return each(['load', 'wait', 'render', 'readback'] as const, key => paired(eager, lazy, r => phases(r.diagnosis!).critical[key]))
  }),
  observerEffect: each(['probed', 'traced'] as const, view => each(caches, cache => each(modes, mode =>
    each(['firstFrameMs', 'beforeDrawMs', 'drawMs'] as const, m =>
      paired(cell(rotated, { view: 'plain', mode, cache }), cell(rotated, { view, mode, cache }), metrics[m]))))),
  machineCoresBusyDuringOpen: {
    rotated: summarize(rotated.map(r => r.cores)), rotatedBeforeOpen: summarize(rotated.map(r => r.otherCores)),
    contended: summarize(contended.map(r => r.cores)), overloaded: summarize(overloaded.map(r => r.cores)),
  },
  commandLists, commandCounts: each(Object.keys(sequences), hash => sequences[hash].length),
}
await Bun.write(`${folder}summary.json`, JSON.stringify(summary, (_, v) => typeof v === 'number' ? +v.toFixed(3) : v, 2) + '\n')

const order = ['load', 'wait', 'render', 'readback', 'rest', 'network', 'text', 'json', 'parseStart', 'parser', 'geometry', 'image',
  'hierarchy', 'upload', 'compile', 'state', 'renderJs']
const header = ['study', 'round', 'position', 'view', 'mode', 'cache', 'startedAt', ...metricNames, 'coresBefore', 'coresDuring',
  ...order.map(name => name + 'Ms'), 'rendererWaitMs', 'deviceFinishMs', 'commandList']
const rows = [['rotated', rotated], ['contended', contended], ['overloaded', overloaded]] as const
await Bun.write(`${folder}samples.csv`, [header, ...rows.flatMap(([study, runs]) => runs.map(r => {
  const split = r.diagnosis && phases(r.diagnosis), values: Record<string, number> = { ...split?.critical, ...split?.within }
  const number = (value?: number) => value === undefined ? '' : value.toFixed(2)
  return [study, r.round, r.position, r.view, r.mode, r.cache, r.startedAt, ...metricNames.map(m => number(metrics[m](r))),
    number(r.otherCores), number(r.cores), ...order.map(name => number(values[name])),
    number(r.trace?.readPixels.ms), number(r.trace?.finish.ms), r.diagnosis?.frame.sequence[0] ?? '']
}))].map(row => row.join(',')).join('\n') + '\n')

const f = (n: number) => n.toFixed(1)
const spread = (s: ReturnType<typeof summarize>) => `${f(s.median)} / ${f(s.p95)} / ${f(s.min)} / ${f(s.max)}`
console.log('median / p95 / min / max, ms')
for (const [label, data] of [...views.flatMap(v => caches.map(c => [`${v} ${c}`, summary.rotated[v][c]] as const)),
  ['contended cold', summary.contended] as const, ['overloaded cold', summary.overloaded] as const]) {
  for (const m of metricNames) {
    const d = data.lazyMinusEager[m]
    console.log(label.padEnd(15), m.padEnd(16), 'eager', spread(data.eager[m]).padEnd(30), 'lazy', spread(data.lazy[m]).padEnd(30),
      'lazy-eager', f(d.median), `[${d.ci95.map(f)}]`, `${d.slower}/${d.n}`)
  }
}
for (const mode of modes) for (const cache of caches) {
  const { total, critical, within } = summary.phases[mode][cache]
  console.log(`\nphases ${mode} ${cache} total ${spread(total)}`)
  for (const [name, s] of Object.entries({ ...critical, ...within })) console.log(' ', name.padEnd(11), spread(s))
}
console.log(JSON.stringify({ trace: summary.trace, phasesLazyMinusEager: summary.phasesLazyMinusEager, observer: summary.observerEffect, cores: summary.machineCoresBusyDuringOpen, commandLists }, (_, v) => typeof v === 'number' ? +v.toFixed(2) : v))
