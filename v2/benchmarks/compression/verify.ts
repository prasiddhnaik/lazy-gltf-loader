// Serial hardware and WebKit checks after the root test has built the package.
// Use a distinct folder for each run, so a failed retest cannot inherit evidence.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { gzipSync } from 'node:zlib'
import manifest from '../../package.json'

const target = process.argv[2]
assert(['chrome','brave','webkit'].includes(target), 'Choose chrome, brave or webkit')
const dir = 'output/stage4/' + target + '-' + Date.now()
await mkdir(dir, {recursive:true})
const env = {...process.env}
if (target === 'chrome') env.LAB_BROWSER = chromium.executablePath()
else delete env.LAB_BROWSER
const archive = await Bun.file('output/stage4/archive.json').json()
const bytes = await Bun.file('output/lazy-gltf-loader-' + manifest.version + '.tgz').bytes()
assert.equal(archive.sha256, Bun.SHA256.hash(bytes,'hex'), 'Run bun run package:check first')

async function check(name: string, ...args:string[]) {
  const out = Bun.file(dir + '/' + name + '.log')
  const proc = Bun.spawn([process.execPath,...args], {env,stdout:'pipe',stderr:'pipe'})
  const [exit,stdout,stderr] = await Promise.all([proc.exited,new Response(proc.stdout).text(),new Response(proc.stderr).text()])
  await out.write(stdout + stderr)
  console.log(dir, name, exit, stdout.trim().split('\n').at(-1))
  return exit
}

const records = () => [...new Bun.Glob('extensions-*.json').scanSync('output')]
const existing = new Set(records())
const suite = await check('suite','run',target === 'webkit' ? 'extensions:webkit' : 'extensions:hardware')
const data: Record<string,unknown> = {}
for (const file of records().sort()) {
  if (!existing.has(file)) data[file] = await Bun.file('output/' + file).json()
}
await Bun.write(dir + '/records.json.gz',gzipSync(JSON.stringify(data)))
const demo = await check('packed','benchmarks/compression/check.ts',target)
if (!demo) {
  const result = await Bun.file('output/stage4/' + target + '.json').json()
  assert.equal(result.sha256,archive.sha256)
  await Bun.write(dir + '/cycles.json',JSON.stringify(result))
}
if (suite || demo) process.exitCode = 1
