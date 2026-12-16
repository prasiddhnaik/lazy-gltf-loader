// Diagnostic only. Fixed sample size so WeakRef instrumentation cannot
// explain growth between the two heap snapshots.
import { type Mesh } from 'three'
import { player, type Player } from './player'
import { models } from './models'

const refs = new Map<string, WeakRef<object>[]>()
function remember(kind: string, value: object) {
  const list = refs.get(kind) ?? []
  list.push(new WeakRef(value))
  refs.set(kind, list)
}
let active: Player, count = 0
export const retention = {
  async start() {
    active = await player(models[0], 'lazy', document.querySelector('canvas')!, ['Face'])
    return active.initial
  },
  async run(n: number) {
    const session = active.session!
    for (let i = 0; i < n; i++) {
      const face = await session.loadNode('Face')
      await active.activate(2)
      active.seek(.7)
      const clip = await session.loadClip(2)
      if (count++ < 100) {
        remember('clip', clip)
        for (const track of clip.tracks) {
          remember('track', track)
          remember('keyframes', track.values)
        }
        remember('root', face)
        for (const mesh of face.children as Mesh[]) {
          remember('mesh', mesh)
          remember('material', mesh.material)
          remember('geometry', mesh.geometry)
        }
      }
      session.release('Face')
      active.release()
      active.seek(0)
    }
  },
  inspect() {
    const refsByKind = Object.fromEntries([...refs].map(([key, list]) =>
      [key, { sampled: list.length, live: list.filter(r => r.deref()).length }]))
    return { count, refsByKind, scene: active.memory(), clips: active.session!.getClipStats() }
  },
}
Object.assign(window, { retention })
declare global { interface Window { retention: typeof retention } }
