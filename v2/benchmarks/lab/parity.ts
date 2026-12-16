import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import type { Observation } from '../investigation/vehicle.study'
import { phases, summarize, medianInterval } from '../investigation/stats'

// Hardware control for attributing the Stage 2 anomaly. Unlike the larger
// matrix, this uses the unmodified Stage 2 viewer, camera, file and 256 px draw.
const path = process.argv[2]
assert(path, 'Pass an output/parity/hardware-*.json file')
const { runs, ...environment }: { runs: Observation[]; [key: string]: unknown } = await Bun.file(path).json()
const groups = []
for (const view of ['plain', 'probed']) for (const cache of ['cold','warm']) {
  const select = (mode: string) => runs.filter(r => r.phase === 'timed' && r.view === view && r.cache === cache && r.mode === mode)
  const eager = select('eager'), lazy = select('lazy')
  const pairs = lazy.map((r,i) => {
    assert.equal(r.round, eager[i].round)
    return r.firstFrameMs - eager[i].firstFrameMs
  })
  const stats = (trials: Observation[]) => {
    assert.equal(trials.length, 20)
    const details = trials.map(t => {
      if (!t.diagnosis) return {}
      const { critical, within } = phases(t.diagnosis)
      return { ...critical, ...within }
    }) as Record<string, number>[]
    const inside = Object.fromEntries(Object.keys(details[0]).map(k => [k, summarize(details.map(d => d[k]))]))
    return { first: summarize(trials.map(t => t.firstFrameMs)), draw: summarize(trials.map(t => t.uploadAndDrawMs)),
      beforeDraw: summarize(trials.map(t => t.firstFrameMs - t.uploadAndDrawMs)), ...inside }
  }
  groups.push({ cache, view, eager: stats(eager), lazy: stats(lazy), paired: summarize(pairs), interval: medianInterval(pairs) })
}
const output = process.argv[3] ?? 'output/parity'
await Bun.write(output + '/viewer.json.gz', gzipSync(await Bun.file(path).bytes()))
await Bun.write(output + '/viewer-summary.json', JSON.stringify({ environment, groups }, null, 2) + '\n')
for (const g of groups) console.log(g.view, g.cache, g.eager.first.median, g.lazy.first.median, g.paired.median, g.interval)
