import { Cache, LoaderUtils, type AnimationClip } from 'three'
import type { ClipContext, ClipSelector, CreateClips } from '../clip-api'
import { decodeMotion } from '../meshopt'
import { SelectionError } from '../contract'
import { buildClip, planClip, type Source } from './tracks'

interface Entry {
  index: number
  nodes: ReadonlySet<number>
  /** Aborted once the clip is dropped. Its reason is what late work rejects with. */
  controller: AbortController
  result: Promise<AnimationClip>
  callers: number
  /** Set once built. The entry is pending until then. */
  clip?: AnimationClip
}

interface Binary {
  /** Clips, built or pending, that keep this buffer. The last one to leave cancels its download. */
  owners: Set<Entry>
  controller: AbortController
  result: Promise<ArrayBuffer>
  data?: ArrayBuffer
  scene?: boolean
}

// Manager callbacks and onClipBuilt can re-enter. A dropped entry therefore
// leaves both maps before anything learns that it was cancelled.
export const createClips: CreateClips = context => {
  const { animations = [] }: Source = context.json
  const names = Object.freeze(animations.map(({ name }, i) => name || `animation_${i}`))
  const entries = new Map<number, Entry>()
  const binaries = new Map<number, Binary>()
  let closed = false

  function select(selector: ClipSelector) {
    if (typeof selector === 'number') {
      if (names[selector] === undefined) throw new SelectionError('MISSING', String(selector))
      return selector
    }
    const matches = names.flatMap((name, i) => name === selector ? [i] : [])
    if (!matches.length) throw new SelectionError('MISSING', selector)
    if (matches.length > 1) throw new SelectionError('AMBIGUOUS', selector, matches)
    return matches[0]
  }

  function drop(entry: Entry, error: unknown) {
    if (entries.get(entry.index) !== entry) return
    entries.delete(entry.index)
    for (const [id, { owners, controller, scene }] of binaries) {
      if (!owners.delete(entry) || owners.size) continue
      binaries.delete(id)
      // Reaches private downloads only. A shared scene read never sees this signal.
      if (!scene) controller.abort(error)
    }
    entry.controller.abort(error)
  }

  function retain(id: number, entry: Entry) {
    let binary = binaries.get(id)
    if (!binary) {
      const controller = new AbortController()
      const result = context.sharedBuffer(id) ?? download(context, id, controller.signal)
      const added: Binary = binary = { owners: new Set(), controller, result }
      binaries.set(id, added)
      // A rejected read is never offered to another clip.
      result.then(data => { added.data = data }, () => {
        if (binaries.get(id) === added) binaries.delete(id)
      })
    }
    binary.owners.add(entry)
    return binary.result
  }

  async function build(entry: Entry) {
    const { index, controller: { signal } } = entry
    try {
      // run may have called application code that dropped this entry.
      signal.throwIfAborted()
      const { buffers: required, compressed } = planClip(context, index, names[index])
      const ids = [...required]
      const data = await wait(Promise.all(ids.map(id => retain(id, entry))), signal, () => signal.reason)
      const buffers = new Map(ids.map((id, i) => [id, data[i]]))
      const decoded = compressed.size
        ? await wait(decodeMotion(context.loader, compressed, buffers), signal, () => signal.reason)
        : undefined
      signal.throwIfAborted()
      const start = performance.now()
      const clip = buildClip(context, index, names[index], planClip(context, index, names[index]), buffers, decoded)
      context.onClipBuilt?.({ index, constructionMs: performance.now() - start })
      signal.throwIfAborted()
      return entry.clip = clip
    } catch (error) {
      // Forget the failure before the manager reports it, so onError can retry.
      drop(entry, error)
      throw error
    }
  }

  function start(index: number, nodes: ReadonlySet<number>) {
    const controller = new AbortController()
    const { signal } = controller
    // Begin later, once registered, so manager callbacks can re-enter loadClip.
    const result = Promise.resolve().then(() => {
      signal.throwIfAborted()
      return context.run(() => build(entry))
    }).then(clip => {
      // Dropped by a manager callback after the build, before any caller heard.
      signal.throwIfAborted()
      return clip
    }).catch(error => {
      drop(entry, error)
      throw signal.reason
    })
    // Every caller may have aborted, leaving nobody to observe a failure.
    result.catch(() => {})
    const entry: Entry = { index, nodes, controller, result, callers: 0 }
    entries.set(index, entry)
    return entry
  }

  /** Wait for a shared build until this caller aborts. The last one cancels it. */
  async function join(entry: Entry, signal?: AbortSignal) {
    if (entry.clip) return entry.clip
    entry.callers++
    return wait(entry.result, signal, () => {
      if (!--entry.callers && !entry.clip) drop(entry, abortError())
      return abortError()
    })
  }

  function open(selector = '') {
    if (closed) throw new SelectionError('DISPOSED', selector)
  }

  const loadClips = async (
    selectors: readonly ClipSelector[] = names.map((_, i) => i), { signal }: { signal?: AbortSignal } = {},
  ) => {
    open()
    if (signal?.aborted) throw abortError()
    const indexes = selectors.map(select)
    // Check every clip before the first transfer, so a bad batch costs nothing.
    const plans = new Map(indexes.filter(i => !entries.has(i)).map(i => [i, planClip(context, i, names[i]).nodes]))
    // If one fails, the others still finish and stay cached for a retry.
    const batch = indexes.map(i => entries.get(i) ?? start(i, plans.get(i)!))
    const clips = await Promise.all(batch.map(entry => join(entry, signal)))
    // An earlier member can lose its bindings while a sibling is in flight.
    for (const entry of batch) entry.controller.signal.throwIfAborted()
    return clips
  }

  return {
    clipNames: names,
    retainForScene(id) {
      const binary = binaries.get(id)
      if (binary) binary.scene = true
      return binary?.result
    },
    async loadClip(selector, options) {
      return (await loadClips([selector], options))[0]
    },
    loadClips,
    releaseClip(selector) {
      open(String(selector))
      const index = select(selector)
      const entry = entries.get(index)
      if (entry) drop(entry, new SelectionError('RELEASED', names[index], [index]))
    },
    getClipStats() {
      const clips = [...entries.values()].filter(({ clip }) => clip).length
      const buffers = new Set([...binaries.values()].flatMap(({ data }) => data ?? []))
      const bytes = [...buffers].reduce((sum, { byteLength }) => sum + byteLength, 0)
      return { clips, pending: entries.size - clips, buffers: buffers.size, bytes }
    },
    invalidate(ids) {
      const gone = new Set(ids)
      for (const entry of entries.values()) {
        const affected = [...entry.nodes].filter(id => gone.has(id))
        if (affected.length) drop(entry, new SelectionError('RELEASED', names[entry.index], affected))
      }
    },
    dispose() {
      closed = true
      for (const entry of entries.values()) drop(entry, new SelectionError('DISPOSED', names[entry.index], [entry.index]))
    },
  }
}

/** Fetch directly. FileLoader shares in-flight requests with every other
 * loader on the page, so cancelling one there would fail unrelated callers. */
async function download({ json, loader, path }: ClipContext, id: number, signal: AbortSignal) {
  // Let the caller register ownership before application code can run.
  await undefined
  signal.throwIfAborted()
  const { uri } = (json as Source).buffers![id]
  if (uri === undefined) throw new SelectionError('UNSUPPORTED', 'embedded buffer')
  const { manager, requestHeader, withCredentials, priority, cache } = loader
  const url = manager.resolveURL(LoaderUtils.resolveURL(uri, path))
  const cached: unknown = Cache.get(`file:${url}`)
  if (cached instanceof ArrayBuffer) return cached
  const response = await fetch(url, {
    headers: requestHeader,
    credentials: withCredentials || loader.crossOrigin === 'use-credentials' ? 'include' : 'same-origin',
    priority, cache,
    signal: AbortSignal.any([signal, manager.abortController.signal]),
  })
  // Custom schemes such as file: report status 0 on success.
  if (response.status !== 200 && response.status !== 0) throw new Error(`Failed to load buffer "${uri}": ${response.status}`)
  const data = await response.arrayBuffer()
  Cache.add(`file:${url}`, data)
  return data
}

/** Settle with the promise, or reject with whatever onAbort returns. */
function wait<T>(promise: Promise<T>, signal: AbortSignal | undefined, onAbort: () => unknown) {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(onAbort())
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

const abortError = () => new DOMException('The load was aborted.', 'AbortError')
