import { expect, type Page } from '@playwright/test'
import type { Decoder, Mode, Variant } from './client'
import manifest from './resources.json' with { type: 'json' }

export type Compressed = keyof typeof manifest.variants
export const variants = Object.keys(manifest.variants) as Compressed[]
export const resources = (variant: Compressed, branch: 'Body' | 'Interior') =>
  manifest.variants[variant].resources.filter(r => r.branch === branch).map(r => r.uri)

/** Passive listeners. Fixture paths are relative to their variant folder. */
export function watch(page: Page) {
  const requested: string[] = [], failed: string[] = []
  const file = (url: string) => /\/extensions\/fixtures\/[\w-]+\/(.+)$/.exec(url)?.[1]
  page.on('request', r => { const name = file(r.url()); if (name) requested.push(name) })
  page.on('requestfailed', r => { const name = file(r.url()); if (name) failed.push(name) })
  page.on('response', r => { if (r.status() >= 400) failed.push(new URL(r.url()).pathname) })
  return { requested, failed, count: (name: string) => requested.filter(n => n === name).length }
}

export async function visit(page: Page) {
  await page.goto('/extensions')
  await page.waitForFunction(() => 'extensions' in window)
}
/** Resolves with an error message, or an empty string on success. */
export const open = (page: Page, variant: Variant, mode: Mode, without: Decoder[] = []) =>
  page.evaluate(([v, m, w]) => window.extensions.open(v, m, { without: w }), [variant, mode, without] as const)
export const load = (page: Page) => page.evaluate(() => window.extensions.load())
export const act = (page: Page, action: 'detach' | 'release' | 'dispose') =>
  page.evaluate(a => window.extensions[a](), action)
export const configure = (page: Page, decoder: Decoder) => page.evaluate(d => window.extensions.configure(d), decoder)
export const look = (page: Page, optional = true) => page.evaluate(o => window.extensions.look(o), optional)
export type Look = Awaited<ReturnType<typeof look>>

/** Stock GLTFLoader with the same decoders, on its own page: without and with Interior. */
export async function stock(page: Page, variant: Variant) {
  const control = await page.context().newPage()
  await visit(control)
  expect(await open(control, variant, 'eager')).toBe('')
  const bodyOnly = await look(control, false), complete = await look(control)
  await control.close()
  return { bodyOnly, complete }
}

export function pixelError(a: Look, b: Look) {
  const x = Buffer.from(a.pixels, 'base64'), y = Buffer.from(b.pixels, 'base64')
  let different = 0, total = 0
  for (let i = 0; i < x.length; i++) total += Math.abs(x[i] - y[i])
  for (let i = 0; i < x.length; i += 4) if (x.readUInt32LE(i) !== y.readUInt32LE(i)) different++
  return { different, mean: total / x.length }
}

/** Same pixels, graph, transforms, decoded vertices and texture format. */
export function expectSame(actual: Look, expected: Look) {
  expect(expected.covered, 'pixels covered by the model').toBeGreaterThan(1000)
  expect(expected.colors, 'distinct shaded colors').toBeGreaterThan(5)
  expect(actual.glError).toBe(0)
  expect(actual.tree).toEqual(expected.tree)
  expect(pixelError(actual, expected).different).toBe(0)
}

/** Keep evidence readable: drop pixels, keep the picture. */
export const brief = ({ pixels: _, ...rest }: Look) => rest
