import { Skeleton, type Material, type Mesh, type Object3D, type Texture, type SkinnedMesh } from 'three'
import { SelectionError, type Resource } from '../contract'
import type { CreateLifecycle } from '../lifecycle'

interface Request {
  /** Aborted once the request is abandoned. Its reason is what late work rejects with. */
  controller: AbortController
  result: Promise<Object3D>
  reject(error: Error): void
  callers: number
}

type Owned = Resource | Skeleton

interface Branch {
  root: Object3D
  resources: ReadonlySet<Owned>
  /** The request that loaded this branch, until its callers are answered. */
  request?: Request
}

// Hooks can re-enter through manager callbacks, abort listeners and Three
// events. Every transition therefore updates state before it calls a hook.
export const createLifecycle: CreateLifecycle = hooks => {
  const initial = collect(hooks.initial)
  const pending = new Map<number, Request>()
  const loaded = new Map<number, Branch>()
  const retired = new Set<Owned>()
  const freed = new WeakSet<Owned>()
  let closed = false

  function retire(resources: Iterable<Owned>) {
    for (const resource of resources) retired.add(resource)
  }

  /** Free retired resources without an owner. A pending read may already hold
   * one from the session caches, so wait until none can still be mounted. */
  function sweep() {
    if (pending.size) return
    const branches = [...loaded.values()]
    for (const resource of retired) {
      retired.delete(resource)
      if (freed.has(resource) || initial.has(resource)) continue
      if (branches.some(branch => branch.resources.has(resource))) continue
      freed.add(resource)
      if (resource instanceof Skeleton) hooks.freeSkeleton?.(resource)
      else hooks.free(resource)
    }
  }

  /** Forget a branch, loaded or pending. The caller sweeps. */
  function drop(id: number, error: Error) {
    const branch = loaded.get(id)
    const request = pending.get(id) ?? branch?.request
    if (!branch && !request) return
    loaded.delete(id)
    pending.delete(id)
    if (branch) retire(branch.resources)
    // Invalidate before abort listeners can start a replacement request.
    hooks.invalidate(id)
    request?.reject(error)
    request?.controller.abort(error)
  }

  function mount(id: number, root: Object3D) {
    try {
      hooks.mount(id, root)
    } catch (error) {
      root.removeFromParent()
      throw error
    }
  }

  /** One physical read through mount. Clears the request before the manager is
   * notified, so onError can retry and onLoad can use the mounted branch. */
  async function work(id: number, request: Request) {
    const { signal } = request.controller
    try {
      const root = await hooks.read(id, signal)
      const resources = collect(root)
      if (signal.aborted) {
        retire(resources)
        throw signal.reason
      }
      for (const resource of resources) freed.delete(resource)
      pending.delete(id)
      const branch: Branch = { root, resources, request }
      loaded.set(id, branch)
      try {
        mount(id, root)
      } catch (error) {
        if (!signal.aborted) {
          // Callers hear about this failure from run, after the manager does.
          branch.request = undefined
          drop(id, error as Error)
        }
        throw error
      }
      if (signal.aborted) {
        // Released or disposed by an event fired while mounting.
        root.removeFromParent()
        throw signal.reason
      }
      return root
    } catch (error) {
      if (pending.get(id) === request) pending.delete(id)
      throw error
    }
  }

  function start(id: number): Request {
    const controller = new AbortController()
    let resolve!: (root: Object3D) => void
    let reject!: (error: Error) => void
    const result = new Promise<Object3D>((...settle) => { [resolve, reject] = settle })
    // Every caller may have aborted, leaving nobody to observe a failure.
    result.catch(() => {})
    const request: Request = { controller, result, reject, callers: 0 }
    pending.set(id, request)

    const finish = () => {
      const branch = loaded.get(id)
      if (branch?.request === request) branch.request = undefined
      sweep()
    }
    // Start later, once registered, so manager callbacks can re-enter load.
    Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return hooks.run(id, () => work(id, request))
    }).then(root => {
      resolve(root)
      finish()
    }, error => {
      // run can fail before it calls work.
      if (pending.get(id) === request) pending.delete(id)
      reject(error)
      finish()
    })
    return request
  }

  /** Wait for a shared request until this caller aborts. The last one cancels it. */
  async function join(id: number, request: Request, signal?: AbortSignal) {
    request.callers++
    if (!signal) return request.result
    let abort!: () => void
    const aborted = new Promise<never>((_, reject) => {
      abort = () => {
        reject(abortError())
        if (--request.callers || pending.get(id) !== request) return
        drop(id, abortError())
        sweep()
      }
    })
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await Promise.race([request.result, aborted])
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  function release(id: number) {
    const root = loaded.get(id)?.root
    drop(id, new SelectionError('RELEASED', '', [id]))
    root?.removeFromParent()
    sweep()
  }

  return {
    async load(id, signal) {
      if (closed) throw new SelectionError('DISPOSED', '', [id])
      if (signal?.aborted) throw abortError()
      const branch = loaded.get(id)
      if (!branch) return join(id, pending.get(id) ?? start(id), signal)
      // Also covers a root the application removed. One it moved stays put.
      if (!branch.root.parent) mount(id, branch.root)
      return branch.root
    },
    /** Cancels a pending load like release, so a hidden branch never pops in. */
    detach(id) {
      const branch = loaded.get(id)
      if (!branch) return release(id)
      branch.request?.reject(new SelectionError('RELEASED', '', [id]))
      branch.root.removeFromParent()
    },
    release,
    dispose() {
      closed = true
      retire(initial)
      initial.clear()
      for (const id of [...pending.keys(), ...loaded.keys()]) drop(id, new SelectionError('DISPOSED', '', [id]))
      sweep()
    },
  }
}

const abortError = () => new DOMException('The load was aborted.', 'AbortError')

/** The distinct resources under root now. Later application changes are not ours. */
function collect(root: Object3D) {
  const resources = new Set<Owned>()
  const addTextures = (values: unknown[]) => {
    for (const value of values) if ((value as Texture | null)?.isTexture) resources.add(value as Texture)
  }
  root.traverse(object => {
    const { geometry, material } = object as Partial<Mesh>
    const skin = object as SkinnedMesh
    if (skin.isSkinnedMesh && skin.skeleton) resources.add(skin.skeleton)
    if (geometry) resources.add(geometry)
    for (const item of [material ?? []].flat() as (Material & { uniforms?: Record<string, { value: unknown }> })[]) {
      resources.add(item)
      addTextures(Object.values(item))
      for (const { value } of Object.values(item.uniforms ?? {})) addTextures([value].flat())
    }
  })
  return resources
}
