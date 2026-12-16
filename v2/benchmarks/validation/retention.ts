import { retention } from '../motion/retention'
import { abandoned } from './abandoned'

let test: Awaited<ReturnType<typeof abandoned>>
const faults = {
  async run(n: number) {
    test ??= await abandoned()
    await test.run(n)
  },
  inspect: () => test.inspect(),
  close: () => test.close(),
}
Object.assign(window,{ retention, faults })
declare global { interface Window { faults: typeof faults } }
