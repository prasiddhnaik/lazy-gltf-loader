import { benchmarkProfile } from './browser'
import { power } from './conditions'
import { distribution } from './summary'

// Same hardware launch, no scene, viewer, network emulation or WebGL draws.
// 20 independent pages, each contributing 30 requestAnimationFrame intervals.
const { context, info } = await benchmarkProfile()
try {
  const trials = []
  for (let i = 0; i < 20; i++) {
    const page = await context.newPage()
    const intervals = await page.evaluate(async () => {
      const next = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
      await next()
      let last = await next()
      const times = []
      for (let j = 0; j < 30; j++) {
        const t = await next()
        times.push(t - last)
        last = t
      }
      return times
    })
    trials.push(intervals)
    await page.close()
  }
  const summary = distribution(trials.flat())
  await Bun.write('output/cadence.json', JSON.stringify({ info, power: power(), summary, trials },null,2) + '\n')
  console.log(summary)
} finally {
  await context.close()
}
