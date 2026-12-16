// Installs one packed archive beside three 0.185.0, 0.186.0 and 0.187.0 and records what really happens.
// From v2, after bun run package:local:
//   bun tests/compatibility/check.ts output/lazy-gltf-loader-<version>.tgz
//
// Checks decide the exit code. They use the archive exactly as packed. A revision inside the package's peer
// range must work. Any other revision must be refused with a typed error before the first network request.
// Observations never decide anything and are never called a pass. They come from the stock loader, and from
// throwaway copies of the package without its revision gate. They are no evidence of support.
//
// Every run keeps its applications, logs and raw results in output/compatibility/runs/. Nothing is deleted.
import { chromium, type Browser } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { compareAnimation, type Capture } from '../animation/compare'
import { readSource } from '../animation/source'
import { documents } from './documents'
import { adapterNeeds, bypassGate, differences, judge, type Attempt, type Failure, type Verdict } from './verdict'

const versions = ['0.185.0', '0.186.0', '0.187.0']
const typescript = '6.0.3'

const [tarArgument] = process.argv.slice(2)
if (!tarArgument) throw new Error('Usage: bun tests/compatibility/check.ts <package.tgz>')
const tar = await realpath(resolve(tarArgument)), tarBytes = await Bun.file(tar).bytes()
const tests = await realpath(join(import.meta.dir, '..')), v2 = dirname(tests)
const output = join(v2, 'output/compatibility')
await mkdir(join(output, 'runs'), { recursive: true })
const root = await realpath(await mkdtemp(join(output, 'runs', new Date().toISOString().replace(/[:.]/g, '-') + '-')))
const logs = join(root, 'logs')
await mkdir(logs)
const node = Bun.which('node')
if (!node) throw new Error('Node.js is required, as for the other v2 tests')
console.log(`Run: ${root}`)
// A run that stops early must not leave an older result behind as the latest one.
await writeFile(join(output, 'report.json'), JSON.stringify({ schema: 1, run: relative(v2, root), result: 'incomplete' }, null, 2) + '\n')

const revisionOf = (version: string) => version.split('.')[1]
const sha256 = (data: string | Uint8Array) => Bun.SHA256.hash(data, 'hex')
const inside = (parent: string, path: string) => path === parent || path.startsWith(parent + sep)

// Results

interface Check { revision: string; name: string; ok: boolean; expected?: unknown; actual?: unknown }
interface Observation { revision: string; lane: string; subject: string; result: string; detail?: unknown }
const checks: Check[] = [], observations: Observation[] = [], raw: Record<string, unknown> = {}

function check(revision: string, name: string, actual: unknown, expected: unknown = true) {
  const ok = Bun.deepEquals(actual, expected)
  checks.push({ revision, name, ok, ...ok ? {} : { expected, actual } })
  console.log(`${ok ? 'pass' : 'FAIL'}  r${revision}  ${name}`)
  if (!ok) console.log(`      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)?.slice(0, 600)}`)
}
function observe(revision: string, lane: string, subject: string, result: string, detail?: unknown) {
  observations.push({ revision, lane, subject, result, detail })
  console.log(`note  r${revision}  [${lane}] ${subject}: ${result}`)
}
/** Full lists stay in raw.json. */
const brief = (list: string[]) => ({ count: list.length, first: list.slice(0, 12) })

// Processes and files

const env = { ...process.env }
for (const name of ['NODE_PATH', 'NODE_OPTIONS', 'BUN_OPTIONS']) delete env[name]
let commands = 0
async function run(name: string, command: string[], cwd: string) {
  const child = Bun.spawn(command, { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 120_000 })
  const [stdout, stderr, code] = await Promise.all(
    [new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  const log = `$ ${command.join(' ')}\n${stdout}${stderr}\nexit ${code}\n`
  await writeFile(join(logs, `${String(++commands).padStart(3, '0')}-${name}.txt`), log)
  return { stdout, stderr, code, log }
}
async function must(name: string, command: string[], cwd: string) {
  const result = await run(name, command, cwd)
  if (result.code) throw new Error(`${name} failed\n${result.log}`)
  return result
}
async function digests(folder: string) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => relative(folder, join(entry.parentPath, entry.name))).sort()
  return Object.fromEntries(await Promise.all(files.map(async path => [path, sha256(await Bun.file(join(folder, path)).bytes())])))
}

// The archive

const unpacked = join(root, 'archive')
await mkdir(unpacked)
await must('unpack', ['tar', '-xzf', tar, '-C', unpacked], root)
const packed = join(unpacked, 'package'), packedDigests = await digests(packed)
const manifest = await Bun.file(join(packed, 'package.json')).json()
const builtCode = await Bun.file(join(packed, 'dist/index.js')).text()
const peer: string = manifest.peerDependencies.three
const supported = versions.filter(version => Bun.semver.satisfies(version, peer))
// Without a supported revision the exploratory lanes would have no working control.
if (!supported.length) throw new Error(`The peer range ${peer} covers none of ${versions.join(', ')}`)
const reference = supported.at(-1)!
const bypass = bypassGate(builtCode), needs = adapterNeeds(builtCode)
for (const [kind, names] of Object.entries(needs)) if (!names.length) throw new Error(`Found no ${kind} members in the built adapter`)
// The archive also ships its sources. They must name the same parser members, or the list above is incomplete.
const sources = await Promise.all(Object.keys(packedDigests).filter(path => path.startsWith('src/')).map(path => Bun.file(join(packed, path)).text()))
const inSource = adapterNeeds(sources.join('\n')).parser.filter(name => !needs.parser.includes(name))
if (inSource.length) throw new Error(`Parser members missing from the built list: ${inSource.join(', ')}`)

/** A new application with its own Three.js, types and copy of the archive. */
async function consumer(version: string, kind: string) {
  const app = join(root, `r${revisionOf(version)}`, kind)
  await mkdir(join(app, 'src'), { recursive: true })
  await Bun.write(join(app, basename(tar)), tarBytes)
  await writeFile(join(app, 'package.json'), JSON.stringify({
    name: `compatibility-${kind}`, private: true, type: 'module',
    dependencies: { three: version, [manifest.name]: `./${basename(tar)}` },
    devDependencies: { '@types/three': version, typescript },
  }, null, 2))
  // Without one, Bun would pick up the configuration of the repository.
  await writeFile(join(app, 'tsconfig.json'), '{}\n')
  for (const [target, source] of [
    ['contract', 'compatibility/contract.ts.txt'], ['page', 'compatibility/page.ts.txt'],
    ['no-op-setters', 'compatibility/no-op-setters.ts.txt'], ['types', 'consumer/types.ts.txt'],
    ['negative', 'consumer/negative.ts.txt'], ['capture', 'animation/capture.ts'], ['compare', 'animation/compare.ts'],
  ]) await Bun.write(join(app, 'src', `${target}.ts`), await Bun.file(join(tests, source)).bytes())
  await writeFile(join(app, 'src/altered-page.ts'), `import './no-op-setters'\nimport './page'\n`)
  const install = await must('install', [process.execPath, 'install'], app)
  return { app, installed: join(app, 'node_modules', manifest.name), install }
}

async function threes(app: string) {
  const found: string[] = []
  for (const path of new Bun.Glob('**/package.json').scanSync({ cwd: join(app, 'node_modules'), followSymlinks: true })) {
    const { name, version } = await Bun.file(join(app, 'node_modules', path)).json()
    if (name === 'three') found.push(`${dirname(path)} ${version}`)
  }
  return [...new Set(found)].sort()
}

/** Bundle one page and prove that all of it comes from this application and a single Three.js. */
async function bundle(revision: string, lane: string, app: string, entry: string) {
  const name = entry.replace(/\.ts$/, '')
  await must('bundle', [process.execPath, 'build', `src/${entry}`, '--target=browser', '--format=esm',
    `--outfile=bundle/${name}.js`, `--metafile=bundle/${name}.json`], app)
  const { inputs } = await Bun.file(join(app, `bundle/${name}.json`)).json() as { inputs: Record<string, unknown> }
  const modules = await Promise.all(Object.keys(inputs).map(path => realpath(resolve(app, path))))
  const three = join(app, 'node_modules/three')
  const cores = modules.filter(path => /\/build\/three\.[\w.]*js$/.test(path)).map(path => relative(three, path)).sort()
  check(revision, `${lane}: the page bundles one Three.js and the installed package, with nothing from outside`,
    [cores, modules.filter(path => basename(dirname(path)) === 'dist' && path.includes(manifest.name)), modules.filter(path => !inside(app, path))],
    [['build/three.core.js', 'build/three.module.js'], [join(app, 'node_modules', manifest.name, 'dist/index.js')], []])
  return join(app, `bundle/${name}.js`)
}

// Fixtures

interface StaticCase { url: string; optional: string }
const vehicle = '/fixtures/vehicle/vehicle.gltf'
const compressed = (name: string) => `/extensions/fixtures/${name}/vehicle.gltf`
const statics: Record<string, StaticCase> = {
  vehicle: { url: vehicle, optional: 'Interior' },
  banzi2: { url: '/examples/banzi2/banzi2.gltf', optional: 'FENDI_PAIZI.001' },
  ...Object.fromEntries(['draco', 'meshopt', 'ktx2', 'combined'].map(name => [name, { url: compressed(name), optional: 'Interior' }])),
  ...Object.fromEntries(Object.keys(documents).map(name => [name, { url: `/generated/${name}/model.gltf`, optional: 'Interior' }])),
}
/** One damaged file per case. `zero` keeps its length and clears its content, which only a decoder can notice. */
const damaged = [
  { name: 'failed download', like: 'vehicle', file: 'interior.bin', url: `/damaged/503/interior.bin${vehicle}` },
  ...Object.entries({ draco: 'interior.drc', meshopt: 'interior.bin', ktx2: 'interior.ktx2' })
    .map(([like, file]) => ({ name: `corrupt ${like}`, like, file, url: `/damaged/zero/${file}${compressed(like)}` })),
]
const withoutDecoder = ['draco', 'meshopt', 'ktx2']
const synthetic = '/animation/fixtures/synthetic/'
const animated = [
  { url: '/examples/banzi2/banzi2.gltf', optional: ['FENDI_PAIZI.001'] },
  { url: `${synthetic}rig-separate.gltf`, optional: ['Face'] },
  { url: `${synthetic}rig-shared.gltf`, optional: ['Face'] },
  ...[0, 1, 2, 3, 4, 5].map(i => ({ url: `/animation/fixtures/khronos/Animation_Node_0${i}.gltf`, optional: [] as string[] })),
]
const clips = (await Promise.all(animated.map(async ({ url, optional }) => {
  const source = await readSource(url)
  return source.json.animations.map((_, clip) => ({
    name: `${basename(url, '.gltf')} clip ${clip}`, url, clip, optional, source, times: source.times(clip), nodes: source.json.nodes.length,
  }))
}))).flat()

/** Serves fixtures, plus one page with the decoders of its own Three.js. `log` holds every request for a model file. */
function serve(app: string, page?: string) {
  const log: string[] = [], seen = new Set<string>()
  async function file(path: string): Promise<Blob | string | undefined> {
    const [, folder, name, rest] = /^\/([\w-]+)\/([\w-]+)\/(.*)$/.exec(path) ?? []
    if (path.includes('..') || !folder) return
    if (folder === 'decoders')
      return Bun.file(join(app, 'node_modules/three/examples/jsm/libs', name === 'draco' ? 'draco/gltf' : 'basis', rest))
    if (folder === 'generated') {
      const own = documents[name]?.[rest]
      if (own !== undefined) return typeof own === 'string' ? own : new Blob([own.slice()])
      const base = name === 'embedded-ktx2' ? 'extensions/fixtures/ktx2' : 'fixtures/vehicle'
      return Bun.file(join(tests, base, rest))
    }
    if (folder === 'examples') return Bun.file(join(dirname(v2), path))
    if (['fixtures', 'extensions', 'animation'].includes(folder)) return Bun.file(join(tests, path))
  }
  const headers = { 'Cache-Control': 'no-store' }
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === '/') return new Response('<!doctype html><link rel="icon" href="data:,"><script type="module" src="/page.js"></script>',
        { headers: { ...headers, 'Content-Type': 'text/html' } })
      if (pathname === '/page.js' && page) return new Response(Bun.file(page), { headers })
      log.push(pathname)
      const [, damage, target, path = pathname] = /^\/damaged\/(503|zero)\/([\w.]+)(\/.*)$/.exec(pathname) ?? []
      const found = await file(path)
      if (found === undefined || (found instanceof Blob && 'exists' in found && !await (found as Bun.BunFile).exists()))
        return new Response('Not found', { status: 404 })
      if (damage && basename(path) === target && !seen.has(pathname)) {
        seen.add(pathname)
        if (damage === '503') return new Response(null, { status: 503 })
        return new Response(new Uint8Array((await new Response(found).arrayBuffer()).byteLength), { headers })
      }
      return new Response(found, { headers })
    },
  })
  return { server, log, url: server.url.href.replace(/\/$/, '') }
}

// Browser

type Outcome<T = unknown> = { value: T; error?: undefined } | { value?: undefined; error: Failure }
interface Mounted { initial: unknown; mounted: unknown; left: unknown; reloaded: unknown; fresh: boolean }
interface Retried { failed: boolean; left: unknown; mounted: unknown }

/** Chromium sometimes fails to start on a busy machine. Retry only the launch, never a measurement, and report it. */
let launchRetries = 0
async function launch(): Promise<Browser> {
  for (let tries = 1; ; tries++) {
    try {
      return await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'], timeout: 30_000 })
    } catch (error) {
      if (tries === 3) throw error
      launchRetries++
      console.log(`Chromium did not start. Trying again (${tries} of 2)`)
    }
  }
}

/** One browser process per lane, so an altered Three.js cannot reach any other measurement. */
async function open(revision: string, lane: string, app: string, entry: string) {
  const { server, log, url } = serve(app, await bundle(revision, lane, app, entry))
  let browser: Browser | undefined
  const duplicates: string[] = []
  try {
    browser = await launch()
    const page = await browser.newPage()
    page.on('console', message => { if (/multiple instances/i.test(message.text())) duplicates.push(message.text()) })
    await page.goto(url)
    await page.waitForFunction(() => 'probe' in window, undefined, { timeout: 30_000 })
    const actual = await page.evaluate(() =>
      [(window as unknown as { probe: { revision: string } }).probe.revision, (window as unknown as { __THREE__: string }).__THREE__])
    check(revision, `${lane}: the page runs only r${revision}`, [...actual, ...duplicates], [revision, revision])
    return {
      log, version: browser.version(),
      async call<T>(method: string, ...args: unknown[]): Promise<Outcome<T>> {
        const work = page.evaluate(([name, list]) =>
          (window as unknown as { probe: Record<string, (...a: unknown[]) => Promise<unknown>> }).probe[name](...list),
        [method, args] as [string, unknown[]]) as Promise<Outcome<T>>
        let timer: ReturnType<typeof setTimeout> | undefined
        const limit = new Promise<Outcome<T>>(resolve => {
          timer = setTimeout(() => resolve({
            error: { name: 'Timeout', message: `${method} did not settle within 30 seconds`, typed: false },
          }), 30_000)
        })
        return Promise.race([work, limit]).finally(() => clearTimeout(timer))
      },
      async close() { await browser!.close(); await server.stop(true) },
    }
  } catch (error) {
    await browser?.close()
    await server.stop(true)
    throw error
  }
}
type Page = Awaited<ReturnType<typeof open>>
const describeFailure = ({ name, code, message }: Failure) => `${name}${code ? ` ${code}` : ''}: ${message}`

type Stock = { statics: Record<string, Outcome>; clips: Record<string, Outcome<Capture>>; bare: Record<string, Outcome>; concurrent: Outcome<boolean[][]> }
async function stockResults(page: Page): Promise<Stock> {
  const result: Stock = { statics: {}, clips: {}, bare: {}, concurrent: await page.call('concurrent', vehicle) }
  for (const [name, { url }] of Object.entries(statics)) result.statics[name] = await page.call('stock', url)
  for (const name of withoutDecoder) result.bare[name] = await page.call('stock', compressed(name), false)
  for (const { name, url, clip, times } of clips) result.clips[name] = await page.call<Capture>('stockClip', url, clip, times)
  return result
}

/** Each load must have textures, and each texture its image. */
const complete = (loads: boolean[][]) =>
  loads.flatMap((found, i) => found.length && found.every(Boolean) ? [] : [`load ${i + 1} has a texture without an image`])

/** Run every lazy case. `report` receives an empty list when the package matched, or each way it did not. */
async function lazyResults(revision: string, lane: string, page: Page, stock: Stock, report: (subject: string, problems: string[]) => void) {
  const results: Record<string, Outcome> = {}
  const settle = <T>(subject: string, outcome: Outcome<T>, inspect: (value: T) => string[]) => {
    results[subject] = outcome
    const found = outcome.error ? [describeFailure(outcome.error)] : inspect(outcome.value)
    // Names that Three invents depend on loading order, also between two stock parsers. Authored names must match.
    const invented = found.filter(path => path.includes('/generatedName'))
    if (invented.length) observe(revision, lane, `${subject}, part names invented by Three.js`, `${invented.length} differ from stock`, brief(invented))
    report(subject, found.filter(path => !invented.includes(path)))
  }
  for (const [name, { url, optional }] of Object.entries(statics)) {
    const expected = stock.statics[name].value
    settle(`static ${name}`, await page.call<Mounted>('lazy', url, optional), value => [
      ...JSON.stringify(value.initial).includes(`"name":${JSON.stringify(optional)}`) ? ['the optional node was present at the start'] : [],
      ...differences(expected, value.mounted, 'mounted'), ...differences(value.initial, value.left, 'released'),
      ...differences(expected, value.reloaded, 'reloaded'), ...value.fresh ? [] : ['release kept the old node'],
    ])
  }
  for (const { name, like, file, url } of damaged) {
    const expected = stock.statics[like].value
    page.log.length = 0
    settle(`retry after ${name}`, await page.call<Retried>('retry', url, 'Interior'), value => [
      ...value.failed ? [] : ['the damaged file went unnoticed'],
      ...JSON.stringify(value.left).includes('"name":"Interior"') ? ['a failed node was mounted'] : [],
      ...differences(expected, value.mounted, 'retried'),
      ...page.log.filter(path => basename(path) === file).length === 2 ? [] : ['the damaged file was not requested exactly twice'],
    ])
  }
  settle('two sessions at once with Cache.enabled', await page.call<boolean[][]>('concurrent', vehicle, 'Interior'), complete)
  for (const { name, url, clip, times, optional, source, nodes } of clips) {
    settle(`animation ${name}`, await page.call<Capture>('lazyClip', url, clip, times, optional, nodes), value => {
      const { compared, mismatches } = compareAnimation(source.expected(clip, stock.clips[name].value!), value)
      return [...compared ? [] : ['nothing was compared'], ...mismatches.map(mismatch => JSON.stringify(mismatch).slice(0, 300))]
    })
  }
  return results
}

// One revision at a time

interface Summary { version: string; insidePeerRange: boolean; verdict: Verdict | 'mixed, see runtimes'; runtimes: Record<string, Verdict>; attempts: Attempt[] }
const summaries: Summary[] = [], stocks: Record<string, Stock> = {}
const internals: Record<string, Record<string, Record<string, string | null>>> = {}
let chromiumVersion = ''

for (const version of versions) {
  const revision = revisionOf(version), inRange = supported.includes(version), required = revisionOf(reference)
  const lane = 'untouched archive'
  const { app, installed, install } = await consumer(version, 'untouched')
  /** Inside the peer range a result is a requirement. Outside it, the same result is only information. */
  const expectOrNote = (name: string, actual: unknown, expected: unknown, words: [same: string, other: string]) => {
    if (inRange) check(revision, name, actual, expected)
    else observe(revision, lane, name, Bun.deepEquals(actual, expected) ? words[0] : words[1], actual)
  }

  check(revision, 'one Three.js is installed', await threes(app), [`three ${version}`])
  check(revision, 'the types belong to the same release',
    (await Bun.file(join(app, 'node_modules/@types/three/package.json')).json()).version, version)
  check(revision, 'installed files equal the archive', await digests(installed), packedDigests)
  const warning = /incorrect peer dependency "three@[^"]+"/.exec(install.log)?.[0] ?? null
  expectOrNote('Bun peer dependency warning', warning, null, ['none', 'a warning only, the install succeeds'])

  // Strict TypeScript with library declarations checked, in both module modes.
  const tsc = join(app, 'node_modules/typescript/bin/tsc')
  for (const [mode, options] of Object.entries({ nodenext: { module: 'NodeNext' }, bundler: { module: 'ESNext', moduleResolution: 'bundler' } })) {
    const project = async (name: string, files: string[], extra = {}) => {
      await writeFile(join(app, `tsconfig.${mode}.${name}.json`), JSON.stringify({
        compilerOptions: {
          target: 'ES2022', lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: [], strict: true, skipLibCheck: false,
          rootDir: 'src', outDir: mode, ...options, ...extra,
        }, files: files.map(file => `src/${file}.ts`),
      }, null, 2))
      return run(`r${revision}-${mode}-${name}`, [node!, tsc, '-p', `tsconfig.${mode}.${name}.json`, '--pretty', 'false', '--listFiles'], app)
    }
    const errors = (text: string) => [...text.matchAll(/^(.+?)\((\d+),\d+\): error (TS\d+)/gm)].map(([, file, line, code]) => `${file}:${line} ${code}`).sort()
    const compiled = await project('consumer', ['contract', 'types'])
    const read = await Promise.all(compiled.stdout.split('\n').filter(line => line.startsWith('/') && existsSync(line)).map(path => realpath(path)))
    check(revision, `${mode}: TypeScript reads the installed declarations and nothing outside`,
      [read.includes(join(installed, 'dist/index.d.ts')), read.filter(path => !inside(app, path))], [true, []])
    expectOrNote(`${mode}: strict consumer compile`, errors(compiled.stdout), [],
      ['compiles, so the types do not warn about this revision', 'rejected'])
    const misuse = await project('misuse', ['negative'], { noEmit: true })
    const expected = (await Bun.file(join(app, 'src/negative.ts')).text()).split('\n')
      .flatMap((line, i) => line.match(/\/\/ (TS\d+)$/)?.slice(1).map(code => `src/negative.ts:${i + 1} ${code}`) ?? []).sort()
    expectOrNote(`${mode}: the ${expected.length} known misuses`, errors(misuse.stdout), expected, ['exactly these are rejected', 'different errors'])
    if (mode === 'bundler') check(revision, 'the probe page compiles', errors((await project('page', ['page', 'no-op-setters'], { noEmit: true })).stdout), [])
  }

  // Module format.
  const probe = `const at = s => { try { return import.meta.resolve(s) } catch (e) { return e.code } }
    console.log(JSON.stringify([at('three'), at('${manifest.name}'), at('${manifest.name}/dist/index.js')]))`
  check(revision, 'Node.js resolves one entry and no deep path',
    JSON.parse((await must('resolve', [node, '--input-type=module', '-e', probe], app)).stdout),
    [Bun.pathToFileURL(join(app, 'node_modules/three/build/three.module.js')).href,
      Bun.pathToFileURL(join(installed, 'dist/index.js')).href, 'ERR_PACKAGE_PATH_NOT_EXPORTED'])
  const cjs = await run('require', [node, '--input-type=commonjs', '-e', `require('${manifest.name}')`], app)
  check(revision, 'the package is ESM only', [cjs.code, cjs.log.includes('ERR_PACKAGE_PATH_NOT_EXPORTED')], [1, true])

  // What open() does with the archive exactly as packed.
  const runtimes: Record<string, Verdict> = {}, attempts: Attempt[] = []
  const conclude = (runtime: string, attempt: Attempt) => {
    attempts.push(attempt)
    runtimes[runtime] = judge(attempt, required)
    check(revision, `${runtime}: ${inRange ? 'open() works' : 'open() is refused with a typed, actionable error before any request'}`,
      attempt.error && runtimes[runtime] !== 'refused' ? `${runtimes[runtime]}: ${describeFailure(attempt.error)}` : runtimes[runtime],
      inRange ? 'opened' : 'refused')
  }
  for (const [runtime, command] of Object.entries({
    'Node.js': [node, 'nodenext/contract.js'], 'Node.js, bundler output': [node, 'bundler/contract.js'],
    Bun: [process.execPath, 'nodenext/contract.js'],
  })) {
    const { server, log, url } = serve(app)
    const { stdout, log: text } = await run(`r${revision}-open`, [...command, 'attempt', url + vehicle], app)
    await server.stop(true)
    if (!stdout.startsWith('{')) throw new Error(`The consumer printed no result\n${text}`)
    const { opened, managerItems, ...attempt } = JSON.parse(stdout)
    conclude(runtime, { ...attempt, requests: [...log] })
    if (attempt.outcome === 'opened') check(revision, `${runtime}: open() mounts Body and leaves Interior out`, opened, [true, true, true])
    else observe(revision, lane, `${runtime} loading manager`, managerItems ? 'was started before the failure' : 'was never started', managerItems)
  }

  // Members of Three.js that the adapter replaces, calls or reads.
  const inventory = JSON.parse((await must(`r${revision}-internals`, [node, 'nodenext/contract.js', 'internals',
    ...[needs.parser, needs.loader, needs.fileLoader].map(names => names.join(','))], app)).stdout)
  check(revision, 'the stock parser accepts a plugin and calls beforeRoot', [inventory.parsers, inventory.beforeRoot], [1, 1])
  const { parser, loader, fileLoader, decoders } = inventory
  internals[revision] = { parser, loader, fileLoader, decoders }
  const missing = Object.entries(internals[revision]).flatMap(([kind, members]) =>
    Object.entries(members).filter(([, source]) => source === null).map(([name]) => `${kind}.${name}`))
  expectOrNote('Three.js members that the adapter needs', missing, [], ['all present', `missing ${missing.join(', ')}`])

  // The same page drives the stock loader and the untouched package.
  const page = await open(revision, lane, app, 'page.ts')
  try {
    chromiumVersion = page.version
    page.log.length = 0
    const first = await page.call<Mounted>('lazy', vehicle, 'Interior')
    conclude('Chromium', { revision, outcome: first.error ? 'failed' : 'opened', error: first.error, requests: [...page.log] })
    const stock = stocks[revision] = await stockResults(page)
    for (const [name, outcome] of Object.entries(stock.statics))
      check(revision, `stock loader opens ${name}`, outcome.error ? describeFailure(outcome.error) : true)
    for (const { name, clip, source } of clips) {
      const played = stock.clips[name]
      if (played.error) { check(revision, `stock loader plays ${name}`, describeFailure(played.error)); continue }
      const { equal, compared } = compareAnimation(source.expected(clip, played.value), played.value)
      check(revision, `stock loader plays ${name} as the file specifies`, [equal, compared > 0], [true, true])
    }
    observe(revision, 'stock loader', 'two loads at once with Cache.enabled', stock.concurrent.error ? describeFailure(stock.concurrent.error)
      : complete(stock.concurrent.value).join() || 'both receive their image', stock.concurrent)
    raw[`r${revision} stock`] = stock
    if (inRange) raw[`r${revision} untouched`] = await lazyResults(revision, lane, page, stock, (subject, problems) => check(revision, `lazy ${subject}`, brief(problems), brief([])))
  } finally { await page.close() }

  const distinct = [...new Set(Object.values(runtimes))]
  summaries.push({ version, insidePeerRange: inRange, verdict: distinct.length === 1 ? distinct[0] : 'mixed, see runtimes', runtimes, attempts })

  // Throwaway copies without the gate. Whatever they do, this revision stays unsupported.
  if (inRange) continue
  const copy = await consumer(version, 'gate-bypassed'), target = join(copy.installed, 'dist/index.js')
  // A new file instead of an edit in place, because a package manager may hard link installs to its cache.
  await writeFile(target + '.new', bypass.js)
  await rename(target + '.new', target)
  const changed = Object.entries(await digests(copy.installed)).filter(([path, digest]) => packedDigests[path] !== digest).map(([path]) => path)
  check(revision, 'the diagnostic copy differs in one file only', changed, ['dist/index.js'])
  check(revision, 'the diagnostic copy has one Three.js', await threes(copy.app), [`three ${version}`])
  for (const [name, entry] of [['gate bypassed', 'page.ts'], ['gate bypassed, no-op setters added to Three.js', 'altered-page.ts']]) {
    const altered = await open(revision, name, copy.app, entry)
    try {
      raw[`r${revision} ${name}`] = await lazyResults(revision, name, altered, stocks[revision], (subject, problems) =>
        observe(revision, name, subject, problems.length ? `problem: ${problems[0].slice(0, 160)}` : 'no difference from stock found', brief(problems)))
      for (const decoder of withoutDecoder) {
        const outcome = await altered.call('lazy', compressed(decoder), 'Interior', false)
        observe(revision, name, `${decoder} without its decoder`, outcome.error ? describeFailure(outcome.error) : 'opened', outcome.error)
      }
    } finally { await altered.close() }
  }
}

// The package sees r187, but the supplied loader has another Three.js instance.
// Exercise distinct physical installs, including a second copy of the same revision.
const app = join(root, 'r' + revisionOf(reference), 'untouched')
for (const version of versions) {
  const revision = revisionOf(version)
  const other = version === reference ? v2 : join(root, 'r' + revision, 'untouched')
  const loaderUrl = Bun.pathToFileURL(join(other, 'node_modules/three/examples/jsm/loaders/GLTFLoader.js'))
  const script = `
    import { createOpen, SelectionError } from 'lazy-gltf-loader'
    import { GLTFLoader } from ${JSON.stringify(loaderUrl.href)}
    const loader = new GLTFLoader()
    let starts = 0, requests = 0
    loader.manager.onStart = () => { starts++ }
    globalThis.fetch = async () => { requests++; throw Error('Unexpected fetch') }
    const error = await createOpen(loader)('http://127.0.0.1:1/model.gltf', { exclude: [] }).then(() => null, err => err)
    console.log(JSON.stringify([error instanceof SelectionError, error?.code, /shared copy/.test(error?.message), starts, requests]))
  `
  const result = await must('mixed-' + revision, [node, '--input-type=module', '-e', script], app)
  check(revision, 'Node rejects a foreign loader before notifying the manager or fetching',
    JSON.parse(result.stdout), [true, 'UNSUPPORTED', true, 0, 0])
}

// How the stock loaders differ, independent of this package.
const changes: Record<string, object> = {}
for (const version of versions.filter(version => version !== reference)) {
  const revision = revisionOf(version), to = `stock r${revisionOf(reference)} compared with stock r${revision}`
  const [from, against] = [stocks[revision], stocks[revisionOf(reference)]]
  for (const kind of ['statics', 'bare', 'clips'] as const) for (const name of Object.keys(against[kind])) {
    const list = differences(from[kind][name], against[kind][name])
    raw[`${to}: ${kind} ${name}`] = list
    observe(revision, to, `${kind} ${name}`, list.length ? `${list.length} values differ` : 'same', brief(list))
  }
  const here = internals[revision], there = internals[revisionOf(reference)]
  changes[`r${revision} to r${revisionOf(reference)}`] = Object.fromEntries(Object.entries(there).map(([kind, members]) => [kind, {
    absent: Object.keys(members).filter(name => here[kind][name] === null),
    rewritten: Object.keys(members).filter(name => here[kind][name] !== null && here[kind][name] !== members[name]),
    identical: Object.keys(members).filter(name => here[kind][name] === members[name]),
  }]))
}
// Patching the copies must not have reached any other installation.
for (const version of versions) check(revisionOf(version), 'the untouched installation is still untouched',
  await digests(join(root, `r${revisionOf(version)}`, 'untouched/node_modules', manifest.name)), packedDigests)

const failures = checks.filter(({ ok }) => !ok)
const passed = checks.length - failures.length
const report = {
  schema: 1, createdAt: new Date().toISOString(), run: relative(v2, root),
  archive: { path: relative(v2, tar), name: manifest.name, version: manifest.version, sha256: sha256(tarBytes), peer },
  environment: { platform: `${process.platform}-${process.arch}`, bun: Bun.version, node: (await must('node', [node, '--version'], root)).stdout.trim(), chromium: chromiumVersion, launchRetries, typescript },
  criterion: 'Outside the peer range, open() must reject with SelectionError UNSUPPORTED that names the required and the found revision, before any network request.',
  gateBypass: { before: bypass.before, after: bypass.after },
  result: failures.length ? 'failed' : 'passed', checks: { passed, total: checks.length, failures },
  revisions: summaries,
  adapterMembers: { needs, changes },
  notice: 'Observations are exploratory. They do not show that any revision outside the peer range is supported.',
  observations, allChecks: checks,
}
await writeFile(join(root, 'raw.json'), JSON.stringify(raw) + '\n')
for (const file of [join(root, 'report.json'), join(output, 'report.json')]) await writeFile(file, JSON.stringify(report, null, 2) + '\n')

console.log(`\n${manifest.name}@${manifest.version}, peer three ${peer}`)
for (const { version, insidePeerRange, verdict } of summaries)
  console.log(`  three ${version}: ${verdict}${insidePeerRange ? ' (inside the peer range)' : ' (NOT supported)'}`)
console.log(`${passed} of ${checks.length} checks passed, ${observations.length} observations recorded`)
for (const { revision, name } of failures) console.log(`  FAIL  r${revision}  ${name}`)
console.log(`Report: ${join(output, 'report.json')}\nKept for inspection: ${root}`)
if (failures.length) process.exitCode = 1
