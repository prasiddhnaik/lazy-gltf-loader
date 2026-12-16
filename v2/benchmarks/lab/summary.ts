import { contrasts } from './paired'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import type { Sample } from './engine'
import { models } from './models'
import { verifyTrial, signature } from './guards'

export type Trial = Sample & { iteration: number; timestamp: string }

export function distribution(numbers: number[]) {
  const a = [...numbers].sort((a,b) => a - b)
  assert(a.length && a.every(Number.isFinite), 'Expected nonempty finite samples')
  const mid = a.length / 2
  return { median: (a[Math.floor(mid)] + a[Math.ceil(mid) - 1]) / 2,
    p95: a[Math.ceil(0.95 * a.length) - 1], min: a[0], max: a.at(-1)! }
}
export const metrics = ['initialMs','initialReadyMs','initialDrawMs','activationMs','activationReadyMs',
  'activationDrawMs','maxGapMs','fps','initialBytes','activationBytes','geometryBytes','textureBytes',
  'geometries','textures','drawCalls','triangles'] as const

export function summarize(rows: Trial[], networks: string[]) {
  const groups = []
  for (const { id: model } of models) for (const network of networks) for (const cache of ['cold','warm']) {
    // Supplemental constrained-link test only covers the two smallest fixtures.
    if (network === '10 Mbps · 80 ms' && !['vehicle', 'CesiumMilkTruck'].includes(model)) continue
    for (const mode of ['stock','lazy','split']) {
      const group = rows.filter(r => r.model === model && r.network === network && r.cache === cache && r.mode === mode)
      assert.equal(group.length, 20, [model, mode, network, cache].join(' '))
      assert.deepEqual(group.map(r => r.iteration), Array.from({ length: 20 }, (_, i) => i))
      const reference = rows.find(r => r.model === model && r.mode === 'stock')!
      for (const row of group) {
        verifyTrial(row)
        assert.deepEqual(signature(row), signature(reference), 'Mismatched rendering for ' + model)
      }
      const stats = Object.fromEntries(metrics.map(key => [key, distribution(group.map(r => r[key]!))]))
      // Compare at the clock's tenth-millisecond resolution. Subtraction
      // often turns a normal interval into 16.700000000000017.
      groups.push({ model, network, cache, mode, samples: group.length,
        overBudget: group.filter(r => Math.round(r.maxGapMs * 10) > 167).length,
        longGaps: group.filter(r => r.maxGapMs >= 25).length, ...stats })
    }
  }
  assert.equal(rows.length, groups.length * 20)
  return groups
}

if (import.meta.main) {
  const source = process.argv[2], dir = process.argv[3] ?? source
  assert(source, 'Pass a matrix output directory')
  const metadata = await Bun.file(source + '/metadata.json').json()
  const rows: Trial[] = (await Bun.file(source + '/samples.ndjson').text()).trim().split('\n').map(line => JSON.parse(line))
  const groups = summarize(rows, metadata.profiles.map((p: { name: string }) => p.name))
  const quote = (v: unknown) => '"' + (typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll('"', '""') + '"'
  const csv = [Object.keys(rows[0]).join(','), ...rows.map(r => Object.values(r).map(quote).join(','))].join('\n')
  await Bun.write(dir + '/samples.json.gz', gzipSync(JSON.stringify(rows), { level: 9 }))
  await Bun.write(dir + '/samples.csv.gz', gzipSync(csv + '\n', { level: 9 }))
  await Bun.write(dir + '/summary.json', JSON.stringify({ metadata, groups, pairs: contrasts(rows) }, null, 2) + '\n')
  console.log(rows.length, 'verified trials across', groups.length, 'configurations')
}
