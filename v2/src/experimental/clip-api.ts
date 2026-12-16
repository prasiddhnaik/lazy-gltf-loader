import type { AnimationClip, Object3D } from 'three'
import type { GLTFLoader, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'

/** A zero-based animation index or exact clip name. */
export type ClipSelector = string | number
export interface ClipOptions { signal?: AbortSignal }
export interface ClipStats {
  clips: number
  pending: number
  /** Distinct binary buffers retained by clips, including shared scene buffers. */
  buffers: number
  bytes: number
}
export interface ClipTiming {
  index: number
  /** Synchronous target resolution, accessor decoding and clip construction after buffer I/O. */
  constructionMs: number
}
export interface ClipAPI {
  /** Names in original order. An unnamed clip i uses animation_i. */
  readonly clipNames: readonly string[]
  loadClip(selector: ClipSelector, options?: ClipOptions): Promise<AnimationClip>
  /** Defaults to all clips. Preserve caller order, including repeated selectors. */
  loadClips(selectors?: readonly ClipSelector[], options?: ClipOptions): Promise<AnimationClip[]>
  /** Drop session ownership. Stop/uncache actions on application-owned mixers separately. */
  releaseClip(selector: ClipSelector): void
  getClipStats(): ClipStats
}

// Private boundary between clip storage and the r187 scene adapter.
/** @internal */
export interface ClipContext {
  json: GLTFParser['json']
  loader: GLTFLoader
  path: string
  /** Stateless prototype only. Do not keep an obsolete scene parser alive. */
  parserPrototype: GLTFParser
  getNodeById(id: number): Object3D | undefined
  /** Already requested by the scene. Never initiate a transfer here. */
  sharedBuffer(id: number): Promise<ArrayBuffer> | undefined
  /** Wrap one physical clip build for the supplied LoadingManager. */
  run<T>(work: () => Promise<T>): Promise<T>
  onClipBuilt?: (timing: ClipTiming) => void
}

/** @internal */
export interface ClipStore extends ClipAPI {
  /** Share a pending or complete read. A scene consumer takes over its lifetime. */
  retainForScene(id: number): Promise<ArrayBuffer> | undefined
  /** Called before source IDs leave the live tree. Retire affected clips and pending requests. */
  invalidate(ids: Iterable<number>): void
  dispose(): void
}
/** @internal */
export type CreateClips = (context: ClipContext) => ClipStore
