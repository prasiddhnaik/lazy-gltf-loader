// Run from v2, after prepare.mjs and bun run package:local: bun benchmarks/characters/check.ts
// Character parity only. No timings are compared here.
import assert from 'node:assert/strict'
import { chromium, webkit, type Page } from '@playwright/test'
import { packedClient } from '../hardening/server'
import { hardware } from '../lab/browser'
import { extensionFile } from '../../tests/extension-files'
import type { Character, CharacterManifest } from './contract'
import type { Pose } from './client'
import { checkSource } from './source'

const manifest: CharacterManifest = await Bun.file('output/characters/manifest.json').json()
const cycles = 3
const { client, sha256 } = await packedClient('benchmarks/characters/client.ts')

/** Every model request that reached the server, in order. */
const log: { path: string; status: number }[] = []
const faults = new Set<string>()
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/') return new Response('<!doctype html><body><script type="module" src="/client.js"></script>', { headers: { 'Content-Type': 'text/html' } })
    if (pathname === '/client.js') return new Response(client)
    if (pathname === '/favicon.ico') return new Response(null, { status: 204 })
    const asset = /^\/(?:characters|validation)\/\w+\/[\w-]+\.(?:gltf|bin|ktx2|png)$/.test(pathname)
    const file = asset ? Bun.file('output' + pathname) : extensionFile(pathname)
    const status = asset && faults.delete(pathname) ? 503 : file && await file.exists() ? 200 : 404
    if (asset || status === 404) log.push({ path: pathname, status })
    return new Response(status === 200 ? file : null, { status, headers: { 'Cache-Control': 'no-store' } })
  },
})
const target = process.argv[2] ?? 'software'
assert(['chrome','brave','software','webkit'].includes(target))
if (target === 'chrome') process.env.LAB_BROWSER = chromium.executablePath()
const {browser, info} = ['chrome','brave'].includes(target) ? await hardware() : {
  browser:target === 'webkit' ? await webkit.launch() :
    await chromium.launch({ args: ['--mute-audio', '--enable-unsafe-swiftshader'] }), info:null,
}

let mark = 0
/** Requests since the last call. Order within a batch is not significant. */
function requests() {
  const batch = log.slice(mark)
  mark = log.length
  return batch.map(({ path, status }) => (status === 200 ? '' : status + ' ') + path).sort()
}

async function check(id: string, model: Character, choice: Character['optional'][number]) {
  const label = id + '/' + choice.name
  const folder = model.url.slice(0, model.url.lastIndexOf('/') + 1)
  const at = (...files: string[]) => files.map(file => folder + file).sort()
  const { nodes, primitives, vertices } = model.counts
  const joints: number[] = (await Bun.file('output' + model.url).json()).skins[0].joints
  const page: Page = await browser.newPage()
  const errors: string[] = [], sent: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('503')) errors.push(m.text()) })
  page.on('request', r => { const path = new URL(r.url()).pathname; if (/^\/(characters|validation)\//.test(path)) sent.push(path) })
  await page.goto(server.url.href)
  await page.waitForFunction(() => 'characters' in window)
  const logStart = log.length
  requests()

  const open = () => page.evaluate(([url, name]) => window.characters.openLazy(url, [name]), [model.url, choice.name])
  const loadNode = () => page.evaluate(name => window.characters.loadNode(name), choice.name)
  const loadClip = (index: number) => page.evaluate(i => window.characters.loadClip(i), index)
  const release = () => page.evaluate(name => window.characters.release(name), choice.name)
  const render = () => page.evaluate(() => window.characters.renderLazy())
  const bindings = () => page.evaluate(([root, joints]) => window.characters.bindings(root, joints), [choice.node, joints] as const)
  const stats = () => page.evaluate(() => window.characters.stats())

  // 1. Startup fetches the document and nothing else, even while rendering.
  await open()
  await page.evaluate(() => window.characters.idle(400))
  assert.deepEqual(requests(), at(id + '.gltf'), 'startup requests')
  assert.deepEqual(await stats(), { clips: 0, pending: 0, buffers: 0, bytes: 0 })
  assert.equal((await bindings()).root, undefined)
  assert.deepEqual(await render(), { geometries: 0, textures: 0 })

  // 2. Motion and mesh are independent downloads.
  if (choice.joints === 'initial') {
    assert.equal(await loadClip(0), '')
    assert.deepEqual(requests(), at(model.clips[0].file), 'a clip must not fetch the mesh')
  } else {
    assert.match(await loadClip(0), /UNRESOLVED_TARGET/)
    assert.deepEqual(requests(), [], 'an unbindable clip must not transfer')
  }
  // 3. The first mesh transfer fails. A retry in the same session recovers.
  faults.add(folder + 'mesh.bin')
  assert.match(await loadNode(), /Failed to load buffer "mesh\.bin"/)
  const failed = requests()
  assert(failed.includes('503 ' + folder + 'mesh.bin'))
  assert.equal((await bindings()).root, undefined)
  assert.equal(await loadNode(), '')
  const recovered = requests()
  assert.deepEqual(recovered.filter(p => p.endsWith('mesh.bin')), at('mesh.bin'), 'a fresh second request')
  // The texture arrived during the failed attempt. Whether it is retained or
  // fetched again, the mount needs each optional file to have arrived once.
  for (const path of at(...choice.files)) assert([...failed, ...recovered].includes(path), path)
  for (const path of [...failed, ...recovered]) assert(at(...choice.files).includes(path.replace('503 ', '')), path)
  // 4. Each remaining clip fetches only its own file. One of them also fails first.
  for (const { index, file } of model.clips.slice(choice.joints === 'initial' ? 1 : 0)) {
    if (index === model.clips.length - 1) {
      faults.add(folder + file)
      assert.match(await loadClip(index), /503/)
      assert.deepEqual(requests(), ['503 ' + folder + file])
    }
    assert.equal(await loadClip(index), '')
    assert.deepEqual(requests(), at(file), 'clip ' + index)
  }
  if (choice.joints === 'initial' && model.clips.length === 1) {
    await page.evaluate(() => { window.characters.stopLazy(); window.characters.releaseClip(0) })
    faults.add(folder + model.clips[0].file)
    assert.match(await loadClip(0), /503/)
    assert.equal(await loadClip(0), '')
    assert.deepEqual(requests(), ['503 ' + folder + model.clips[0].file, ...at(model.clips[0].file)].sort())
  }
  assert.equal((await stats()).clips, model.clips.length)

  // 5. Request control: stock loading the same file fetches everything at once,
  // so the startup assertion above would fail for an eager implementation.
  await page.evaluate(url => window.characters.openStock('stock', url), model.url)
  const eager = requests()
  assert.deepEqual(eager, at(...Object.keys(model.files)), 'stock requests every file')
  assert.throws(() => assert.deepEqual(eager, at(id + '.gltf')))
  await page.evaluate(url => window.characters.openStock('original', url), model.original.url)
  assert.deepEqual(requests(), Object.keys(model.original.files).map(path => '/validation/' + path).sort())

  // 6. Clips and scene definitions, resolved through source node indices.
  const tracks = []
  for (const { index, channels, keyframes, name } of model.clips) {
    const result = await page.evaluate(([i, n]) => window.characters.compareTracks(i, n), [index, nodes])
    assert.deepEqual(result, { channels, keyframes, name })
    tracks.push(result)
  }
  const [lazy, stock, original] = await Promise.all((['lazy', 'stock', 'original'] as const).map(kind =>
    page.evaluate(([k, n]) => window.characters.structure(k, n), [kind, nodes] as const)))
  assert.deepEqual(JSON.parse(lazy), JSON.parse(stock))
  assert.deepEqual(JSON.parse(lazy), JSON.parse(original))

  // 7. Numeric poses: start, between keys, exact end, and a blend where possible.
  const poses: Pose[] = model.clips.flatMap(({ index }) => [0, .137, .29, .5, .731, .94, 1].map((t): Pose => [[index, t, 1]]))
  if (model.clips.length > 1) poses.push([[0, .4, .35], [1, .6, .65]], [[1, .25, .5], [2, .75, .5]])
  const totals = { poses: 0, vertexComparisons: 0, maxNodeDelta: 0, maxVertexDelta: 0, minMovement: Infinity,
    lazyStockPixels: 0, surfacePixels: 0, originalPixels: { different: 0, max: 0, mean: 0 }, minCovered: Infinity }
  async function comparePoses(list: Pose[]) {
    for (const pose of list) {
      const result = await page.evaluate(([p, n]) => window.characters.compare(p, n), [pose, nodes] as const)
      for (const d of [result.stock, result.original]) {
        assert.equal(d.count, vertices, 'every vertex is compared')
        totals.maxNodeDelta = Math.max(totals.maxNodeDelta, d.nodes)
        totals.maxVertexDelta = Math.max(totals.maxVertexDelta, d.vertices)
        totals.vertexComparisons += d.count
      }
      totals.poses++
      totals.minMovement = Math.min(totals.minMovement, result.movement)
      const { pixels } = result
      totals.minCovered = Math.min(totals.minCovered, pixels.stock.covered)
      totals.lazyStockPixels += pixels.stock.different + pixels.stockSurface.different
      totals.surfacePixels += pixels.originalSurface.different
      const o = totals.originalPixels
      o.different = Math.max(o.different, pixels.original.different)
      o.max = Math.max(o.max, pixels.original.max)
      o.mean = Math.max(o.mean, pixels.original.mean)
    }
  }
  await comparePoses(poses)
  const control = await page.evaluate(([p, n, j]) => window.characters.perturb(p, n, j), [poses[2], nodes, joints[4]] as const)
  assert(control.nodes > 0 && control.vertices > 0, 'The comparison must notice a 0.0001 radian joint change')

  // 8. Detach keeps everything. Release forgets it. A reload binds new objects.
  const loaded = await render(), first = await bindings()
  assert.equal(first.geometries.length, primitives)
  assert.equal(first.skeletons, 1)
  assert(first.live && first.copies === 1)
  await page.evaluate(name => window.characters.detach(name), choice.name)
  assert.equal((await bindings()).root, undefined)
  assert.equal(await loadNode(), '')
  assert.equal((await bindings()).root, first.root)
  assert.deepEqual(requests(), [], 'remount must not transfer')

  const roots = new Set([first.root]), geometries = new Set(first.geometries), skeletons = new Set([first.skeleton])
  let released: Awaited<ReturnType<typeof render>> | undefined
  for (let cycle = 1; cycle <= cycles; cycle++) {
    // Detaching or releasing self-contained joints retires the clips. Only
    // then must they load again before the old set can be compared.
    if (choice.joints === 'subtree' && !(await stats()).clips)
      for (const { index } of model.clips) assert.equal(await loadClip(index), '')
    requests()
    await page.evaluate(() => { window.characters.saveClips(); window.characters.stopLazy() })
    await release()
    assert.equal((await bindings()).root, undefined)
    assert.equal((await stats()).clips, choice.joints === 'initial' ? model.clips.length : 0)
    released ??= await render()
    assert.deepEqual(await render(), released, 'release returns to the same counts')
    assert.deepEqual(requests(), [])
    assert.equal(await loadNode(), '')
    assert.deepEqual(requests(), at(...choice.files), 'reload fetches each optional file once')
    const now = await bindings()
    assert(now.root && !roots.has(now.root) && !skeletons.has(now.skeleton))
    assert(now.geometries.every(uuid => !geometries.has(uuid)) && now.geometries.length === primitives)
    assert(now.live && now.copies === 1)
    if (choice.joints === 'initial') {
      // Same bones, new mesh. Give the clips a fresh identity as well.
      assert.deepEqual(now.bones, first.bones)
      for (const { index, file } of model.clips) {
        await page.evaluate(i => window.characters.releaseClip(i), index)
        assert.equal(await loadClip(index), '')
        assert.deepEqual(requests(), at(file))
      }
    } else {
      assert(now.bones.every(uuid => uuid && !first.bones.includes(uuid)))
      for (const { index, file } of model.clips) {
        assert.equal(await loadClip(index), '')
        assert.deepEqual(requests(), at(file))
      }
      const tracks = await page.evaluate(() => window.characters.boundTracks())
      assert.deepEqual(tracks, { saved: model.clips.map(() => 0), current: model.clips.map(c => c.channels), reused: 0 })
    }
    roots.add(now.root)
    skeletons.add(now.skeleton)
    now.geometries.forEach(uuid => geometries.add(uuid))
    for (const { index } of model.clips) await page.evaluate(([i, n]) => window.characters.compareTracks(i, n), [index, nodes])
    await comparePoses(poses.filter((_, i) => i % 3 === cycle % 3))
    assert.deepEqual(await render(), loaded, 'reload returns to the same counts')
  }
  assert.deepEqual([loaded.geometries - released!.geometries, loaded.textures - released!.textures],
    [primitives, 1 + (model.decoders.includes('ktx2') ? 1 : 0)], 'release frees the geometry, skeleton texture and map')

  // Lossless storage, so nothing may differ. Only the Fox texture is lossy.
  assert.deepEqual([totals.maxNodeDelta, totals.maxVertexDelta], [0, 0])
  assert.equal(totals.lazyStockPixels, 0, 'lazy and stock compressed pixels')
  assert.equal(totals.surfacePixels, 0, 'lazy and original shape pixels')
  assert(totals.minMovement > .01 && totals.minCovered > 2000, JSON.stringify(totals))
  if (first.texture) {
    assert(first.texture.compressed && first.texture.width === 1024 && first.texture.mipmaps === 11, JSON.stringify(first.texture))
    assert(totals.originalPixels.mean < 1, 'lossy texture: mean channel error below 1/255')
  } else assert.equal(totals.originalPixels.different, 0)

  const disposed = await page.evaluate(() => window.characters.dispose())
  assert.deepEqual(disposed, released, 'dispose frees the branch')
  assert.deepEqual(requests(), [])
  // The browser and the server agree on every physical request.
  assert.deepEqual([...sent].sort(), log.slice(logStart).map(({ path }) => path).sort())
  assert(log.every(({ status }) => status === 200 || status === 503))
  assert.deepEqual(errors, [])
  const gpu = await page.evaluate(() => window.characters.gpu())
  if (info) assert(/Apple M3/.test(gpu) && /Metal/.test(gpu),gpu)
  await page.close()
  console.log(label, totals.poses, 'poses,', totals.vertexComparisons, 'vertex comparisons, max delta', totals.maxVertexDelta,
    '·', cycles, 'reloads ·', sent.length, 'requests · texture error', totals.originalPixels)
  return { label, gpu, requests: sent.length, startup: at(id + '.gltf'), eager, tracks, totals, control, memory: { loaded, released }, texture: first.texture, cycles }
}

try {
  const source: Record<string, Awaited<ReturnType<typeof checkSource>>> = {}, parity = []
  for (const [id, model] of Object.entries(manifest.models)) {
    source[id] = await checkSource(model)
    console.log(id, 'source', source[id])
    for (const choice of model.optional) parity.push(await check(id, model, choice))
  }
  assert.equal(parity.length, 3)
  const page = await browser.newPage()
  await page.goto(server.url.href)
  const shared = await page.evaluate(()=>window.characters.sharedRig())
  assert.deepEqual(shared.bodies,[30,29])
  assert.equal(shared.joints,18)
  assert.equal(shared.disposals,1)
  assert.equal(shared.swaps,10)
  assert(shared.survivingVertices>0 && shared.movedCoordinates>0)
  await page.close()
  console.log('Shared skeleton',shared)
  const dest = target === 'software' ? 'output/characters/parity.json' : 'output/characters/parity-'+target+'.json'
  await Bun.write(dest, JSON.stringify({ sha256, target, browser: browser.version(), info, source, parity, shared, requests:log }, null, 2) + '\n')
  console.log(dest)
} finally {
  await browser.close()
  server.stop(true)
}
