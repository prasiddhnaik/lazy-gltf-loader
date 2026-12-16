// Drives the public session API only. Stock playback runs on the /animation page.
import { AnimationMixer, LoadingManager, PropertyBinding, type AnimationClip, type Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen, type AnimationSession, type ClipSelector } from '../../src/experimental'
import { capture } from '../animation/capture'

/** One clip, a list, or null for loadClips() with no arguments. */
export type Request = ClipSelector | ClipSelector[] | null
export interface Outcome {
  /** One number per distinct AnimationClip object, so identity survives the page boundary. */
  clips: number[]
  names: string[]
  error?: { name: string; code?: string; ids?: number[]; message: string }
}
interface Json {
  scene?: number
  scenes: { nodes: number[] }[]
  nodes: { name?: string; mesh?: number; children?: number[] }[]
  meshes?: { primitives: unknown[] }[]
}

let session: AnimationSession, json: Json
const seen: AnimationClip[] = []
const waiting = new Map<string, { controller: AbortController; outcome: Promise<Outcome> }>()
const built: number[] = []
const manager = { started: 0, ended: 0, errors: 0 }

const identify = (clip: AnimationClip) => {
  if (!seen.includes(clip)) seen.push(clip)
  return seen.indexOf(clip)
}

/** Original IDs found by walking the document beside the live tree, without asking the
 * session. Its own index must then agree. `absent` lists every unmounted node. */
function sourceNodes(absent: readonly number[]) {
  const nodes = new Map<number, Object3D>()
  const visit = (parent: Object3D, ids: readonly number[], primitives: number) => {
    const present = ids.filter(id => !absent.includes(id)), children = parent.children.slice(primitives)
    if (children.length !== present.length) throw new Error(`Expected nodes ${present} but found ${children.length} children`)
    present.forEach((id, i) => {
      const { name, mesh, children: next = [] } = json.nodes[id], count = mesh === undefined ? 1 : json.meshes![mesh].primitives.length
      if (children[i].userData.name !== name) throw new Error(`Node ${id} is not ${name}`)
      nodes.set(id, children[i])
      visit(children[i], next, count > 1 ? count : 0)
    })
  }
  visit(session.scene, json.scenes[json.scene ?? 0].nodes, 0)
  json.nodes.forEach((_, id) => {
    if (session.getNodeById(id) !== nodes.get(id)) throw new Error(`getNodeById(${id}) is not the live node`)
  })
  return nodes
}

function start(label: string, request: Request, aborted = false) {
  const controller = new AbortController(), { signal } = controller
  if (aborted) controller.abort()
  const loading = request === null ? session.loadClips(undefined, { signal })
    : Array.isArray(request) ? session.loadClips(request, { signal })
    : session.loadClip(request, { signal }).then(clip => [clip])
  waiting.set(label, { controller, outcome: report(loading) })
}

const report = (loading: Promise<AnimationClip[]>): Promise<Outcome> => loading.then(
  clips => ({ clips: clips.map(identify), names: clips.map(c => c.name) }),
  (e: Error & { code?: string; ids?: number[] }) => ({
    clips: [], names: [], error: { name: e.name, code: e.code as string | undefined, ids: e.ids && [...new Set(e.ids)].sort((a, b) => a - b), message: e.message },
  }))

const api = {
  AnimationMixer,
  built,
  manager,
  get session() { return session },
  async open(url: string, exclude: string[] = []) {
    const loading = new LoadingManager(), { itemStart, itemEnd, itemError } = loading
    loading.itemStart = item => { manager.started++; itemStart(item) }
    loading.itemEnd = item => { manager.ended++; itemEnd(item) }
    loading.itemError = item => { manager.errors++; itemError(item) }
    session = await createOpen(new GLTFLoader(loading))(url, { exclude, onClipBuilt({ index, constructionMs }) {
      if (!(constructionMs >= 0)) throw new Error('Clip timing is not a duration')
      built.push(index)
    } })
    json = await (await fetch(url)).json() as Json
    return [...session.clipNames]
  },
  start,
  cancel(label: string) { waiting.get(label)!.controller.abort() },
  settle: (label: string) => waiting.get(label)!.outcome,
  /** Load with no options object at all. */
  load: (request: Request) => report(request === null ? session.loadClips()
    : Array.isArray(request) ? session.loadClips(request) : session.loadClip(request).then(clip => [clip])),
  stats: () => ({ ...session.getClipStats() }),
  nodeIds: (absent: number[] = []) => [...sourceNodes(absent).keys()].sort((a, b) => a - b),
  play: (clip: number, times: number[], absent: number[] = []) =>
    capture({ root: session.scene, clip: seen[clip], nodes: sourceNodes(absent) }, times),
  /** Harness control only. Binds a stock clip to this scene by node, shifted to wrong nodes
   * on request. The caller must mount every target. One track per channel only. */
  async borrow(url: string, index: number, shift = 0) {
    const { animations, parser } = await new GLTFLoader().loadAsync(url), clip = animations[index].clone()
    const { channels } = (parser.json as { animations: { channels: { target: { node: number } }[] }[] }).animations[index]
    clip.tracks.forEach((track, i) => {
      track.name = `${session.getNodeById(channels[i].target.node + shift)!.uuid}.${PropertyBinding.parseTrackName(track.name).propertyName}`
    })
    return identify(clip)
  },

  /** Load, play one time, stop, release. The mixer belongs to the application. */
  async cycle(count: number, clips: number, time: number) {
    const ids = new Set<number>(), steps: { loaded: object; released: object; poses: string }[] = []
    for (let i = 0; i < count; i++) {
      const index = i % clips, clip = await session.loadClip(index), loaded = session.getClipStats()
      const { samples } = capture({ root: session.scene, clip, nodes: sourceNodes([]) }, [time])
      ids.add(identify(clip))
      session.releaseClip(i % 2 ? index : session.clipNames[index])
      steps.push({ loaded, released: session.getClipStats(), poses: JSON.stringify(samples) })
    }
    return { distinct: ids.size, steps }
  },
}
declare global { interface Window { clips: typeof api } }
window.clips = api
