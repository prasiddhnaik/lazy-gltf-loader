import { fixtures, type Model } from './catalog'
import { start } from './probe'

let active: Awaited<ReturnType<typeof start>> | undefined
const hardening = {
  async open(id: Model) {
    hardening.close()
    const canvas = document.createElement('canvas')
    document.querySelector('canvas')!.replaceWith(canvas)
    active = await start(fixtures[id],canvas)
    const {gpu,baseline,clips} = active
    return {gpu,baseline,clips}
  },
  run(n: number) { return active!.run(n) },
  resetBindings() { active!.resetBindings() },
  inspect(clear = false) { return active!.inspect(clear) },
  close() {
    active?.close()
    active = undefined
  },
}
Object.assign(window,{hardening})
declare global { interface Window { hardening: typeof hardening } }
