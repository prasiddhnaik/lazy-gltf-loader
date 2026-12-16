import { test, expect } from 'bun:test'
import { cpus } from 'node:os'
import { busySince } from './conditions'

test('load monitor returns bounded system-wide busy core count', async () => {
  const cores = cpus().length, read = busySince()
  await Bun.sleep(50)
  const busyBefore = read()
  expect(cores).toBeGreaterThan(0)
  expect(busyBefore).toBeGreaterThanOrEqual(0)
  expect(busyBefore).toBeLessThanOrEqual(cores)
})
