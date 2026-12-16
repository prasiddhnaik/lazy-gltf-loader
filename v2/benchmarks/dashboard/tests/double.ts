// TEST DOUBLE. Nothing here is measured. Every number is a fixed, made-up
// value that only exists to exercise the dashboard. Production never loads it.
import type { Lab, Mode, Model, Sample } from '../contract'

const figures: Record<Mode, Pick<Sample, 'initialMs' | 'activationMs' | 'initialBytes' | 'activationBytes'>> = {
  stock: { initialMs: 200, activationMs: 10, initialBytes: 300_000, activationBytes: 0 },
  lazy: { initialMs: 100, activationMs: 80, initialBytes: 120_000, activationBytes: 180_000 },
  split: { initialMs: 110, activationMs: 90, initialBytes: 130_000, activationBytes: 190_000 },
}

export function fakeSample(model: string, mode: Mode, turn = 0): Sample {
  return {
    model, mode, cache: 'double-cache', network: 'double-network', renderer: 'TEST DOUBLE, not a GPU', acceleration: 'none',
    ...figures[mode], initialMs: figures[mode].initialMs + turn * 10,
    fps: 60, frameMs: Array.from({ length: 60 }, (_, index) => index === 30 ? 33 + turn : 16 + index % 3),
    geometryBytes: 1_250_000, textureBytes: 4_000_000, geometries: 3, textures: 2, drawCalls: 4, triangles: 1234,
  }
}

interface Call { model: Model; mode: Mode; files: Record<string, number> }
/** Controls for the UI checks. Not declared globally, to leave the engine's own types alone. */
export interface Double { lab: Lab; calls: Call[]; live: number; overlap: boolean; broken?: Mode; holdMs: number }
const colors: Record<Mode, [number, number, number, number]> = {
  stock: [0.8, 0.35, 0.2, 1], lazy: [0.2, 0.4, 0.85, 1], split: [0, 0.6, 0.5, 1],
}

if (typeof window !== 'undefined') {
  const host = window as Window & Partial<Double> as Window & Double
  Object.assign(host, { calls: [], live: 0, overlap: false, holdMs: 0 })
  let busy = false
  const turns = new Map<string, number>()
  host.lab = {
    async run(model, mode, canvas) {
      host.overlap ||= busy || host.live > 0
      busy = true
      host.live++
      try {
        // Reading every URL proves that object URLs are valid during the run.
        const files: Record<string, number> = {}
        const urls = { url: model.url, base: model.base, detail: model.detail, ...model.resources }
        for (const [key, url] of Object.entries(urls)) if (url?.startsWith('blob:')) files[key] = (await (await fetch(url)).blob()).size
        host.calls.push({ model, mode, files })
        await new Promise(resolve => setTimeout(resolve, host.holdMs))
        if (host.broken === mode) throw new Error('UNSUPPORTED double failure')
        const gl = canvas.getContext('webgl2')
        if (!gl) throw new Error('No WebGL in the test browser')
        gl.clearColor(...colors[mode])
        gl.clear(gl.COLOR_BUFFER_BIT)
        const key = model.id + mode, turn = turns.get(key) ?? 0
        turns.set(key, turn + 1)
        return fakeSample(model.id, mode, turn)
      } finally {
        busy = false
      }
    },
    dispose() { host.live = 0 },
  }
}
