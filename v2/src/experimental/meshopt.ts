import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { SelectionError } from './contract'

export interface Compression {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride: number
  count: number
  mode: string
  filter?: string
}
export interface View {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
  extensions?: Record<string, unknown>
}

export function meshopt(view: View) {
  for (const name of ['EXT_meshopt_compression', 'KHR_meshopt_compression']) {
    const data = view.extensions?.[name] as Compression | undefined
    if (data) return { name, data }
  }
}

// The uncompressed layout can refer to a URI-less placeholder. It is
// safe only when every reference has an independent required source.
export function validateBuffers(json: {
  buffers?: { uri?: string; byteLength: number }[]
  bufferViews?: View[]
  extensionsRequired?: string[]
}) {
  const { buffers = [], bufferViews = [], extensionsRequired = [] } = json
  buffers.forEach((buffer, index) => {
    if (buffer.uri !== undefined) return
    const views = bufferViews.filter(v => v.buffer === index)
    if (views.length && views.every(v => {
      const ext = meshopt(v)
      return ext && extensionsRequired.includes(ext.name) && buffers[ext.data.buffer]?.uri !== undefined
        && (v.byteOffset ?? 0) + v.byteLength <= buffer.byteLength
    }) && !bufferViews.some(v => meshopt(v)?.data.buffer === index)) return
    throw new SelectionError('UNSUPPORTED', 'embedded buffer')
  })
}

export function missingMeshopt() {
  return new SelectionError('UNSUPPORTED', 'setMeshoptDecoder must be called before loading compressed files')
}

// Only animation views are decoded here. Geometry goes through Three's
// extension plugin. The packed buffer stays reusable by other live clips.
export async function decodeMotion(loader: GLTFLoader, views: Map<number, Compression>, buffers: Map<number, ArrayBuffer>) {
  const decoder = loader.meshoptDecoder
  if (!decoder?.supported) throw missingMeshopt()
  const data = new Map<number, Uint8Array>()
  await Promise.all([...views].map(async ([index, view]) => {
    const { count, byteStride, mode, filter, buffer, byteOffset = 0, byteLength } = view
    const bytes = new Uint8Array(buffers.get(buffer)!, byteOffset, byteLength)
    if (decoder.decodeGltfBufferAsync) {
      data.set(index, await decoder.decodeGltfBufferAsync(count, byteStride, bytes, mode, filter))
    } else {
      await decoder.ready
      const target = new Uint8Array(count * byteStride)
      decoder.decodeGltfBuffer(target, count, byteStride, bytes, mode, filter)
      data.set(index, target)
    }
  }))
  return data
}
