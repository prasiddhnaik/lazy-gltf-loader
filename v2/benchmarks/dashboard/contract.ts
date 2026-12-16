// Common interface between the measurement engine, dashboard and test double.
// The dashboard only displays what they return. It never times anything itself.
export const modes = ['stock', 'lazy', 'split'] as const
export type Mode = (typeof modes)[number]
export const modeNames: Record<Mode, string> = { stock: 'Stock', lazy: 'Lazy v2', split: 'Separate GLB' }

export interface Model {
  id: string
  label: string
  /** A .gltf for every loader, or a single .glb for stock only. */
  url: string
  /** Exact source name of the part loaded on activation. Empty means stock only. */
  optional: string
  /** Hide the initial scene once the optional part is shown. */
  swap?: boolean
  uncached?: boolean
  fileSizes?: Record<string, number>
  base?: string
  detail?: string
  /** Normalized path relative to the glTF, mapped to its object URL. */
  resources?: Record<string, string>
}

export interface Sample {
  model: string
  mode: Mode
  cache: string
  network: string
  renderer: string
  acceleration: string
  initialMs: number
  activationMs: number | null
  initialBytes: number
  activationBytes: number
  fps: number
  frameMs: number[]
  geometryBytes: number
  textureBytes: number
  geometries: number
  textures: number
  drawCalls: number
  triangles: number
}

export interface Lab {
  run(model: Model, mode: Mode, canvas: HTMLCanvasElement): Promise<Sample>
  dispose(): void
}

export const getLab = () => (window as Window & { lab?: Lab }).lab

const numbers = [
  'initialMs', 'initialBytes', 'activationBytes', 'fps', 'geometryBytes', 'textureBytes',
  'geometries', 'textures', 'drawCalls', 'triangles',
] as const satisfies readonly (keyof Sample)[]

export function isSample(value: unknown): value is Sample {
  if (typeof value !== 'object' || value === null) return false
  const sample = value as Partial<Record<keyof Sample, unknown>>
  return typeof sample.model === 'string'
    && modes.includes(sample.mode as Mode)
    && numbers.every(key => Number.isFinite(sample[key]))
    && (sample.activationMs === null || Number.isFinite(sample.activationMs))
    && Array.isArray(sample.frameMs) && sample.frameMs.every(Number.isFinite)
}

export function isModel(value: unknown): value is Model {
  if (typeof value !== 'object' || value === null) return false
  const model = value as Partial<Record<keyof Model, unknown>>
  return [model.id, model.label, model.url, model.optional].every(field => typeof field === 'string')
}

/** Why a loader cannot run this model, or nothing when it can. */
export function blocked(model: Model, mode: Mode): string | undefined {
  if (mode === 'split') return model.base && model.detail ? undefined : 'Needs a base GLB and a detail GLB'
  if (!model.url) return 'Needs a .gltf or .glb model'
  if (mode === 'stock') return
  if (/\.glb$/i.test(model.url)) return 'Needs a .gltf. A single GLB can’t be split'
  return model.optional ? undefined : 'Needs a .gltf with an optional part chosen'
}
