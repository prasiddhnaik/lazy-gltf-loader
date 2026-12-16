import { describe, expect, test } from 'bun:test'
import {
  BoxGeometry, Group, LoadingManager, Mesh, MeshStandardMaterial, ShaderMaterial, Texture, type Object3D,
} from 'three'
import { SelectionError, type Resource } from '../../../src/experimental/contract'
import type { BranchHooks } from '../../../src/experimental/lifecycle'
import { createLifecycle } from '../../../src/experimental/resources'

interface Read {
  id: number
  signal: AbortSignal
  resolve(root: Object3D): void
  reject(error: unknown): void
}

const mesh = (geometry = new BoxGeometry(), map: Texture | null = new Texture()) =>
  new Mesh(geometry, new MeshStandardMaterial({ map }))
const parts = (object: Mesh<BoxGeometry, MeshStandardMaterial>): Resource[] =>
  [object.geometry, object.material, ...object.material.map ? [object.material.map] : []]

/** Hooks with manual reads, a real manager and real Three disposal. Reads ignore abort. */
function setup(initial: Object3D = new Group(), overrides: Partial<BranchHooks> = {}) {
  const manager = new LoadingManager()
  const reads: Read[] = []
  const log: string[] = []
  const freed: Resource[] = []
  const disposals = new Map<Resource, number>()
  const hooks: BranchHooks = {
    initial,
    read(id, signal) {
      log.push(`read ${id}`)
      return new Promise((resolve, reject) => reads.push({ id, signal, resolve, reject }))
    },
    mount(id, root) {
      log.push(`mount ${id}`)
      initial.add(root)
    },
    invalidate(id) { log.push(`invalidate ${id}`) },
    free(resource) {
      freed.push(resource)
      const count = () => { disposals.set(resource, (disposals.get(resource) ?? 0) + 1) }
      // Each Three class types its own event map, so narrow before subscribing.
      if ('isTexture' in resource) resource.addEventListener('dispose', count)
      else if ('isMaterial' in resource) resource.addEventListener('dispose', count)
      else resource.addEventListener('dispose', count)
      resource.dispose()
    },
    async run(id, work) {
      const item = `branch ${id}`
      manager.itemStart(item)
      try {
        return await work()
      } catch (error) {
        manager.itemError(item)
        throw error
      } finally {
        manager.itemEnd(item)
      }
    },
    ...overrides,
  }
  return { lifecycle: createLifecycle(hooks), initial, manager, reads, log, freed, disposals }
}
type Setup = ReturnType<typeof setup>

/** Let requests start and settled reads propagate through run to the callers. */
const flush = () => Bun.sleep(0)

async function loaded({ lifecycle, reads }: Setup, id: number, root: Object3D) {
  const call = lifecycle.load(id)
  await flush()
  reads.at(-1)!.resolve(root)
  expect(await call).toBe(root)
}

const failure = (promise: Promise<unknown>) =>
  promise.then(() => { throw new Error('expected a rejection') }, (error: unknown) => error)

async function rejects(promise: Promise<unknown>, code: SelectionError['code'], id: number) {
  const error = await failure(promise)
  expect(error).toBeInstanceOf(SelectionError)
  expect(error).toMatchObject({ code, ids: [id] })
}
async function aborts(promise: Promise<unknown>) {
  expect(await failure(promise)).toMatchObject({ name: 'AbortError' })
}
const same = (actual: Resource[], expected: Resource[]) => {
  expect(actual).toHaveLength(expected.length)
  expect(new Set(actual)).toEqual(new Set(expected))
  expect(expected.every(resource => actual.includes(resource))).toBe(true)
}

describe('loading', () => {
  test('concurrent calls share one read and one mount, then hit the cache silently', async () => {
    const s = setup()
    const root = mesh()
    const calls = [s.lifecycle.load(1), s.lifecycle.load(1)]
    await flush()
    calls.push(s.lifecycle.load(1))
    s.reads[0].resolve(root)
    for (const result of await Promise.all(calls)) expect(result).toBe(root)

    let events = 0
    s.manager.onStart = s.manager.onLoad = s.manager.onProgress = () => { events++ }
    expect(await s.lifecycle.load(1)).toBe(root)
    await flush()
    expect(events).toBe(0)
    expect(s.log).toEqual(['read 1', 'mount 1'])
  })

  test('branches load independently', async () => {
    const s = setup()
    const [first, second] = [mesh(), mesh()]
    const calls = [s.lifecycle.load(1), s.lifecycle.load(2)]
    await flush()
    s.reads[1].resolve(second)
    expect(await calls[1]).toBe(second)
    expect(first.parent).toBeNull()
    s.reads[0].resolve(first)
    expect(await calls[0]).toBe(first)
  })

  test('manager onLoad sees the mounted branch before callers resume', async () => {
    const s = setup()
    const root = mesh()
    const order: string[] = []
    s.manager.onLoad = () => { order.push(root.parent === s.initial ? 'mounted' : 'missing') }
    const call = s.lifecycle.load(1).then(() => order.push('caller'))
    await flush()
    s.reads[0].resolve(root)
    await call
    expect(order).toEqual(['mounted', 'caller'])
  })

  test('onError can retry synchronously and a failure reaches every caller', async () => {
    const s = setup()
    const root = mesh()
    let retry: Promise<Object3D> | undefined
    s.manager.onError = () => { retry = s.lifecycle.load(1) }
    const calls = [s.lifecycle.load(1), s.lifecycle.load(1)].map(failure)
    await flush()
    const error = new Error('offline')
    s.reads[0].reject(error)
    expect(await Promise.all(calls)).toEqual([error, error])
    await flush()
    expect(s.reads).toHaveLength(2)
    s.reads[1].resolve(root)
    expect(await retry!).toBe(root)
    expect(s.freed).toEqual([])
  })

  test('a start callback that throws rejects and permits retry', async () => {
    const s = setup()
    s.manager.onStart = () => { throw new Error('start') }
    expect(await failure(s.lifecycle.load(1))).toMatchObject({ message: 'start' })
    s.manager.onStart = undefined
    await loaded(s, 1, mesh())
  })

  test('a failed mount is undone, freed and retried with a fresh read', async () => {
    const initial = new Group()
    let broken = true
    const s = setup(initial, {
      mount(_id, root) {
        initial.add(root)
        if (broken) throw new Error('mount')
      },
    })
    const root = mesh()
    const order: string[] = []
    s.manager.onError = () => { order.push('onError') }
    const call = failure(s.lifecycle.load(1)).finally(() => order.push('caller'))
    await flush()
    s.reads[0].resolve(root)
    expect(await call).toMatchObject({ message: 'mount' })
    expect(order).toEqual(['onError', 'caller'])
    expect(root.parent).toBeNull()
    expect(s.log).toEqual(['read 1', 'invalidate 1'])
    same(s.freed, parts(root))
    broken = false
    await loaded(s, 1, mesh())
    expect(s.reads).toHaveLength(2)
  })
})

describe('abort', () => {
  test('rejects only its caller and keeps the shared read', async () => {
    const s = setup()
    const root = mesh()
    const controller = new AbortController()
    const aborted = aborts(s.lifecycle.load(1, controller.signal))
    const kept = s.lifecycle.load(1)
    await flush()
    controller.abort()
    await aborted
    expect(s.reads[0].signal.aborted).toBe(false)
    expect(s.log).toEqual(['read 1'])
    s.reads[0].resolve(root)
    expect(await kept).toBe(root)
  })

  test('the last abort cancels and invalidates synchronously, then frees the late result', async () => {
    const s = setup()
    const controllers = [new AbortController(), new AbortController()]
    const calls = controllers.map(({ signal }) => aborts(s.lifecycle.load(1, signal)))
    await flush()
    controllers[0].abort()
    expect(s.reads[0].signal.aborted).toBe(false)
    controllers[1].abort('custom reason')
    expect(s.reads[0].signal.aborted).toBe(true)
    expect(s.log).toEqual(['read 1', 'invalidate 1'])
    await Promise.all(calls)

    const late = mesh()
    s.reads[0].resolve(late)
    await flush()
    expect(late.parent).toBeNull()
    same(s.freed, parts(late))
    expect(s.log).toEqual(['read 1', 'invalidate 1'])
  })

  test('an already aborted signal neither reads nor remounts', async () => {
    const s = setup()
    await aborts(s.lifecycle.load(1, AbortSignal.abort()))
    await flush()
    expect(s.log).toEqual([])
    const root = mesh()
    await loaded(s, 1, root)
    s.lifecycle.detach(1)
    await aborts(s.lifecycle.load(1, AbortSignal.abort()))
    expect(root.parent).toBeNull()
  })

  test('aborting before the request starts performs no read', async () => {
    const s = setup()
    const controller = new AbortController()
    const call = aborts(s.lifecycle.load(1, controller.signal))
    controller.abort()
    await call
    await flush()
    expect(s.reads).toHaveLength(0)
  })

  test('aborting after completion leaves the branch loaded', async () => {
    const s = setup()
    const root = mesh()
    const controller = new AbortController()
    const call = s.lifecycle.load(1, controller.signal)
    await flush()
    s.reads[0].resolve(root)
    await call
    controller.abort()
    expect(s.reads[0].signal.aborted).toBe(false)
    expect(root.parent).toBe(s.initial)
    expect(s.freed).toEqual([])
  })

  test('a read that honors abort settles without an unhandled rejection', async () => {
    const s = setup()
    const controller = new AbortController()
    const call = aborts(s.lifecycle.load(1, controller.signal))
    await flush()
    s.reads[0].signal.addEventListener('abort', () => s.reads[0].reject(s.reads[0].signal.reason))
    controller.abort()
    await call
    await flush()
    await loaded(s, 1, mesh())
  })
})

describe('races', () => {
  test.each(['old first', 'new first'])('an abandoned read cannot disturb its replacement, %s', async order => {
    const s = setup()
    const shared = new Texture()
    const [old, fresh] = [mesh(undefined, shared), mesh(undefined, shared)]
    const first = rejects(s.lifecycle.load(1), 'RELEASED', 1)
    await flush()
    s.lifecycle.release(1)
    const second = s.lifecycle.load(1)
    await flush()
    const [late, current] = s.reads
    for (const step of order === 'old first' ? [0, 1] : [1, 0]) {
      if (step === 0) late.resolve(old)
      else current.resolve(fresh)
      await flush()
    }
    await first
    expect(await second).toBe(fresh)
    expect(s.initial.children).toEqual([fresh])
    same(s.freed, [old.geometry, old.material])
    expect(s.log.filter(line => line.startsWith('invalidate'))).toHaveLength(1)
    expect(current.signal.aborted).toBe(false)

    s.lifecycle.release(1)
    same(s.freed, [old.geometry, old.material, ...parts(fresh)])
  })

  test('a late failure cannot cancel the replacement', async () => {
    const s = setup()
    const first = rejects(s.lifecycle.load(1), 'RELEASED', 1)
    await flush()
    s.lifecycle.release(1)
    const second = s.lifecycle.load(1)
    await flush()
    s.reads[0].reject(new Error('late'))
    await flush()
    const joined = s.lifecycle.load(1)
    const root = mesh()
    s.reads[1].resolve(root)
    expect(await second).toBe(root)
    expect(await joined).toBe(root)
    await first
    expect(s.reads).toHaveLength(2)
  })

  test('a late result identical to the live root is ignored', async () => {
    const s = setup()
    const root = mesh()
    const first = rejects(s.lifecycle.load(1), 'RELEASED', 1)
    await flush()
    s.lifecycle.release(1)
    await loaded(s, 1, root)
    s.reads[0].resolve(root)
    await first
    await flush()
    expect(root.parent).toBe(s.initial)
    expect(s.freed).toEqual([])
  })

  test('a release waits for a pending branch that may adopt the same cached resource', async () => {
    const s = setup()
    const shared = new Texture()
    const [first, second] = [mesh(undefined, shared), mesh(undefined, shared)]
    await loaded(s, 1, first)
    const call = s.lifecycle.load(2)
    await flush()
    s.lifecycle.release(1)
    expect(first.parent).toBeNull()
    expect(s.freed).toEqual([])
    s.reads[1].resolve(second)
    await call
    same(s.freed, [first.geometry, first.material])
    s.lifecycle.release(2)
    expect(s.freed.filter(resource => resource === shared)).toHaveLength(1)
  })

  test.each(['fails', 'is released'])('waiting resources are freed when the pending branch %s', async how => {
    const s = setup()
    const root = mesh()
    await loaded(s, 1, root)
    const call = failure(s.lifecycle.load(2))
    await flush()
    s.lifecycle.release(1)
    if (how === 'fails') s.reads[1].reject(new Error('offline'))
    else s.lifecycle.release(2)
    await call
    same(s.freed, parts(root))
  })

  test('an uncancellable abandoned read does not hold back other releases', async () => {
    const s = setup()
    const hung = rejects(s.lifecycle.load(2), 'RELEASED', 2)
    await flush()
    s.lifecycle.release(2)
    await hung
    const root = mesh()
    await loaded(s, 1, root)
    s.lifecycle.release(1)
    same(s.freed, parts(root))
    // The abandoned read held a resource that was freed while it was in flight.
    s.reads[0].resolve(mesh(root.geometry, root.material.map))
    await flush()
    expect(s.freed.filter(resource => resource === root.geometry)).toHaveLength(1)
    expect(s.freed.filter(resource => resource === root.material.map)).toHaveLength(1)
  })

  test.each(['release', 'detach', 'dispose'] as const)('%s inside onLoad rejects callers still in flight', async action => {
    const s = setup()
    const root = mesh()
    s.manager.onLoad = () => { s.lifecycle[action](1) }
    const call = rejects(s.lifecycle.load(1), action === 'dispose' ? 'DISPOSED' : 'RELEASED', 1)
    await flush()
    s.reads[0].resolve(root)
    await call
    same(s.freed, action === 'detach' ? [] : parts(root))
    expect(root.parent).toBe(action === 'dispose' ? s.initial : null)
  })

  test.each(['release', 'dispose'] as const)('%s during mount leaves nothing mounted', async action => {
    const s = setup()
    const root = mesh()
    s.initial.addEventListener('childadded', () => s.lifecycle[action](1))
    const call = rejects(s.lifecycle.load(1), action === 'dispose' ? 'DISPOSED' : 'RELEASED', 1)
    await flush()
    s.reads[0].resolve(root)
    await call
    expect(root.parent).toBeNull()
    same(s.freed, parts(root))
  })

  test('callbacks that reload during release start a request that stays valid', async () => {
    const s = setup()
    const old = mesh()
    await loaded(s, 1, old)
    let again: Promise<Object3D> | undefined
    old.addEventListener('removed', () => { again = s.lifecycle.load(1) })
    s.lifecycle.release(1)
    await flush()
    expect(s.log).toEqual(['read 1', 'mount 1', 'invalidate 1', 'read 1'])
    const fresh = mesh()
    s.reads[1].resolve(fresh)
    expect(await again!).toBe(fresh)
    same(s.freed, parts(old))
    expect(s.initial.children).toEqual([fresh])
  })

  test('an abort listener that reloads starts a request that stays valid', async () => {
    const s = setup()
    const controller = new AbortController()
    const call = aborts(s.lifecycle.load(1, controller.signal))
    await flush()
    let again: Promise<Object3D> | undefined
    let before: string[] = []
    s.reads[0].signal.addEventListener('abort', () => {
      before = [...s.log]
      again = s.lifecycle.load(1)
    })
    controller.abort()
    expect(before).toEqual(['read 1', 'invalidate 1'])
    await call
    await flush()
    expect(s.log).toEqual(['read 1', 'invalidate 1', 'read 1'])
    const root = mesh()
    s.reads[1].resolve(root)
    expect(await again!).toBe(root)
  })
})

describe('ownership', () => {
  test('frees each distinct resource once, after its last owner', async () => {
    const geometry = new BoxGeometry()
    const map = new Texture()
    const s = setup()
    const first = mesh(geometry, map)
    const second = new Group().add(mesh(geometry, map), mesh(geometry, map))
    await loaded(s, 1, first)
    await loaded(s, 2, second)
    s.lifecycle.release(1)
    same(s.freed, [first.material])
    s.lifecycle.release(2)
    const materials = (second.children as Mesh[]).map(child => child.material as MeshStandardMaterial)
    same(s.freed, [first.material, geometry, map, ...materials])
    expect([...s.disposals.values()].every(count => count === 1)).toBe(true)
  })

  test('the initial scene keeps shared resources until disposal', async () => {
    const body = mesh()
    const s = setup(new Group().add(body))
    const branch = mesh(body.geometry, body.material.map)
    await loaded(s, 1, branch)
    s.lifecycle.release(1)
    same(s.freed, [branch.material])
    s.lifecycle.dispose()
    same(s.freed, [branch.material, ...parts(body)])
  })

  test('records material arrays and every texture slot, including uniforms', async () => {
    const [map, normalMap, uniform, listed] = [new Texture(), new Texture(), new Texture(), new Texture()]
    const standard = new MeshStandardMaterial({ map, normalMap, roughnessMap: map })
    const shader = new ShaderMaterial({
      uniforms: { one: { value: uniform }, many: { value: [listed, null] }, none: { value: null }, scale: { value: 1 } },
    })
    const root = new Mesh(new BoxGeometry(), [standard, shader, standard])
    const s = setup()
    await loaded(s, 1, root)
    s.lifecycle.release(1)
    same(s.freed, [root.geometry, standard, shader, map, normalMap, uniform, listed])
  })

  test('frees the loaded originals, never application replacements', async () => {
    const body = mesh()
    const s = setup(new Group().add(body))
    const branch = mesh()
    const originals = [...parts(body), ...parts(branch)]
    await loaded(s, 1, branch)
    for (const object of [body, branch]) {
      object.material.map = new Texture()
      object.geometry = new BoxGeometry()
      object.material = new MeshStandardMaterial({ map: new Texture() })
      object.add(mesh())
    }
    s.lifecycle.dispose()
    same(s.freed, originals)
  })

  test('never closes images', async () => {
    let closed = 0
    const root = mesh(undefined, new Texture({ width: 1, height: 1, close: () => { closed++ } }))
    const s = setup()
    await loaded(s, 1, root)
    s.lifecycle.release(1)
    s.lifecycle.dispose()
    expect(s.freed).toContain(root.material.map!)
    expect(closed).toBe(0)
  })

  test('a resource returned again after it was freed is owned and freed again', async () => {
    const s = setup()
    const root = mesh()
    await loaded(s, 1, root)
    s.lifecycle.release(1)
    await loaded(s, 1, root)
    s.lifecycle.release(1)
    same(s.freed, [...parts(root), ...parts(root)])
  })
})

describe('detach', () => {
  test('keeps resources and remounts the same root without a read or manager event', async () => {
    const s = setup()
    const root = mesh()
    await loaded(s, 1, root)
    s.lifecycle.detach(1)
    s.lifecycle.detach(1)
    expect(root.parent).toBeNull()
    let events = 0
    s.manager.onStart = () => { events++ }
    const calls = [s.lifecycle.load(1), s.lifecycle.load(1)]
    expect(root.parent).toBe(s.initial)
    for (const result of await Promise.all(calls)) expect(result).toBe(root)
    expect(events).toBe(0)
    expect(s.log).toEqual(['read 1', 'mount 1', 'mount 1'])
    expect(s.freed).toEqual([])
  })

  test('respects a root the application moved and remounts one it removed', async () => {
    const s = setup()
    const root = mesh()
    const elsewhere = new Group()
    await loaded(s, 1, root)
    elsewhere.add(root)
    await s.lifecycle.load(1)
    expect(root.parent).toBe(elsewhere)
    root.removeFromParent()
    await s.lifecycle.load(1)
    expect(root.parent).toBe(s.initial)
  })

  test('cancels a pending load', async () => {
    const s = setup()
    const call = rejects(s.lifecycle.load(1), 'RELEASED', 1)
    await flush()
    s.lifecycle.detach(1)
    expect(s.reads[0].signal.aborted).toBe(true)
    expect(s.log).toEqual(['read 1', 'invalidate 1'])
    await call
    const late = mesh()
    s.reads[0].resolve(late)
    await flush()
    expect(late.parent).toBeNull()
    same(s.freed, parts(late))
  })

  test('a failed remount stays detached, cached and retryable', async () => {
    const initial = new Group()
    let broken = false
    const s = setup(initial, {
      mount(_id, root) {
        initial.add(root)
        if (broken) throw new Error('mount')
      },
    })
    const root = mesh()
    await loaded(s, 1, root)
    s.lifecycle.detach(1)
    broken = true
    expect(await failure(s.lifecycle.load(1))).toMatchObject({ message: 'mount' })
    expect(root.parent).toBeNull()
    broken = false
    expect(await s.lifecycle.load(1)).toBe(root)
    expect(s.reads).toHaveLength(1)
    expect(s.freed).toEqual([])
  })
})

describe('release and dispose', () => {
  test('release is idempotent, works while detached and allows a fresh load', async () => {
    const s = setup()
    const old = mesh()
    s.lifecycle.release(1)
    s.lifecycle.detach(1)
    expect(s.log).toEqual([])
    await loaded(s, 1, old)
    s.lifecycle.detach(1)
    s.lifecycle.release(1)
    s.lifecycle.release(1)
    expect(s.log).toEqual(['read 1', 'mount 1', 'invalidate 1'])
    expect(s.reads[0].signal.aborted).toBe(false)
    same(s.freed, parts(old))
    const fresh = mesh()
    await loaded(s, 1, fresh)
    expect(s.initial.children).toEqual([fresh])
  })

  test('dispose rejects pending and new work, frees once and leaves the graph intact', async () => {
    const body = mesh()
    const s = setup(new Group().add(body))
    const [mounted, detached, late] = [mesh(), mesh(), mesh(body.geometry)]
    await loaded(s, 1, mounted)
    await loaded(s, 2, detached)
    s.lifecycle.detach(2)
    const calls = [s.lifecycle.load(3), s.lifecycle.load(3)].map(call => rejects(call, 'DISPOSED', 3))
    await flush()

    s.lifecycle.dispose()
    const expected = [body, mounted, detached].flatMap(parts)
    same(s.freed, expected)
    expect(s.reads[2].signal.aborted).toBe(true)
    expect(s.initial.children).toEqual([body, mounted])
    await Promise.all(calls)

    s.reads[2].resolve(late)
    await flush()
    expect(late.parent).toBeNull()
    same(s.freed, [...expected, late.material, late.material.map!])
    s.lifecycle.dispose()
    s.lifecycle.release(1)
    s.lifecycle.detach(1)
    expect(s.initial.children).toEqual([body, mounted])
    await rejects(s.lifecycle.load(1), 'DISPOSED', 1)
    expect(s.reads).toHaveLength(3)
    expect([...s.disposals.values()].every(count => count === 1)).toBe(true)
  })

  test('50 cycles keep one copy alive and free everything exactly once', async () => {
    const body = mesh()
    const s = setup(new Group().add(body))
    const created = new Set<Resource>(parts(body))
    for (let cycle = 0; cycle < 50; cycle++) {
      const abandoned = rejects(s.lifecycle.load(1), 'RELEASED', 1)
      await flush()
      const stale = s.reads.at(-1)!
      s.lifecycle.release(1)
      await abandoned
      const [late, root] = [mesh(body.geometry), mesh(body.geometry)]
      for (const resource of [late, root].flatMap(parts)) created.add(resource)
      const call = s.lifecycle.load(1)
      await flush()
      s.reads.at(-1)!.resolve(root)
      await call
      stale.resolve(late)
      await flush()
      s.lifecycle.detach(1)
      expect(await s.lifecycle.load(1)).toBe(root)
      expect(s.initial.children).toEqual([body, root])
      // Only the body and the mounted branch's material and map remain alive.
      expect(created.size - s.freed.length).toBe(5)
      s.lifecycle.release(1)
      expect(s.initial.children).toEqual([body])
      expect(created.size - s.freed.length).toBe(3)
    }
    s.lifecycle.dispose()
    same(s.freed, [...created])
    expect(created.size).toBe(203)
    expect([...s.disposals.values()].every(count => count === 1)).toBe(true)
    expect(s.reads).toHaveLength(100)
  })
})
