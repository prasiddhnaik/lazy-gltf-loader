// Installs the packed tar into a new application outside the repository and uses it from there.
// From v2: bun tests/consumer/check.ts output/prasiddhnaik-lazy-gltf-loader-2.0.0-experimental.2.tgz
// The application and its logs stay on disk. The last line says where.
import { archivePath } from '../../scripts/archive'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const tarArgument = process.argv[2] ?? archivePath
const tar = await realpath(resolve(tarArgument))
const repository = await realpath(join(import.meta.dir, '../../..'))
const fixtures = join(repository, 'v2/tests')
const root = await realpath(await mkdtemp(join(tmpdir(), 'lazy-gltf-consumer-')))
const app = join(root, 'app'), packed = join(root, 'packed'), logs = join(root, 'logs')
const installed = join(app, 'node_modules/@prasiddhnaik/lazy-gltf-loader')
const inside = (parent: string, path: string) => path === parent || path.startsWith(parent + sep)

let passed = 0
const failures: string[] = []
/** Compares by value and keeps going, so one run shows every failure. */
function check(name: string, actual: unknown, expected: unknown = true) {
  const ok = Bun.deepEquals(actual, expected)
  if (ok) passed++
  else failures.push(name)
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}`)
  if (!ok) console.log(`      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`)
}

// Package scripts put the repository's own tools first on PATH, so every tool below is named by its full path.
const env = { ...process.env }
for (const name of ['NODE_PATH', 'NODE_OPTIONS', 'BUN_OPTIONS']) delete env[name]
let commands = 0
async function run(name: string, command: string[], cwd = app) {
  const child = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all(
    [new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  const log = `$ ${command.join(' ')}\n${stdout}${stderr}\nexit ${code}\n`
  await writeFile(join(logs, `${String(++commands).padStart(2, '0')}-${name}.txt`), log)
  return { stdout, code, log }
}
/** Nothing after a failed required step would mean anything. */
async function must(name: string, command: string[], cwd?: string) {
  const result = await run(name, command, cwd)
  if (result.code) {
    console.error(result.log)
    throw new Error(`${name} failed. Logs: ${logs}`)
  }
  return result.stdout
}

async function files(folder: string) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  return entries.filter(entry => entry.isFile()).map(entry => relative(folder, join(entry.parentPath, entry.name))).sort()
}
const digests = async (folder: string) => Object.fromEntries(await Promise.all((await files(folder)).map(async path =>
  [path, Bun.SHA256.hash(await Bun.file(join(folder, path)).bytes(), 'hex')])))

for (const folder of [app, packed, logs]) await mkdir(folder)
console.log(`Consumer: ${app}`)
check('the consumer is outside the repository', inside(repository, root), false)
// Module lookup climbs the tree, so a parent must not offer modules or settings either.
const strays: string[] = []
for (let parent = root; ; parent = dirname(parent)) {
  strays.push(...['node_modules', 'package.json', 'tsconfig.json', 'bunfig.toml'].map(name => join(parent, name)).filter(existsSync))
  if (parent === dirname(parent)) break
}
check('no parent folder offers modules or settings', strays, [])

// Follow the install commands of the guide that ships in the tar.
await must('unpack', ['tar', '-xzf', tar, '-C', packed], root)
const guide = await readFile(join(packed, 'package/migration.html'), 'utf8')
const blocks = (attribute: string) => [...guide.matchAll(new RegExp(`<pre ${attribute}[^>]*>([^]*?)</pre>`, 'g'))]
  .map(([, text]) => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&'))
const installs = blocks('data-install').join('\n').split('\n').map(line => line.split(' '))
check('the guide installs with Bun only', installs.length > 0 && installs.every(([tool, verb]) => tool === 'bun' && verb === 'add'))
if (!Bun.deepEquals(installs, [
  ['bun','add','./' + basename(tar),'three@0.187.0'],
  ['bun','add','--dev','@types/three@0.187.0','typescript@6.0.3'],
])) throw Error('Unexpected installation command in the migration guide')
await Bun.write(join(app, basename(tar)), Bun.file(tar))
await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'clean-consumer', private: true, type: 'module' }))
for (const [, ...rest] of installs) await must('install', [process.execPath, ...rest])
await must('reinstall', [process.execPath, 'install', '--frozen-lockfile'])

const { name, version, peerDependencies, dependencies } = await Bun.file(join(installed, 'package.json')).json()
check('the package is the expected build', { name, version, peerDependencies, dependencies },
  { name: '@prasiddhnaik/lazy-gltf-loader', version: '2.0.0-experimental.2', peerDependencies: { three: '>=0.187.0' }, dependencies: undefined })
// Bun can reuse an older copy of a tar with the same path.
check('installed files equal the tar', await digests(installed), await digests(join(packed, 'package')))
const threes: string[] = []
for (const path of await files(join(app, 'node_modules'))) {
  if (basename(path) !== 'package.json') continue
  const folder = await realpath(dirname(join(app, 'node_modules', path)))
  const manifest = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'))
  if (manifest.name === 'three') threes.push(`${relative(app, folder)} ${manifest.version}`)
}
check('one Three.js is installed', threes, ['node_modules/three 0.187.0'])

// TypeScript, in both module modes, with declarations checked and no ambient types.
const source = join(app, 'src')
for (const file of ['main', 'app', 'types', 'negative'])
  await Bun.write(join(source, `${file}.ts`), Bun.file(join(import.meta.dir, `${file}.ts.txt`)))
const examples = blocks('data-example')
check('the guide has v2 examples', examples.length > 0)
await writeFile(join(source, 'examples.ts'), examples.join('\n\n') + '\n')
const node = Bun.which('node')
if (!node) throw new Error('Node.js is required, as for the other v2 tests')
const tsc = join(app, 'node_modules/typescript/bin/tsc')
const modes = { nodenext: { module: 'NodeNext' }, bundler: { module: 'ESNext', moduleResolution: 'bundler' } }
for (const [mode, options] of Object.entries(modes)) {
  const compilerOptions = {
    target: 'ES2022', lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: [], strict: true, rootDir: 'src', outDir: mode, ...options,
  }
  const project = async (suffix: string, entry: object) => {
    await writeFile(join(app, `tsconfig.${mode}${suffix}.json`), JSON.stringify({ compilerOptions, ...entry }, null, 2))
    return `tsconfig.${mode}${suffix}.json`
  }
  const config = await project('', { include: ['src'], exclude: ['src/negative.ts'] })
  const compiled = await run(`${mode}-types`, [node, tsc, '-p', config, '--listFiles', '--pretty', 'false'])
  check(`${mode}: the consumer and the guide compile`, compiled.code, 0)
  if (compiled.code) console.log(compiled.log.split('\n').filter(line => line.includes('error TS')).join('\n'))
  const read = await Promise.all(compiled.stdout.split('\n').filter(line => line.startsWith('/') && existsSync(line)).map(path => realpath(path)))
  check(`${mode}: types come from the installed declarations`, read.includes(join(installed, 'dist/index.d.ts')))
  check(`${mode}: TypeScript reads no file outside the consumer`, read.filter(path => !inside(app, path)), [])

  const invalid = await run(`${mode}-negative`,
    [node, tsc, '-p', await project('.negative', { files: ['src/negative.ts'] }), '--noEmit', '--pretty', 'false'])
  const reported = [...invalid.stdout.matchAll(/^(.+?)\((\d+),\d+\): error (TS\d+)/gm)].map(([, file, line, code]) => `${file}:${line} ${code}`)
  const expected = (await readFile(join(source, 'negative.ts'), 'utf8')).split('\n')
    .flatMap((line, i) => line.match(/\/\/ (TS\d+)$/)?.slice(1).map(code => `src/negative.ts:${i + 1} ${code}`) ?? [])
  check(`${mode}: exactly the ${expected.length} misuses are rejected`, reported.sort(), expected.sort())
}

// A bundle of the application, with the list of every module it used.
await must('bundle', [process.execPath, 'build', 'src/main.ts', '--target=browser', '--format=esm',
  '--outfile=bundle/main.js', '--metafile=bundle/meta.json'])
const { inputs } = await Bun.file(join(app, 'bundle/meta.json')).json() as { inputs: Record<string, unknown> }
const modules = await Promise.all(Object.keys(inputs).map(path => realpath(resolve(app, path))))
check('the bundle uses the installed package', modules.filter(path => inside(installed, path)), [join(installed, 'dist/index.js')])
check('the bundle uses no file outside the consumer', modules.filter(path => !inside(app, path)), [])

// Serve local fixtures and let each runtime drive the package.
const folders: Record<string, string> = {
  rig: 'animation/fixtures/synthetic', stock: 'animation/fixtures/synthetic', names: 'animation/fixtures/synthetic',
  models: 'animation/fixtures/synthetic', vehicle: 'fixtures/vehicle',
}
function serve() {
  const seen: Record<string, string[]> = {}
  return Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request) {
      const [folder, file] = new URL(request.url).pathname.slice(1).split('/')
      if (folder === 'log') return Response.json(seen[file] ?? [])
      const log = seen[folder] ??= []
      log.push(file)
      const optional = ['interior.bin', 'rig-motion.bin'].includes(file)
      if (folder === 'flaky' && optional && log.filter(item => item === file).length === 1) return new Response(null, { status: 503 })
      // The guide opens robot.gltf. The flaky and GLB cases need files from the other fixture folder.
      const source = file === 'robot.gltf' ? 'rig-separate.gltf' : file
      const vehicle = /^(vehicle|body|interior)\./.test(file)
      const path = join(fixtures, vehicle ? folders.vehicle : folders.rig, source)
      return existsSync(path) ? new Response(Bun.file(path)) : new Response(null, { status: 404 })
    },
  })
}
const probe = `const at = s => { try { return import.meta.resolve(s) } catch (e) { return e.code } }
console.log(JSON.stringify({ bun: !!process.versions.bun, deep: at('@prasiddhnaik/lazy-gltf-loader/dist/index.js'),
  three: at('three'), package: at('@prasiddhnaik/lazy-gltf-loader') }))`
const resolved = JSON.parse(await must('node-resolve', [node, '--input-type=module', '-e', probe]))
check('Node.js resolves one entry and no deep path', resolved, {
  bun: false, deep: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  three: Bun.pathToFileURL(join(app, 'node_modules/three/build/three.module.js')).href,
  package: Bun.pathToFileURL(join(installed, 'dist/index.js')).href,
})
const required = await run('node-require', [node, '--input-type=commonjs', '-e', `require('@prasiddhnaik/lazy-gltf-loader')`])
check('the package is ESM only', [required.code, required.log.includes('ERR_PACKAGE_PATH_NOT_EXPORTED')], [1, true])

const runtimes = {
  'Bun, NodeNext output': [process.execPath, 'nodenext/main.js'],
  'Bun, bundler output': [process.execPath, 'bundler/main.js'],
  'Node.js, native ESM': [node, 'nodenext/main.js'],
  'Node.js, Bun bundle': [node, 'bundle/main.js'],
}
for (const [runtime, command] of Object.entries(runtimes)) {
  const server = serve()
  const { stdout, code, log } = await run('lifecycle', [...command, server.url.href])
  await server.stop(true)
  const line = stdout.trim().split('\n').at(-1) ?? ''
  if (!line.startsWith('{')) {
    check(`${runtime}: the lifecycle reports a result`, log)
    continue
  }
  const result: { passed: string[]; failed: string[] } = JSON.parse(line)
  for (const name of result.passed) check(`${runtime}: ${name}`, true)
  for (const name of result.failed) check(`${runtime}: ${name}`, false)
  check(`${runtime}: exits cleanly`, code, 0)
}

const total = passed + failures.length
await writeFile(join(root, 'report.json'), JSON.stringify({
  tar: basename(tar), sha256: Bun.SHA256.hash(await Bun.file(tar).bytes(), 'hex'), passed, total, failures,
}, null, 2) + '\n')
console.log(`\n${passed} of ${total} checks passed\nKept for inspection: ${root}`)
if (failures.length) process.exitCode = 1
