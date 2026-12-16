import { expect, test } from '@playwright/test'
import { compareAnimation, tolerances } from './compare'
import { readSource } from './source'
import { cases, open, play, record, urls } from './support'

for (const item of cases) {
  test(`reference ${item.name}`, async ({ page, context }) => {
    const source = await readSource(item.url), times = source.times(item.clip), { messages } = await open(page)
    const reference = await play(page, item, times)
    const truth = compareAnimation(source.expected(item.clip, reference), reference)

    // A second page, loader, scene and mixer. Opposite quaternion signs are the same pose.
    const other = await context.newPage()
    await open(other)
    const again = compareAnimation(reference, await play(other, item, times, 'none'))
    const negated = compareAnimation(reference, await play(other, item, times, 'negate'))
    const three = await page.evaluate(() => window.animation.revision)
    await record(`reference-${item.name}`, { item, three, tolerances, messages, truth, again, negated, reference })

    expect(three).toBe('187')
    expect(truth.mismatches, 'stock against the source file').toEqual([])
    expect(again.mismatches, 'independent reload').toEqual([])
    expect(negated.mismatches, 'negated quaternions').toEqual([])
    for (const { compared } of [truth, again, negated]) expect(compared).toBeGreaterThan(times.length)

    const values = source.channels(item.clip).filter(c => c.node in reference.samples[0].nodes)
    for (const { node, path } of values) {
      const seen = new Set(reference.samples.map(s => JSON.stringify(s.nodes[node][path])))
      expect(seen.size, `node ${node} ${path} moves`).toBeGreaterThan(1)
    }
    const { time, ...past } = reference.samples.at(-1)!
    expect(time).toBeGreaterThan(reference.duration)
    expect(past.nodes, 'clamped at the end').toEqual(reference.samples.at(-2)!.nodes)
    if (item.name !== 'names outside') expect(messages).toEqual([])
  })
}

test('banzi2 clips cover 0 to 2.25 seconds on the authored variants', async ({ page }) => {
  const source = await readSource(urls.banzi), nodes = [['0', '1'], ['0'], ['1']]
  await open(page)
  for (const [clip, moving] of nodes.entries()) {
    const times = source.times(clip), { duration, bindings, samples } = await play(page, { url: urls.banzi, clip }, times)
    expect(times).toHaveLength(55 + 54 + 1)
    expect([times[0], times.at(-2), duration]).toEqual([0, 2.25, 2.25])
    expect(bindings).toEqual(moving.flatMap(id => [`${id}.position`, `${id}.quaternion`]))
    for (const id of [0, 1]) {
      const still = samples.every(s => JSON.stringify(s.nodes[id]) === JSON.stringify(samples[0].nodes[id]))
      expect(still, `node ${id} in clip ${clip}`).toBe(!moving.includes(String(id)))
    }
  }
})

test('colliding names and missing targets keep to original IDs', async ({ page }) => {
  const source = await readSource(urls.names), { messages } = await open(page)
  const clip = (index: number) => play(page, { url: urls.names, clip: index }, source.times(index))
  const duplicates = await clip(0), targetless = await clip(1), before = [...messages], outside = await clip(2)
  const end = duplicates.samples.at(-1)!.nodes
  expect([1, 2, 3, 4].map(id => end[id].translation)).toEqual([[2, 0, 0], [0, 3, 0], [0, 0, 0], [2, 3, 4]])
  expect(targetless.bindings).toEqual(['1.position'])
  expect(before).toEqual([])

  // Stock keeps a track for a node outside the scene, warns and loses the motion.
  expect(outside.bindings).toEqual(['1.position', '?.position'])
  expect(outside.samples[0].nodes).not.toHaveProperty('5')
  expect(messages.length).toBeGreaterThan(0)
  for (const message of messages) expect(message).toContain('No target node found for track: Elsewhere.position')

  // A nonexistent ID is invalid glTF. Stock rejects the whole document.
  const dangling = await page.evaluate(url => window.animation.edited(url, 'dangling')
    .then(result => ({ result, error: '' }), (e: unknown) => ({ result: null, error: String(e) })), urls.names)
  await record('missing-target', { messages, outside: outside.bindings, dangling })
  expect(dangling.result).toBeNull()
  expect(dangling.error).toContain('TypeError')
})

// Names Arm, Arm, Arm_1 become Arm, Arm_1, Arm_1 in r187, because a generated name is never
// reserved. Node 3's motion lands on node 2. The source file, not stock, is the reference here.
test('stock misplaces motion when a generated name collides, source IDs do not', async ({ page }) => {
  const item = { url: urls.names, clip: 3 }, source = await readSource(item.url), times = source.times(item.clip)
  await open(page)
  const stock = await play(page, item, times), truth = source.expected(item.clip, stock)
  const named = compareAnimation(truth, stock), byId = compareAnimation(truth, await play(page, item, times, 'byId'))
  await record('reference-names-collision', { item, named, byId, truth, stock })
  expect(truth.bindings).toEqual(['1.position', '2.position', '3.position', '4.position'])
  expect(stock.bindings).toEqual(['1.position', '2.position', '2.position', '4.position'])
  expect([...new Set(named.mismatches.map(m => m.node))]).toEqual([undefined, 2, 3])
  expect(byId.mismatches).toEqual([])
})

test('two meshes share one animated skeleton and storage does not change poses', async ({ page }) => {
  await open(page)
  for (const clip of [0, 1, 2]) {
    const times = (await readSource(urls.shared)).times(clip)
    const shared = await play(page, { url: urls.shared, clip }, times), separate = await play(page, { url: urls.separate, clip }, times)
    expect(compareAnimation(shared, separate).mismatches).toEqual([])
    expect(shared.joints).toEqual({ 3: [1, 2], 4: [1, 2] })
    const changes = (id: number) => new Set(shared.samples.map(s => JSON.stringify(s.nodes[id].vertices))).size > 1
    expect([3, 4, 5].map(changes), `clip ${clip}`).toEqual([[true, true, false], [false, false, true], [true, true, true]][clip])
    expect(shared.samples[0].nodes[5].weights).toHaveLength(2)
  }
})
