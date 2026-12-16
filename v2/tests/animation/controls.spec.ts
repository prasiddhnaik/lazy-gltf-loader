import { expect, test } from '@playwright/test'
import type { Fault } from './client'
import { compareAnimation, tolerances, type Capture, type Mismatch, type NodePose } from './compare'
import { evaluate, readSource } from './source'
import { cases, open, play, record } from './support'

// Each wrong candidate is a real stock scene with one defect, judged by the same function.
const wrong: [name: string, fault: Fault, kinds: Mismatch['kind'][]][] = [
  ['banzi2 an1', 'drop', ['bindings', 'rotation']],
  ['banzi2 an1', 'duplicate', ['bindings']],
  ['banzi2 an1', 'loop', ['rotation', 'translation']],
  ['banzi2 an1', 'late', ['duration', 'rotation', 'translation']],
  ['banzi2 an1_FENDI_PAIZI.001', 'retarget', ['bindings', 'translation']],
  ['Animation_Node_00 linear translation', 'late', ['duration', 'translation']],
  ['Animation_Node_01 linear rotation', 'late', ['duration', 'rotation']],
  ['Animation_Node_02 linear scale', 'late', ['duration', 'scale']],
  ['Animation_Node_03 step translation', 'linear', ['translation']],
  ['Animation_Node_04 cubic translation', 'linear', ['translation']],
  ['Animation_Node_05 cubic rotation', 'linear', ['rotation']],
  ['names duplicates', 'authoredName', ['bindings', 'translation']],
  ['rig-shared bend', 'bones', ['joints', 'vertices']],
  ['rig-shared smile', 'drop', ['bindings', 'weights', 'vertices']],
  ['rig-shared wave', 'linear', ['rotation', 'weights', 'vertices']],
  ['rig-separate wave', 'loop', ['rotation', 'weights', 'vertices']],
]
const find = (name: string) => cases.find(c => c.name === name)!

test('linear rotation reaches 90 degrees halfway through a 180 degree turn', () => {
  const result = evaluate({
    node: 0, mode: 'LINEAR', path: 'rotation', times: [0, 1], keys: [[0, 0, 0, 1], [1, 0, 0, 0]],
  }, 0.5)
  expect(result[0]).toBeCloseTo(Math.SQRT1_2, 10)
  expect(result[3]).toBeCloseTo(Math.SQRT1_2, 10)
})

for (const [name, fault, kinds] of wrong) {
  test(`control ${name} rejects ${fault}`, async ({ page }) => {
    const item = find(name), times = (await readSource(item.url)).times(item.clip)
    await open(page)
    const { mismatches, ...result } = compareAnimation(await play(page, item, times), await play(page, item, times, fault))
    const counts = mismatches.reduce<Record<string, number>>((all, { kind }) => ({ ...all, [kind]: (all[kind] ?? 0) + 1 }), {})
    await record(`control-${name}-${fault}`, { ...result, counts, first: mismatches.slice(0, 5) })
    expect(result.equal).toBe(false)
    expect(Object.keys(counts).sort()).toEqual([...kinds].sort())
    if (fault === 'loop') expect(mismatches.map(m => m.time), 'the last key itself wraps').toContain(times.at(-2))
  })
}

test('keys and midpoints alone cannot see cubic rotation in Animation_Node_05', async ({ page }) => {
  const item = find('Animation_Node_05 cubic rotation'), source = await readSource(item.url)
  await open(page)
  const equal = async (quarters: boolean) => {
    const times = source.times(0, quarters)
    return compareAnimation(await play(page, item, times), await play(page, item, times, 'linear')).equal
  }
  expect([await equal(false), await equal(true)]).toEqual([true, false])
})

const pose: NodePose = { translation: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [1, 1, 1], weights: [[0.5, 0.25]], vertices: [[0, 1, 2]] }
const build = (change: Partial<NodePose> = {}, rest: Partial<Capture> = {}): Capture => ({
  clip: 'a', duration: 1, bindings: ['0.position', '1.position'], joints: { 1: [0] },
  samples: [{ time: 0, nodes: { 0: pose, 1: { ...pose, ...change } } }], ...rest,
})
const turn = (angle: number) => [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)]
const kinds = (actual: Capture) => compareAnimation(build(), actual).mismatches.map(m => m.kind)

test('comparison accepts half of each tolerance and rejects double', () => {
  const t = tolerances, changes: Record<keyof typeof tolerances, (f: number) => Capture> = {
    duration: f => build({}, { duration: 1 + f * t.duration }),
    translation: f => build({ translation: [1, 2, 3 + f * t.translation] }),
    rotation: f => build({ rotation: turn(f * t.rotation).map(v => -v) }),
    length: f => build({ rotation: [0, 0, 0, 1 + f * t.length] }),
    scale: f => build({ scale: [1, 1 - f * t.scale, 1] }),
    weights: f => build({ weights: [[0.5, 0.25 + f * t.weights]] }),
    vertices: f => build({ vertices: [[0, 1, 2 + f * t.vertices]] }),
  }
  for (const [kind, change] of Object.entries(changes)) {
    expect(kinds(change(0.5)), kind).toEqual([])
    expect(kinds(change(2)), kind).toEqual([kind])
  }
})

test('comparison rejects structural errors, NaN and empty references', () => {
  const { samples } = build()
  expect(kinds(build({}, { clip: 'b' }))).toEqual(['clip'])
  expect(kinds(build({}, { samples: [] }))).toEqual(['samples'])
  expect(kinds(build({}, { joints: { 1: [-1] } }))).toEqual(['joints'])
  expect(kinds(build({}, { samples: [{ ...samples[0], time: 0.1 }] }))).toEqual(['time'])
  expect(kinds(build({}, { samples: [{ time: 0, nodes: { 0: pose } }] }))).toEqual(['nodes'])
  expect(kinds(build({ weights: [] }))).toEqual(['shape'])
  expect(kinds(build({ translation: [NaN, 2, 3] }))).toEqual(['translation'])
  expect(kinds(build({ rotation: [0, 0, 0, 0] }))).toEqual(['rotation', 'length'])
  expect(() => compareAnimation(build({}, { samples: [] }), build())).toThrow('Nothing to compare')

  const partial = build({}, { bindings: ['0.position'], joints: {}, samples: [{ time: 0, nodes: { 0: pose } }] })
  expect(compareAnimation(build(), partial, [0]).equal).toBe(true)
  expect(() => compareAnimation(build(), partial, [])).toThrow('Nothing to compare')
  expect(() => compareAnimation(build(), partial, [7])).toThrow('lacks a requested node')
})
