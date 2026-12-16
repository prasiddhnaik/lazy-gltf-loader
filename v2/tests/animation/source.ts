// Expected values read straight from the glTF files with no Three.js involved,
// following the interpolation formulas in appendix C of the glTF 2.0 specification.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Capture } from './compare'

type Path = 'translation' | 'rotation' | 'scale' | 'weights'
interface Document {
  accessors: { bufferView: number; byteOffset?: number; count: number; componentType: number; type: 'SCALAR' | 'VEC3' | 'VEC4' }[]
  bufferViews: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[]
  buffers: { uri: string; byteLength: number }[]
  nodes: { name?: string; mesh?: number }[]
  meshes?: { primitives: unknown[] }[]
  animations: {
    name?: string
    samplers: { input: number; output: number; interpolation?: 'LINEAR' | 'STEP' | 'CUBICSPLINE' }[]
    channels: { sampler: number; target: { node?: number; path: Path } }[]
  }[]
}
interface Channel { node: number; path: Path; mode: string; times: number[]; keys: number[][] }

const property = { translation: 'position', rotation: 'quaternion', scale: 'scale', weights: 'morphTargetInfluences' }
const unit = (q: number[]) => q.map(v => v / Math.hypot(...q))

export async function readSource(url: string) {
  const path = join(import.meta.dirname, url.startsWith('/examples/') ? '../../..' : '..', url)
  const json = JSON.parse(await readFile(path, 'utf8')) as Document
  const buffers = await Promise.all(json.buffers.map(({ uri }) => readFile(join(path, '..', uri))))

  function read(index: number) {
    const { bufferView, byteOffset = 0, count, componentType, type } = json.accessors[index], view = json.bufferViews[bufferView]
    if (componentType !== 5126 || view.byteStride) throw new Error('Only packed float keyframes are supported')
    const start = (view.byteOffset ?? 0) + byteOffset
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[type]
    return Array.from({ length: count }, (_, i) =>
      Array.from({ length: width }, (_, j) => buffers[view.buffer].readFloatLE(start + (i * width + j) * 4)))
  }
  function channels(clip: number): Channel[] {
    const { samplers, channels } = json.animations[clip]
    return channels.filter(c => c.target.node !== undefined).map(({ sampler, target: { node, path } }) => {
      const { input, output, interpolation: mode = 'LINEAR' } = samplers[sampler], times = read(input).flat()
      const rows = mode === 'CUBICSPLINE' ? times.length * 3 : times.length, flat = read(output).flat(), size = flat.length / rows
      return { node: node!, path, mode, times, keys: Array.from({ length: rows }, (_, i) => flat.slice(i * size, (i + 1) * size)) }
    })
  }

  return {
    json,
    channels,
    /** Every key, every midpoint of adjacent keys and one time past the end. Cubic samplers
     * add quarter points, because a spline with zero tangents equals linear at the middle. */
    times(clip: number, quarters = true) {
      const all = channels(clip).flatMap(({ times, mode }) => [...times, ...times.slice(1).flatMap((b, i) => {
        const a = times[i]
        return [(a + b) / 2, ...mode === 'CUBICSPLINE' && quarters ? [a + (b - a) / 4] : []]
      })])
      const sorted = [...new Set(all)].sort((a, b) => a - b)
      return [...sorted, sorted.at(-1)! + 0.25]
    },
    /** Replace everything the document dictates in a stock capture with source values. */
    expected(clip: number, stock: Capture): Capture {
      const list = channels(clip), bound = (node: number) => node in stock.samples[0].nodes
      const copies = ({ node, path }: Channel) => path === 'weights' ? json.meshes![json.nodes[node].mesh!].primitives.length : 1
      return {
        ...stock,
        clip: json.animations[clip].name ?? `animation_${clip}`,
        duration: Math.max(...list.flatMap(c => c.times)),
        bindings: list.flatMap(c => Array<string>(copies(c)).fill(`${bound(c.node) ? c.node : '?'}.${property[c.path]}`)).sort(),
        samples: stock.samples.map(({ time, nodes }) => {
          const next = { ...nodes }
          for (const c of list) {
            if (!bound(c.node)) continue
            const value = evaluate(c, time)
            next[c.node] = { ...next[c.node], [c.path]: c.path === 'weights' ? Array(copies(c)).fill(value) : value }
          }
          return { time, nodes: next }
        }),
      }
    },
    /** Keyframe bytes in each buffer, counting each shared view once. */
    keyframeBytes() {
      const used = new Set(json.animations.flatMap(a => a.samplers.flatMap(s => [s.input, s.output])).map(i => json.accessors[i].bufferView))
      return Object.fromEntries(json.buffers.map(({ uri, byteLength }, buffer) => [uri, {
        keyframes: [...used].map(i => json.bufferViews[i]).filter(v => v.buffer === buffer).reduce((sum, v) => sum + v.byteLength, 0),
        total: byteLength,
      }]))
    },
  }
}

export function evaluate({ times, keys, mode, path }: Channel, time: number): number[] {
  const cubic = mode === 'CUBICSPLINE', vertex = (i: number) => keys[cubic ? i * 3 + 1 : i]
  const last = times.length - 1, i = times.filter(t => t <= time).length - 1
  if (i < 0) return vertex(0)
  if (i === last || mode === 'STEP') return vertex(i)
  const span = times[i + 1] - times[i], t = (time - times[i]) / span, a = vertex(i), b = vertex(i + 1)
  if (cubic) {
    const out = keys[i * 3 + 2], into = keys[i * 3 + 3]
    const value = a.map((v, k) => (2 * t ** 3 - 3 * t ** 2 + 1) * v + span * (t ** 3 - 2 * t ** 2 + t) * out[k]
      + (-2 * t ** 3 + 3 * t ** 2) * b[k] + span * (t ** 3 - t ** 2) * into[k])
    return path === 'rotation' ? unit(value) : value
  }
  if (path !== 'rotation') return a.map((v, k) => v + (b[k] - v) * t)
  const dot = a.reduce((sum, v, k) => sum + v * b[k], 0), theta = Math.acos(Math.min(1, Math.abs(dot)))
  const direction = dot < 0 ? -1 : 1
  if (theta < 1e-6) return unit(a.map((v, k) => v + (direction * b[k] - v) * t))
  return unit(a.map((v, k) => (Math.sin((1 - t) * theta) * v + direction * Math.sin(t * theta) * b[k]) / Math.sin(theta)))
}
