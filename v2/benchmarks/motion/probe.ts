import { player, type Player } from './player'
import { models } from './models'

let active: Player
const canvas = document.querySelector('canvas')!
const probe = {
  async trial(id: string, mode: 'stock' | 'lazy') {
    const model = models.find(m => m.id === id)!
    active = await player(model, mode, canvas)
    const initial = active.initial, rest = active.signature()
    const playback = await active.activate(model.selected)
    active.seek(playback.duration * 0.35)
    return { initial, rest, playback, pose: active.signature(), memory: active.memory() }
  },
  async start() {
    active = await player(models[0], 'lazy', canvas, ['Face'])
    return { ...active.initial, memory: active.memory() }
  },
  async cycle() {
    const session = active.session!
    const face = await session.loadNode('Face')
    const playback = await active.activate(2)
    active.seek(playback.duration * 0.35)
    const bindings = active.bindings()
    const pose = active.signature()
    const valid = face.children.length === 2 && face.children.every(child =>
      bindings.includes(child.uuid + '.morphTargetInfluences')) &&
      bindings.includes(session.getNodeById(2)!.uuid + '.quaternion')
    const live = active.memory()
    // Drop the branch before releasing the mixer. Session invalidation must work independently.
    session.release('Face')
    const after = session.getClipStats()
    active.release()
    active.seek(0)
    return { id: face.uuid, valid, bindings, pose, live, after, retained: active.memory(), playback }
  },
  close() { active.dispose() },
}
Object.assign(window, { probe })
declare global {
  interface Window { probe: typeof probe }
}
