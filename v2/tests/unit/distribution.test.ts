import { expect, test } from 'bun:test'
import { distribution, summarize } from '../../benchmarks/lab/summary'

test('performance report uses midpoint median and nearest-rank p95 without dropping outliers', () => {
  const values = Array.from({ length: 19 }, (_, i) => i + 1)
  expect(distribution([5000, ...values])).toEqual({ min: 1, max: 5000, median: 10.5, p95: 19 })
  expect(distribution(values).median).toBe(10)
  expect(() => distribution([])).toThrow()
  expect(() => distribution([0, NaN])).toThrow()
  expect(() => summarize([], ['Loopback'])).toThrow()
})

test.each([['', 48], ['slow/', 12]] as const)('recorded series %s preserves 20 observations per configuration', async (subdir, cells) => {
  const path = import.meta.dir + '/../../results/stage-2.5/' + subdir
  const { gunzipSync } = await import('node:zlib')
  const rows = JSON.parse(gunzipSync(await Bun.file(path + 'samples.json.gz').bytes()).toString())
  const { metadata, groups } = await Bun.file(path + 'summary.json').json()
  const networks = metadata.profiles.map((p: { name: string }) => p.name)
  expect(rows).toHaveLength(cells * 20)
  expect(groups).toHaveLength(cells)
  expect(metadata.rounds).toHaveLength(20)
  for (const { conditions } of rows) expect(conditions.busyBefore).toBeLessThan(conditions.cores / 2)
  expect(summarize(rows, networks)).toEqual(groups)
  const first = rows[0]
  expect(() => summarize([{ ...first, hash: 0 }, ...rows.slice(1)], networks)).toThrow()
  expect(() => summarize([{ ...first, cache: 'warm' }, ...rows.slice(1)], networks)).toThrow()
})
