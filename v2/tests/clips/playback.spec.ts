import { expect, test } from '@playwright/test'
import { compareAnimation, tolerances } from '../animation/compare'
import { cases, urls } from '../animation/support'
import { empty, fixture, flush, loaded, matches, open, record, refused, releaseClip, stats, truths } from './support'

// All 18 cases at all 444 times. 17 play their original document. `names outside` has no
// live target there, so it must refuse, and its 6 times play on a document that mounts it.
for (const item of cases) {
  const outside = item.name === 'names outside', url = outside ? fixture('names-mounted') : item.url
  test(`candidate ${item.name}`, async ({ page, context }) => {
    const all = (await truths(context, url, [item.clip])).get(item.clip)!
    const stock = compareAnimation(all.truth, all.stock)
    expect(stock.mismatches, 'stock against the source file').toEqual([])
    if (outside) {
      const net = await open(page, item.url), error = await refused(page, item.clip, 'UNRESOLVED_TARGET', [5])
      await flush(page)
      expect(net.requested, 'refused before any transfer').toEqual([])
      await record('refused-names-outside', { item, error, requested: net.requested })
    }
    const { names } = await open(page, url), clip = await loaded(page, item.clip)
    expect(await loaded(page, names[item.clip]), 'index and name select one clip').toBe(clip)
    const { actual, result } = await matches(page, clip, all)
    const direct = compareAnimation(all.stock, actual)
    await record(`candidate-${item.name}`, { item, played: url, original: !outside, times: all.times.length, tolerances, result, direct })
    expect(direct.mismatches, 'against stock playback').toEqual([])
  })
}

for (const [name, float] of [['turns', 'turns'], ['turns-encoded', 'turns'], ['branches', 'branches']] as const) {
  test(`candidate plays every ${name} clip`, async ({ page, context }) => {
    const { names } = await open(page, fixture(name))
    const all = await truths(context, fixture(name), name === 'branches' ? [0, 1, 2, 3, 4, 5, 6] : [0], { float: fixture(float), denser: true })
    expect(names).toHaveLength(all.size)
    const results = []
    for (const [index, truth] of all) {
      const { actual, result } = await matches(page, await loaded(page, index), truth)
      expect(compareAnimation(truth.stock, actual).mismatches).toEqual([])
      results.push({ index, times: truth.times.length, result })
    }
    await record(`candidate-all-${name}`, { results })
  })
}

// Stock r187 moves the wrong node here. The candidate must follow the file, so it must also
// differ from stock, and only on the two nodes whose names collide.
test('candidate keeps a colliding name on its own node where stock does not', async ({ page, context }) => {
  const all = (await truths(context, urls.names, [3])).get(3)!
  await open(page, urls.names)
  const { actual, result } = await matches(page, await loaded(page, 'collision'), all)
  const stock = compareAnimation(all.stock, actual)
  await record('candidate-names-collision', { result, stock })
  expect(actual.bindings).toEqual(['1.position', '2.position', '3.position', '4.position'])
  expect([...new Set(stock.mismatches.map(m => m.node))]).toEqual([undefined, 2, 3])
})

test('a channel without a target is skipped, one with a missing target is refused', async ({ page, context }) => {
  const all = (await truths(context, urls.names, [1])).get(1)!, net = await open(page, urls.names)
  // The default selection includes `outside`, so it refuses as a whole and starts nothing.
  await refused(page, null, 'UNRESOLVED_TARGET', [5])
  await refused(page, ['duplicates', 'outside'], 'UNRESOLVED_TARGET', [5])
  await flush(page)
  expect(net.requested).toEqual([])
  const { actual } = await matches(page, await loaded(page, 'targetless'), all)
  expect(actual.bindings).toEqual(['1.position'])
  await releaseClip(page, 'targetless')
  expect(await stats(page)).toEqual(empty)
})

test('a target that is not in the document is never bound', async ({ page }) => {
  await page.route('**/names.gltf', async route => {
    const json = await (await route.fetch()).json() as { animations: { channels: { target: { node?: number } }[] }[] }
    json.animations[0].channels[0].target.node = 99
    await route.fulfill({ json })
  })
  // Stock rejects the whole document. The session opens its scene and refuses only the clip.
  const net = await open(page, urls.names)
  await refused(page, 0, 'UNRESOLVED_TARGET', [99])
  await flush(page)
  expect(net.requested).toEqual([])
})
