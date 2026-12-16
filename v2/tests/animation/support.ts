import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type Page } from '@playwright/test'
import { banzi } from '../manifest'
import type { Fault } from './client'

const synthetic = (name: string) => `/animation/fixtures/synthetic/${name}.gltf`
const khronos = (i: number) => `/animation/fixtures/khronos/Animation_Node_0${i}.gltf`
export const urls = {
  banzi: banzi.url,
  names: synthetic('names'),
  shared: synthetic('rig-shared'),
  separate: synthetic('rig-separate'),
  khronos: [0, 1, 2, 3, 4, 5].map(khronos),
}

export interface Case { name: string; url: string; clip: number }
const clips = (name: string, url: string, names: string[]) => names.map((n, clip): Case => ({ name: `${name} ${n}`, url, clip }))
export const cases = [
  ...clips('banzi2', urls.banzi, ['an1', 'an1_FENDI_PAIZI.000', 'an1_FENDI_PAIZI.001']),
  ...['linear translation', 'linear rotation', 'linear scale', 'step translation', 'cubic translation', 'cubic rotation']
    .map((what, i): Case => ({ name: `Animation_Node_0${i} ${what}`, url: urls.khronos[i], clip: 0 })),
  ...clips('names', urls.names, ['duplicates', 'targetless', 'outside']),
  ...clips('rig-shared', urls.shared, ['bend', 'smile', 'wave']),
  ...clips('rig-separate', urls.separate, ['bend', 'smile', 'wave']),
]

/** Open the page with passive listeners. Nothing is routed. */
export async function open(page: Page) {
  const requested: string[] = [], messages: string[] = []
  page.on('request', r => { if (/\/(examples|fixtures)\//.test(r.url())) requested.push(new URL(r.url()).pathname.split('/').pop()!) })
  page.on('console', m => { if (['warning', 'error'].includes(m.type())) messages.push(m.text()) })
  page.on('pageerror', e => messages.push(e.message))
  await page.goto('/animation')
  await page.waitForFunction(() => 'animation' in window)
  return { requested, messages }
}

export const play = (page: Page, { url, clip }: Omit<Case, 'name'>, times: number[], fault?: Fault) =>
  page.evaluate(([u, c, t, f]) => window.animation.play(u, c, t, f), [url, clip, times, fault] as const)

/** Every run writes a new file, so earlier evidence is never replaced. */
export async function record(name: string, data: object) {
  const folder = join(test.info().config.rootDir, 'output/animation'), stamp = new Date().toISOString().replace(/[:.]/g, '-')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, `${name.replace(/[^\w.]+/g, '-')}-${stamp}.json`), JSON.stringify(data) + '\n', { flag: 'wx' })
}
