import type { Object3D, Skeleton } from 'three'
import type { Resource } from './contract'

// Internal boundary. A branch is an excluded subtree with a stable source ID.
// The initial scene is a permanent owner until dispose, never a removable root.
export interface BranchHooks {
  initial: Object3D
  read(id: number, signal: AbortSignal): Promise<Object3D>
  mount(id: number, root: Object3D): void
  /** Invalidate parser and node indexes on release or abandoned request. */
  invalidate(id: number): void
  /** Dispose the resource only if it belongs to this session. */
  free(resource: Resource): void
  freeSkeleton?(skeleton: Skeleton): void
  /** Wrap one physical read through mount, including manager notifications. */
  run(id: number, work: () => Promise<Object3D>): Promise<Object3D>
}

export interface BranchLifecycle {
  load(id: number, signal?: AbortSignal): Promise<Object3D>
  detach(id: number): void
  release(id: number): void
  dispose(): void
}

export type CreateLifecycle = (hooks: BranchHooks) => BranchLifecycle
