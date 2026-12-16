import { expect, test } from 'bun:test'
import type { Diagnosis } from './observer'
import { covered, median, medianInterval, p95, phases, schedule } from './stats'

test('median and nearest-rank p95', () => {
  expect(median([3, 1, 2])).toBe(2)
  expect(median([4, 1, 3, 2])).toBe(2.5)
  expect(p95(Array.from({ length: 20 }, (_, i) => 20 - i))).toBe(19)
  expect(p95([7])).toBe(7)
})

test('the bootstrap is repeatable and brackets the median', () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 50]
  const [low, high] = medianInterval(values)
  expect(medianInterval(values)).toEqual([low, high])
  expect(low).toBeLessThan(5.5)
  expect(high).toBeGreaterThan(5.5)
  expect(medianInterval([2, 2, 2])).toEqual([2, 2])
})

test('concurrent intervals count once and are clipped', () => {
  const spans = [{ start: 5, end: 8 }, { start: 0, end: 4 }, { start: 2, end: 6 }, { start: 3, end: 4 }, { start: 10, end: 12 }]
  expect(covered(spans)).toBe(10)
  expect(covered(spans, 3, 11)).toBe(6)
  expect(covered(spans, 20, 30)).toBe(0)
  expect(covered([])).toBe(0)
})

test('twenty rounds pair the modes, alternate their order and move through the positions', () => {
  const rounds = Array.from({ length: 20 }, (_, round) => schedule(round))
  const first = new Map<string, number>(), positions = new Map<string, Set<number>>()
  for (const cells of rounds) {
    expect(new Set(cells.map(c => JSON.stringify(c))).size).toBe(12)
    for (let i = 0; i < cells.length; i += 2) {
      const [a, b] = [cells[i], cells[i + 1]], pair = a.view + a.cache
      expect(b.view + b.cache).toBe(pair)
      expect(a.mode).not.toBe(b.mode)
      if (a.mode === 'eager') first.set(pair, (first.get(pair) ?? 0) + 1)
      positions.set(pair, (positions.get(pair) ?? new Set()).add(i))
    }
  }
  expect([...first.values()]).toEqual([10, 10, 10, 10, 10, 10])
  for (const seen of positions.values()) expect(seen.size).toBe(6)
})

test('critical phases add up and overlapping work stays separate', () => {
  const call = (name: string, ms: number) => ({ name, count: 1, ms, maxMs: ms, bytes: 0 })
  const span = (name: string, start: number, end: number) => ({ name, kind: 'async' as const, start, end })
  const diagnosis: Diagnosis = {
    begin: 100, attached: 110,
    network: [
      { file: 'a', start: 101, requestStart: 101, responseStart: 102, end: 103, transferSize: 1 },
      { file: 'b', start: 102, requestStart: 102, responseStart: 103, end: 105, transferSize: 1 },
    ],
    spans: [
      span('JSON.parse', 90, 91), span('JSON.parse', 103, 104), span('GLTFParser.loadScene', 104, 109),
      span('GLTFParser.loadAccessor', 104, 106), span('GLTFParser.loadMesh', 104, 108),
    ],
    frame: {
      start: 120, renderStart: 121, renderEnd: 127, end: 180, sequence: [],
      calls: [call('bufferData', 1), call('getProgramInfoLog', 2), call('useProgram', 0.5), call('drawElements', 0.5), call('readPixels', 50)],
    },
  }
  const { total, critical, within } = phases(diagnosis)
  expect(total).toBe(80)
  expect(critical).toEqual({ load: 10, wait: 10, render: 6, readback: 50, rest: 4 })
  expect(Object.values(critical).reduce((a, b) => a + b)).toBe(total)
  expect(within).toEqual({
    network: 4, text: 0, json: 1, parseStart: 0, parser: 5, geometry: 2, image: 0, hierarchy: 2,
    upload: 1, compile: 2, state: 1, renderJs: 2,
  })
})
