import { median, medianInterval } from '../investigation/stats'
import { groupBy } from '../dashboard/stats'
import type { Trial } from './summary'

/** Compare like-for-like rounds, preserving slow rounds and both tails. */
export function contrasts(rows: Trial[]) {
  const pairs = []
  for (const group of groupBy(rows, r => [r.model,r.network,r.cache])) {
    const { model, network, cache } = group[0]
    for (const other of ['stock','split']) {
      const lazy = group.filter(r => r.mode === 'lazy')
      const reference = group.filter(r => r.mode === other)
      const metric = (read: (trial: Trial) => number) => {
        const deltas = lazy.map((r, i) => read(r) - read(reference[i]))
        return { median: median(deltas), firstHalf: median(deltas.slice(0, 10)), secondHalf: median(deltas.slice(10)),
          interval: medianInterval(deltas), faster: deltas.filter(x => x < 0).length }
      }
      pairs.push({ model, network, cache, other, initial: metric(t => t.initialMs),
        activation: metric(t => t.activationMs!), sum: metric(t => t.initialMs + t.activationMs!) })
    }
  }
  return pairs
}
