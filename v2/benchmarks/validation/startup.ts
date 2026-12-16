import { median, medianInterval } from '../investigation/stats'

// Decide before looking at the rerun. A practical match requires the whole
// paired 95% bootstrap interval to fit ±2 ms or ±5% of baseline, whichever
// is wider. This is a local comparison. Power and machine load still matter.
export function compareStartup(before: number[], after: number[]) {
  const margin = Math.max(2, median(before) * .05)
  const differences = after.map((ms, i) => ms - before[i])
  const [low, high] = medianInterval(differences)
  return { margin, low, high, delta: median(differences),
    status: low >= -margin && high <= margin ? 'within' :
      low > margin ? 'slower' : high < -margin ? 'faster' : 'inconclusive' }
}
