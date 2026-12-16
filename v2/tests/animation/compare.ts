// Pure data in, report out: runs in the browser, Playwright and Bun.
export type Numbers = readonly number[]

export interface NodePose {
  translation: Numbers
  rotation: Numbers
  scale: Numbers
  /** One list per morphed primitive. Empty when the node has no morph targets. */
  weights: readonly Numbers[]
  /** World positions of each skinned or morphed primitive after deformation. */
  vertices: readonly Numbers[]
}

/** Every record is keyed by original glTF node ID. */
export interface Capture {
  clip: string
  duration: number
  /** One `node.property` per track, sorted. `?` marks a track without a target. */
  bindings: readonly string[]
  /** Joint node IDs per skinned node. -1 marks a bone outside the captured nodes. */
  joints: Readonly<Record<number, Numbers>>
  samples: readonly { time: number; nodes: Readonly<Record<number, NodePose>> }[]
}

/** Frozen before the first pose was captured. Absolute, in scene units, radians or seconds. */
export const tolerances = Object.freeze({
  duration: 1e-6,
  translation: 1e-6,
  rotation: 1e-5,
  /** Quaternion length, so an unnormalized rotation cannot pass on its angle. */
  length: 1e-5,
  scale: 1e-6,
  weights: 1e-6,
  vertices: 1e-5,
})
type Measure = keyof typeof tolerances

export interface Mismatch {
  kind: Measure | 'clip' | 'bindings' | 'joints' | 'samples' | 'time' | 'nodes' | 'shape'
  time?: number
  node?: number
  expected: unknown
  actual: unknown
  delta?: number
}

export interface Comparison {
  equal: boolean
  /** Numeric comparisons made. An empty reference throws instead of passing. */
  compared: number
  /** Largest finite difference seen per measure. */
  largest: Record<Measure, number>
  mismatches: Mismatch[]
}

const length = (q: Numbers) => Math.hypot(...q)

/** Rotation between two quaternions in radians. q and -q are the same rotation.
 * atan2 stays accurate near zero, where acos of a float32 dot product does not. */
export function angle(a: Numbers, b: Numbers) {
  const x = a.map(v => v / length(a)), y = b.map(v => v / length(b))
  const apart = Math.hypot(...x.map((v, i) => v - y[i])), sum = Math.hypot(...x.map((v, i) => v + y[i]))
  return 4 * Math.atan2(Math.min(apart, sum), Math.max(apart, sum))
}

const farthest = (a: Numbers, b: Numbers) => a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Compare a candidate with the stock reference at identical sample times.
 * `nodes` limits poses, joints and bindings to the named source IDs, for a
 * candidate that has not mounted every branch. Every ID must be in the reference.
 */
export function compareAnimation(expected: Capture, actual: Capture, nodes?: Numbers): Comparison {
  const mismatches: Mismatch[] = []
  const largest = { duration: 0, translation: 0, rotation: 0, length: 0, scale: 0, weights: 0, vertices: 0 }
  let compared = 0
  const wanted = (id: string) => !nodes || nodes.includes(Number(id))
  const ids = (poses: object) => Object.keys(poses).filter(wanted)
  const bound = (c: Capture) => c.bindings.filter(b => b.startsWith('?') || wanted(b.split('.')[0]))
  const joined = (c: Capture) => Object.entries(c.joints).filter(([id]) => wanted(id))

  if (!expected.samples.length || nodes?.length === 0) throw new Error('Nothing to compare')
  for (const { nodes: poses } of expected.samples) {
    if (!ids(poses).length || nodes?.some(id => !(id in poses))) throw new Error('Reference lacks a requested node')
  }

  const exact = (kind: Mismatch['kind'], a: unknown, b: unknown, at = {}) => {
    const equal = same(a, b)
    if (!equal) mismatches.push({ kind, ...at, expected: a, actual: b })
    return equal
  }
  // NaN fails because the test is for success, not for excess.
  const near = (kind: Measure, delta: number, a: unknown, b: unknown, at = {}) => {
    compared++
    if (Number.isFinite(delta)) largest[kind] = Math.max(largest[kind], delta)
    if (!(delta <= tolerances[kind])) mismatches.push({ kind, ...at, expected: a, actual: b, delta })
  }

  exact('clip', expected.clip, actual.clip)
  near('duration', Math.abs(expected.duration - actual.duration), expected.duration, actual.duration)
  exact('bindings', bound(expected), bound(actual))
  exact('joints', joined(expected), joined(actual))
  exact('samples', expected.samples.length, actual.samples.length)

  expected.samples.forEach(({ time, nodes: poses }, i) => {
    const other = actual.samples[i]
    if (!other || !exact('time', time, other.time, { time })) return
    exact('nodes', ids(poses), ids(other.nodes), { time })
    for (const id of ids(poses)) {
      const a = poses[Number(id)], b = other.nodes[Number(id)], at = { time, node: Number(id) }
      if (!b) continue
      const shape = (p: NodePose) =>
        [p.translation.length, p.rotation.length, p.scale.length, p.weights.map(w => w.length), p.vertices.map(v => v.length)]
      if (!exact('shape', shape(a), shape(b), at)) continue
      near('translation', farthest(a.translation, b.translation), a.translation, b.translation, at)
      near('rotation', angle(a.rotation, b.rotation), a.rotation, b.rotation, at)
      near('length', Math.abs(length(a.rotation) - length(b.rotation)), a.rotation, b.rotation, at)
      near('scale', farthest(a.scale, b.scale), a.scale, b.scale, at)
      a.weights.forEach((w, p) => near('weights', farthest(w, b.weights[p]), w, b.weights[p], at))
      a.vertices.forEach((v, p) => near('vertices', farthest(v, b.vertices[p]), v, b.vertices[p], at))
    }
  })
  return { equal: !mismatches.length, compared, largest, mismatches }
}
