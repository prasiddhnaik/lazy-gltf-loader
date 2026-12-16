import type { ClipAPI, ClipTiming } from './clip-api.js'
export type { ClipAPI, ClipOptions, ClipSelector, ClipStats, ClipTiming } from './clip-api.js'
import type { BufferGeometry, Group, Material, Object3D, Texture } from 'three'
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

export type Resource = BufferGeometry | Material | Texture

export interface OpenOptions {
  /** Non-overlapping optional roots. Use exact source names, before Three sanitizes them. */
  exclude: string[]
  /** Application assets that must survive release and disposal. */
  external?: Iterable<Resource>
  onClipBuilt?: (timing: ClipTiming) => void
}

/** Static glTF 2.0, one scene, external resources. Only excluded roots can
 * be detached or released. Descendants resolve while their root is mounted. */
export interface StaticSession {
  readonly scene: Group
  /** Look up an active source index without loading anything. Detached,
   * released, unknown and disposed nodes have no current binding. */
  getNodeById(id: number): Object3D | undefined
  /** Mount or return a live node. Failed resources can be retried. Aborting one
   * wait leaves other callers on the shared request. */
  loadNode(name: string, options?: { signal?: AbortSignal }): Promise<Object3D>
  /** Unmount but retain resources and identity. Cancel an unfinished load. */
  detach(name: string): void
  /** Forget an optional root. In-flight calls reject with RELEASED. */
  release(name: string): void
  /** Close the session and dispose owned resources. Safe to call repeatedly. */
  dispose(): void
}

export interface AnimationSession extends StaticSession, ClipAPI {}
export type Open = (url: string, options: OpenOptions) => Promise<AnimationSession>
export type CreateOpen = (loader: GLTFLoader) => Open

export class SelectionError extends Error {
  constructor(
    readonly code: 'MISSING' | 'AMBIGUOUS' | 'UNSUPPORTED' | 'DISPOSED' | 'RELEASED' | 'UNRESOLVED_TARGET',
    readonly selector = '',
    readonly ids: readonly number[] = [],
  ) {
    super([code, selector, ids.join(', ')].filter(Boolean).join(' '))
    this.name = 'SelectionError'
  }
}
