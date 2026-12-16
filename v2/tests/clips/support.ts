import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { compareAnimation, type Capture } from '../animation/compare'
import { readSource } from '../animation/source'
import { open as openStock, play } from '../animation/support'
import type { Request } from './client'

export const fixture = (name: string) => `/clips/fixtures/${name}.gltf`
export const empty = { clips: 0, pending: 0, buffers: 0, bytes: 0 }

/** Open the candidate with passive listeners. Nothing is routed here. */
export async function open(page: Page, url: string, exclude: string[] = []) {
  const requested: string[] = [], failed: string[] = []
  const file = (r: { url(): string }) => /\/(?:examples|fixtures)\/(?:.*\/)?([^/]+\.bin)$/.exec(r.url())?.[1]
  page.on('request', r => { const name = file(r); if (name) requested.push(name) })
  page.on('requestfailed', r => { const name = file(r); if (name) failed.push(name) })
  await page.goto('/clips')
  await page.waitForFunction(() => 'clips' in window)
  const names = await page.evaluate(([u, e]) => window.clips.open(u, e), [url, exclude] as const)
  return { names, requested, failed, count: (name: string) => requested.filter(n => n === name).length }
}

/** Every earlier request is known once a later one has answered. */
export const flush = (page: Page) => page.evaluate(async () => { await fetch('/ready') })
export const load = (page: Page, request: Request) => page.evaluate(r => window.clips.load(r), request)
export const stats = (page: Page) => page.evaluate(() => window.clips.stats())
export const start = (page: Page, label: string, request: Request, aborted = false) =>
  page.evaluate(([l, r, a]) => window.clips.start(l, r, a), [label, request, aborted] as const)
export const cancel = (page: Page, label: string) => page.evaluate(l => window.clips.cancel(l), label)
export const settle = (page: Page, label: string) => page.evaluate(l => window.clips.settle(l), label)
export const loadNode = (page: Page, name: string) => page.evaluate(async n => { await window.clips.session.loadNode(n) }, name)
export const detach = (page: Page, name: string) => page.evaluate(n => window.clips.session.detach(n), name)
export const release = (page: Page, name: string) => page.evaluate(n => window.clips.session.release(n), name)
export const releaseClip = (page: Page, clip: number | string) => page.evaluate(c => window.clips.session.releaseClip(c), clip)

/** Load that must succeed. Returns the identity of its only clip. */
export async function loaded(page: Page, clip: number | string) {
  const { clips, error } = await load(page, clip)
  expect(error, `load clip ${clip}`).toBeUndefined()
  expect(clips).toHaveLength(1)
  return clips[0]
}

/** Expect one SelectionError. IDs compare as a sorted set. */
export async function refused(page: Page, request: Request, code: string, ids?: number[]) {
  const { clips, error } = await load(page, request)
  expect(clips).toEqual([])
  expect(error).toMatchObject({ name: 'SelectionError', code, ...ids && { ids } })
  return error
}

export interface Truth { times: number[]; stock: Capture; truth: Capture }
/** Stock playback on its own page, with everything the file dictates replaced by values read
 * without Three. `float` names a packed twin when the file encodes its keyframes. `denser`
 * adds quarter points, because any normalized blend of a half turn is right at its middle. */
export async function truths(context: BrowserContext, url: string, clips: readonly number[], { float = url, denser = false } = {}) {
  const page = await context.newPage(), source = await readSource(float), all = new Map<number, Truth>()
  await openStock(page)
  for (const clip of clips) {
    const keys = source.times(clip), times = denser ? keys.flatMap((t, i) => i ? [(keys[i - 1] + t) / 2, t] : [t]) : keys
    const stock = await play(page, { url, clip }, times)
    all.set(clip, { times, stock, truth: source.expected(clip, stock) })
  }
  await page.close()
  return all
}

/** Play a loaded candidate clip at every truth time and compare all mounted nodes. */
export async function matches(page: Page, clip: number, { times, truth }: Truth, absent: number[] = []) {
  const actual = await page.evaluate(([c, t, a]) => window.clips.play(c, t, a), [clip, times, absent] as const)
  const nodes = Object.keys(truth.samples[0].nodes).map(Number).filter(id => !absent.includes(id))
  const result = compareAnimation(truth, actual, nodes)
  expect(result.mismatches, `clip ${truth.clip} against the source file`).toEqual([])
  expect(result.compared).toBeGreaterThan(times.length)
  return { actual, result }
}

/** Keep requests for one file waiting until `open` is called. */
export async function hold(page: Page, name: string) {
  let open!: () => void, waiting = false
  const gate = new Promise<void>(resolve => { open = resolve })
  await page.route(`**/${name}`, async route => {
    waiting = true
    await gate
    await route.continue()
  })
  return { arrived: () => expect.poll(() => waiting, `${name} is requested`).toBe(true), open }
}

export const faults = ['refused connection', 'body cut short', 'server error'] as const
/** Fail the first request for a file, then leave the network alone. */
export async function failOnce(page: Page, name: string, fault: typeof faults[number]) {
  // A real socket that promises 4 KB, sends 64 bytes and closes.
  const server = createServer((_, response) => {
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 4096 })
    response.write(Buffer.alloc(64), () => setTimeout(() => response.destroy(), 20))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  await page.route(`**/${name}`, route => ({
    'refused connection': () => route.abort('connectionrefused'),
    'body cut short': () => route.continue({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}` }),
    'server error': () => route.fulfill({ status: 503, body: 'Unavailable' }),
  })[fault](), { times: 1 })
  return { close: () => server.close() }
}

/** Every run writes a new file, so earlier evidence is never replaced. */
export async function record(name: string, data: object) {
  const folder = join(test.info().config.rootDir, 'output/clips'), stamp = new Date().toISOString().replace(/[:.]/g, '-')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, `${name.replace(/[^\w.]+/g, '-')}-${stamp}.json`), JSON.stringify(data) + '\n', { flag: 'wx' })
}
