import { exampleFile } from '../../examples/server'
import { extensionFile } from './extension-files'
import { join } from 'node:path'

// One browser bundle uses one copy of Three. The original UMD runs alone.
async function bundle(entry: string) {
  const build = await Bun.build({ entrypoints: [entry], target: 'browser' })
  if (!build.success) throw new AggregateError(build.logs, 'Browser bundle failed')
  return build.outputs[0]
}
const viewer = await bundle('tests/browser/client.ts')
const overlap = await bundle('tests/browser/overlap-client.ts')
const reference = 'tests/animation/client.ts'
const animation = await Bun.file(reference).exists() ? await bundle(reference) : undefined

const candidatePath = 'tests/clips/client.ts'
const candidate = await Bun.file(candidatePath).exists() ? await bundle(candidatePath) : undefined
const extensionPath = 'tests/extensions/client.ts'
const extensions = await Bun.file(extensionPath).exists() ? await bundle(extensionPath) : undefined
const pages = new Map([
  ['/extensions', '<script type="module" src="/extensions.js"></script>'],
  ['/', '<script type="module" src="/client.js"></script>'],
  ['/overlap', '<script type="module" src="/overlap.js"></script>'],
  ['/clips', '<script type="module" src="/clips.js"></script>'],
  ['/animation', '<script type="module" src="/animation.js"></script>'],
  ['/legacy', '<script src="/r129.js"></script><script src="/v1.js"></script>'],
])
const scripts = new Map([
  ['/r129.js', 'node_modules/three-legacy/build/three.min.js'],
  ['/v1.js', '../dist/lazy-gltf-loader.umd.js'],
])
const assets = { 'Cache-Control': 'public, max-age=3600, immutable' }
export const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.PORT),
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === '/ready') return new Response('ready')
    const page = pages.get(path)
    if (page) return new Response('<!doctype html><body>' + page, {
      headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' },
    })
    if (path === '/overlap.js') return new Response(overlap)
    if (path === '/extensions.js' && extensions) return new Response(extensions)
    const extension = extensionFile(path)
    if (extension && await extension.exists()) return new Response(extension, { headers: assets })
    if (path === '/client.js') return new Response(viewer)
    if (path === '/clips.js' && candidate) return new Response(candidate)
    if (path === '/animation.js' && animation) return new Response(animation)
    if (/^\/(?:animation|clips)\/fixtures\/(?:[\w-]+\/)*[\w.-]+\.(?:gltf|glb|bin|jpg|png)$/.test(path)) {
      const file = Bun.file('tests' + path)
      if (await file.exists()) return new Response(file, { headers: assets })
    }
    const script = scripts.get(path)
    if (script) return new Response(Bun.file(script))
    const demo = exampleFile(path)
    if (demo && await demo.exists()) return new Response(demo, { headers: assets })
    const match = /^\/fixtures\/vehicle\/[\w.-]+\.(?:gltf|glb|bin|jpg|png)$/.test(path)
    if (match) {
      const file = Bun.file(join('tests', path))
      if (await file.exists()) return new Response(file, { headers: assets })
    }
    return new Response('Not found', { status: 404 })
  },
})
