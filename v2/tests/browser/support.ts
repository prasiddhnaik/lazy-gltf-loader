import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page, type Request } from '@playwright/test'
import type { Asset, Mode } from './client'

const isAsset = (url: string) => /\/(examples|fixtures)\//.test(url)
const file = (request: Request) => new URL(request.url()).pathname.split('/').pop()!

/** Passive listeners. They never route, so the browser cache stays on. */
export function watch(page: Page) {
  const requested: string[] = [], failed: string[] = []
  page.on('request', r => { if (isAsset(r.url())) requested.push(file(r)) })
  page.on('requestfailed', r => { if (isAsset(r.url())) failed.push(file(r)) })
  return { requested, failed, count: (name: string) => requested.filter(n => n === name).length }
}

/** Resource Timing for assets. `transferSize` is 0 when the cache answered. */
export const transfers = (page: Page) => page.evaluate(() =>
  (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter(e => /\/(examples|fixtures)\//.test(e.name))
    .map(e => ({ url: e.name, transferSize: e.transferSize, encodedBodySize: e.encodedBodySize })))

export async function start(page: Page, asset: Asset, mode: Mode) {
  await page.goto('/')
  return page.evaluate(([a, m]) => window.viewer.open(a, m), [asset, mode] as const)
}

/** Look at one state: pixels, authored graph and resources. */
export const look = (page: Page) => page.evaluate(() =>
  ({ ...window.viewer.graph(), ...window.viewer.snapshot(), ...window.viewer.resources() }))
export type Look = Awaited<ReturnType<typeof look>>

export function differentPixels(a: Look, b: Look) {
  const x = Buffer.from(a.pixels, 'base64'), y = Buffer.from(b.pixels, 'base64')
  let count = 0
  for (let i = 0; i < x.length; i += 4) if (x.readUInt32LE(i) !== y.readUInt32LE(i)) count++
  return count
}

export function expectVisible(state: Look) {
  expect(state.covered, 'pixels covered by the model').toBeGreaterThan(1000)
  expect(state.colors, 'distinct shaded colors').toBeGreaterThan(5)
}

/** Every run writes a new file, so earlier evidence is never replaced. */
export async function record(name: string, data: unknown) {
  const { config } = test.info(), folder = join(config.rootDir, 'output')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, `${name}-${stamp}.json`), JSON.stringify(data, null, 2), { flag: 'wx' })
}
