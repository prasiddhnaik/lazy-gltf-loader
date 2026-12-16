import type { Call, Diagnosis } from './observer'

const ascending = (values: readonly number[]) => [...values].sort((a, b) => a - b)
export function median(values: readonly number[]) {
  const sorted = ascending(values), middle = sorted.length / 2
  return (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2
}
/** Nearest rank. With 20 values p95 is the 19th, so one outlier shows only in max. */
export const p95 = (values: readonly number[]) => ascending(values)[Math.ceil(values.length * 0.95) - 1]
export const summarize = (values: readonly number[]) => ({
  n: values.length, median: median(values), p95: p95(values), min: Math.min(...values), max: Math.max(...values),
})

/** Percentile bootstrap of a median. The seed is fixed so reports can be regenerated. */
export function medianInterval(values: readonly number[], resamples = 10_000): [number, number] {
  let state = 1
  const random = () => (state = state * 48271 % 2147483647) / 2147483647
  const medians = ascending(Array.from({ length: resamples }, () =>
    median(values.map(() => values[Math.floor(random() * values.length)]))))
  return [medians[Math.floor(resamples * 0.025)], medians[Math.ceil(resamples * 0.975) - 1]]
}

/** Time covered by at least one interval inside [from, to]. Concurrent work counts once. */
export function covered(intervals: readonly { start: number; end: number }[], from = -Infinity, to = Infinity) {
  let total = 0, reached = from
  for (const { start, end } of [...intervals].sort((a, b) => a.start - b.start)) {
    const stop = Math.min(end, to)
    if (stop <= Math.max(start, reached)) continue
    total += stop - Math.max(start, reached)
    reached = stop
  }
  return total
}

export const views = ['plain', 'probed', 'traced'] as const
export const modes = ['eager', 'lazy'] as const
export const caches = ['cold', 'warm'] as const
export interface Cell { view: (typeof views)[number]; mode: (typeof modes)[number]; cache: (typeof caches)[number] }

/** Eager and lazy always run back to back. Who goes first alternates every round,
 * and each pair moves through every position, so drift lands on both modes. */
export function schedule(round: number, pairs = views.flatMap(view => caches.map(cache => ({ view, cache })))): Cell[] {
  return pairs.map((_, i) => (i + round) % pairs.length).flatMap(pair => {
    const order = (round + pair) % 2 ? [...modes].reverse() : modes
    return order.map(mode => ({ ...pairs[pair], mode }))
  })
}

const group = (name: string) => {
  if (name === 'readPixels') return 'readback'
  if (/^(buffer(Sub)?Data|(compressed)?tex(Sub)?(Image|Storage))/i.test(name)) return 'upload'
  return /shader|program|uniformlocation|attriblocation|getactive/i.test(name) && name !== 'useProgram' ? 'compile' : 'state'
}

/** Critical-path phases add up to `total`. Entries under `within` overlap each other and their phase. */
export function phases({ begin, attached, frame, spans, network }: Diagnosis) {
  const gl = (kind: string) => frame.calls.filter((c: Call) => group(c.name) === kind).reduce((sum, c) => sum + c.ms, 0)
  const named = (test: RegExp) => spans.filter(s => s.start >= begin && s.start < attached && test.test(s.name))
  const union = (test: RegExp) => covered(named(test), begin, attached)
  const render = frame.renderEnd - frame.renderStart, readback = gl('readback')
  const load = attached - begin, wait = frame.start - attached, total = frame.end - begin
  const geometry = named(/load(BufferView|Accessor|Geometries)$/), meshes = named(/loadMesh$/)
  return {
    total,
    critical: { load, wait, render, readback, rest: total - load - wait - render - readback },
    within: {
      network: covered(network, begin, attached),
      text: union(/^TextDecoder/),
      json: union(/^JSON/),
      parseStart: union(/^GLTFLoader\.parse/),
      parser: union(/loadScene$/),
      geometry: covered(geometry, begin, attached),
      image: union(/^createImageBitmap$/),
      hierarchy: attached - Math.max(...meshes.map(s => s.end)),
      upload: gl('upload'),
      compile: gl('compile'),
      state: gl('state'),
      renderJs: render - gl('upload') - gl('compile') - gl('state'),
    },
  }
}
