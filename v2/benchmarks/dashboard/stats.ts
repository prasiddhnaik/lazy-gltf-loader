import type { Sample } from './contract'

export interface Summary { n: number; median: number; p95: number; min: number; max: number }

/** Nearest-rank p95, so every reported value except an even median was measured. */
export function summarize(values: readonly number[]): Summary | undefined {
  if (!values.length) return
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length
  return {
    n,
    median: (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2,
    p95: sorted[Math.ceil(n * 0.95) - 1],
    min: sorted[0],
    max: sorted[n - 1],
  }
}

const decimals = (value: number) => value.toLocaleString('en-US', {
  maximumFractionDigits: Math.abs(value) < 10 ? 2 : Math.abs(value) < 1000 ? 1 : 0,
})
export const ms = (value: number) => `${decimals(value)} ms`
export const count = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 1 })
export function bytes(value: number) {
  const [size, unit] = value >= 1e6 ? [1e6, 'MB'] : value >= 1e3 ? [1e3, 'kB'] : [1, 'B']
  return `${decimals(value / size)} ${unit}`
}

export interface Metric {
  key: string
  label: string
  /** Neighbours with the same group are set together in the comparison. */
  group: string
  values(sample: Sample): readonly number[]
  format(value: number): string
  note?: string
}

const one = (key: Exclude<keyof Sample, 'model' | 'mode' | 'cache' | 'network' | 'renderer' | 'acceleration' | 'frameMs'>) =>
  (sample: Sample) => sample[key] === null ? [] : [sample[key]]
const estimate = 'An estimate from buffer and texture sizes, not a reading from the GPU driver.'

export const metrics: readonly Metric[] = [
  { key: 'initialMs', label: 'Initial view', group: 'Time', values: one('initialMs'), format: ms },
  { key: 'activationMs', label: 'Activation', group: 'Time', values: one('activationMs'), format: ms },
  { key: 'initialBytes', label: 'Downloaded for initial view', group: 'Transferred', values: one('initialBytes'), format: bytes },
  { key: 'activationBytes', label: 'Downloaded for activation', group: 'Transferred', values: one('activationBytes'), format: bytes },
  { key: 'fps', label: 'Frames per second', group: 'Rendering', values: one('fps'), format: count, note: 'Higher is better, so the slow end is the minimum, not p95.' },
  { key: 'frameMs', label: 'Frame time', group: 'Rendering', values: sample => sample.frameMs, format: ms, note: 'Every frame from every matching sample, pooled.' },
  { key: 'geometryBytes', label: 'Geometry memory (estimate)', group: 'Memory estimate', values: one('geometryBytes'), format: bytes, note: estimate },
  { key: 'textureBytes', label: 'Texture memory (estimate)', group: 'Memory estimate', values: one('textureBytes'), format: bytes, note: estimate },
  { key: 'geometries', label: 'Geometry count', group: 'Counts', values: one('geometries'), format: count },
  { key: 'textures', label: 'Texture count', group: 'Counts', values: one('textures'), format: count },
  { key: 'drawCalls', label: 'Draw calls', group: 'Counts', values: one('drawCalls'), format: count },
  { key: 'triangles', label: 'Triangles', group: 'Counts', values: one('triangles'), format: count },
]

/** Signed change against stock. Undefined when stock is zero, because no ratio exists. */
export function change(value: number, stock: number): string | undefined {
  if (!stock) return
  const percent = Math.round((value / stock - 1) * 100)
  return percent === 0 ? 'same as stock' : `${percent < 0 ? '−' : '+'}${Math.abs(percent).toLocaleString('en-US')}%`
}

export const conditions = ['cache', 'network', 'acceleration', 'renderer'] as const
export type Condition = (typeof conditions)[number]

/** Show a label only as reported. A missing one is never guessed. */
export const reported = (sample: Sample, key: Condition) => sample[key] || 'not reported'

/** Samples taken under different conditions must never share a median. */
export function groupBy<T>(items: readonly T[], key: (item: T) => readonly string[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = JSON.stringify(key(item)), group = groups.get(id)
    if (group) group.push(item)
    else groups.set(id, [item])
  }
  return [...groups.values()]
}
