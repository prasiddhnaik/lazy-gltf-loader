import { expect, test } from '@playwright/test'
import { compareAnimation } from '../animation/compare'
import { readSource } from '../animation/source'
import { open, play, urls } from '../animation/support'
import { banzi } from '../manifest'
import { record } from './support'

for (const [url, optional, id, clips] of [
  [urls.names, 'Arm_1', 3, [3]],
  [urls.banzi, banzi.optional, 1, [0, 1, 2]],
] as const) {
  test(`source IDs survive detach and rebind on release for ${optional}`, async ({ page, context }) => {
    const source = await readSource(url)
    const reference = await context.newPage()
    await open(reference)
    const comparisons = []
    for (const clip of clips) {
      const times = source.times(clip)
      const expected = source.expected(clip, await play(reference, { url, clip }, times))
      await page.goto('/')
      const { first, second } = await page.evaluate(({ url, optional, id, clip, times }) =>
        window.viewer.sampleReleasedRoot(url, optional, id, clip, times), { url, optional, id, clip, times })
      const mounted = compareAnimation(expected, first), reloaded = compareAnimation(expected, second)
      comparisons.push({ clip, mounted, reloaded })
      expect(mounted.mismatches).toEqual([])
      expect(reloaded.mismatches).toEqual([])
    }
    await record('bindings-' + id, comparisons)
  })
}
