// Run from v2/:  bunx playwright test --config benchmarks/investigation/playwright.config.ts
// Then:          bun benchmarks/investigation/analyze.ts
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus, loadavg, platform, release } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { expect, test, type Browser, type BrowserContext, type CDPSession, type Page } from '@playwright/test'
import { vehicle } from '../../tests/manifest'
import { look, transfers } from '../../tests/browser/support'
import type { Diagnosis } from './observer'
import { schedule, type Cell } from './stats'
import { verify } from '../lab/browser'

const rounds = 20
const categories = ['gpu', 'gpu.angle']
const files = {
  eager: ['vehicle.gltf', ...vehicle.startup, ...vehicle.delayed].sort(),
  lazy: ['vehicle.gltf', ...vehicle.startup].sort(),
}

/** Cores in use across the whole machine since an earlier snapshot. */
const snapshot = () => cpus().map(c => c.times)
function busyCores(before: ReturnType<typeof snapshot>) {
  return snapshot().reduce((sum, now, i) => {
    const idle = now.idle - before[i].idle
    const total = Object.values(now).reduce((a, b) => a + b) - Object.values(before[i]).reduce((a, b) => a + b)
    return sum + (total ? 1 - idle / total : 0)
  }, 0)
}

/** CPU time of every GPU process thread, including SwiftShader's workers. */
async function gpuCpuMs(cdp: CDPSession) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  return processInfo.filter(p => p.type === 'GPU').reduce((sum, p) => sum + p.cpuTime * 1000, 0)
}

interface TraceEvent { name: string; ph: string; dur?: number; tdur?: number }
/** Longest occurrence of each wait. `cpu` is the CPU time of the thread that waited. */
function reduceTrace(buffer: Buffer) {
  const { traceEvents } = JSON.parse(buffer.toString()) as { traceEvents: TraceEvent[] }
  const longest = (name: string) => traceEvents.filter(e => e.ph === 'X' && e.name === name)
    .map(e => ({ ms: (e.dur ?? 0) / 1000, cpu: (e.tdur ?? 0) / 1000 })).sort((a, b) => b.ms - a.ms)[0]
  return { readPixels: longest('GLES2::ReadPixels'), finish: longest('ContextVk::finishImpl') }
}

async function observe(browser: Browser, cdp: CDPSession, page: Page, { view, mode }: Cell) {
  // Nothing of ours is rendering during this window, so it shows everyone else's load.
  const idle = snapshot()
  await sleep(150)
  const otherCores = busyCores(idle), startedAt = new Date().toISOString(), load1 = loadavg()[0]
  await page.goto(view === 'probed' ? '/diagnostic' : '/')
  if (view === 'traced') await browser.startTracing(page, { categories })
  const gpuBefore = await gpuCpuMs(cdp), during = snapshot()
  const { firstFrameMs, uploadAndDrawMs } = await page.evaluate(m => window.viewer.open('vehicle', m), mode)
  const cores = busyCores(during), gpuCpu = await gpuCpuMs(cdp) - gpuBefore
  const trace = view === 'traced' ? reduceTrace(await browser.stopTracing()) : undefined
  // Everything below runs after the timed section. The next frame repeats the draw with its pipeline ready.
  const repeatDrawMs = await page.evaluate(async () => (await window.viewer.frame()).uploadAndDrawMs)
  const diagnosis = view === 'probed' ? await page.evaluate(() => window.diagnosis) as Diagnosis : undefined
  const { covered, mounts, allocated } = await look(page), assets = await transfers(page)
  return {
    startedAt, otherCores, load1, firstFrameMs, uploadAndDrawMs, repeatDrawMs, cores, gpuCpuMs: gpuCpu,
    covered, mounts: mounts.length, allocated, assets, trace, diagnosis,
  }
}
export type Observation = Cell & { phase: 'pilot' | 'timed'; round: number; position: number } & Awaited<ReturnType<typeof observe>>

async function run(browser: Browser, baseURL: string, name: string, cells: (round: number) => Cell[]) {
  const hardware = name === 'hardware' ? await verify(browser) : undefined
  const runs: Observation[] = [], sequences: Record<string, string[]> = {}
  const cdp = await browser.newBrowserCDPSession()
  const warm = new Map<string, { context: BrowserContext; page: Page }>()
  const fresh = async () => {
    const context = await browser.newContext({ baseURL })
    return { context, page: await context.newPage() }
  }
  let gpu = 'unknown'
  try {
    // Round -1 starts the browser and fills each warm cache. It never enters the results.
    for (let round = -1; round < rounds; round++) for (const [position, cell] of cells(Math.max(round, 0)).entries()) {
      const key = cell.view + cell.mode
      const visitor = cell.cache === 'warm' && warm.get(key) || await fresh()
      const observation = await observe(browser, cdp, visitor.page, cell)
      gpu = await visitor.page.evaluate(() => window.viewer.gpu())
      if (hardware) {
        expect(gpu).not.toMatch(/software|swiftshader|llvmpipe|unknown/i)
        expect(gpu).toMatch(/Apple M\d|NVIDIA|AMD|Intel|Radeon/i)
      }
      const commands = observation.diagnosis?.frame.sequence
      if (commands) {
        const hash = createHash('sha256').update(commands.join('\n')).digest('hex').slice(0, 12)
        sequences[hash] ??= commands
        observation.diagnosis!.frame.sequence = [hash]
      }
      runs.push({ phase: round < 0 ? 'pilot' : 'timed', round, position, ...cell, ...observation })
      if (cell.cache === 'cold') await visitor.context.close()
      else {
        // Leave the viewer, or its render loop would keep running beside other samples.
        await visitor.page.goto('/ready')
        warm.set(key, visitor)
      }
    }
  } finally {
    for (const { context } of warm.values()) await context.close()
    const folder = pathToFileURL(`${process.env.RESULTS ?? join(test.info().config.rootDir, 'results')}/`)
    await mkdir(folder, { recursive: true })
    const { runs: _, ...header } = {
      study: name, rounds, gpu, hardware, browser: browser.version(), node: process.version, cores: cpus().length,
      machine: `${platform()} ${release()} ${cpus()[0]?.model}`, power: platform() === 'darwin'
        ? execFileSync('pmset', ['-g', 'batt']).toString().split('\n')[0] : 'unknown', sequences, runs,
    }
    // One observation per line. `wx` never replaces earlier evidence.
    await writeFile(new URL(`${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, folder),
      `${JSON.stringify(header).slice(0, -1)},"runs":[\n${runs.map(r => JSON.stringify(r)).join(',\n')}\n]}\n`, { flag: 'wx' })
  }
  // Checked after saving, so a bad label or picture fails the run without losing it.
  if (!hardware) expect(gpu).toContain('SwiftShader')
  for (const { phase, round, view, mode, cache, covered, mounts, assets } of runs) {
    const label = `${phase} ${round} ${view} ${mode} ${cache}`
    expect(covered, label).toBeGreaterThan(1000)
    expect(mounts, label).toBe(mode === 'lazy' ? 0 : 1)
    expect(assets.map(a => a.url.split('/').pop()!).sort(), label).toEqual(files[mode])
    for (const asset of assets) expect(asset.transferSize > 0, `${label} ${asset.url}`).toBe(phase === 'pilot' || cache === 'cold')
  }
}

test('vehicle first frame, rotated', async ({ browser, baseURL }) => {
  test.setTimeout(20 * 60_000)
  if (process.env.LAB_PARITY === '1') {
    // The CDP trace decoder is specific to Vulkan on SwiftShader. Keep
    // the original viewer and diagnostic bundle on Metal.
    return run(browser, baseURL!, 'hardware', round => schedule(round).filter(c => c.view !== 'traced'))
  }
  await run(browser, baseURL!, 'rotated', schedule)
})

// Can contention alone reach the historical numbers? Spinning processes compete for every core.
for (const [name, perCore] of [['contended', 1], ['overloaded', 4]] as const) {
  test(`vehicle first frame, ${name}`, async ({ browser, baseURL }) => {
    test.skip(process.env.LAB_CONTENTION !== '1', 'CPU contention is an opt-in diagnostic')
    test.setTimeout(10 * 60_000)
    // Stop on parent exit even if Playwright is interrupted before its finally.
    const work = 'const parent=process.ppid, end=Date.now()+600000; while(process.ppid===parent && Date.now()<end){for(let i=0;i<1000000;i++);}'
    const spinners = cpus().flatMap(() => Array.from({ length: perCore }, () => spawn(process.execPath, ['-e', work])))
    try {
      await run(browser, baseURL!, name, round => schedule(round, [{ view: 'plain', cache: 'cold' }]))
    } finally {
      for (const spinner of spinners) spinner.kill()
    }
  })
}
