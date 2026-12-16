import { extensionFile } from '../../tests/extension-files'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { directory, models } from './models'
import { prepare } from './prepare'

const dashboard = 'benchmarks/dashboard/'
export const samples = 'results/stage-2.5/samples.json.gz'
export async function serve(port = 0, interactive = false, stress = false, extras = new Map<string, Blob>()) {
  const bundles = new Map(extras)
  for (const [path, entry] of [['/engine.js','benchmarks/lab/engine.ts'], ['/dashboard.js', dashboard + 'client.ts'], ['/motion.js', 'benchmarks/motion/client.ts'], ['/stress.js', 'benchmarks/lab/stress.ts']]) {
    if (path === '/stress.js' && !stress) continue
    if ((path === '/dashboard.js' || path === '/motion.js') && !interactive) continue
    const build = await Bun.build({ entrypoints: [entry], target: 'browser', minify: true })
    if (!build.success) throw new AggregateError(build.logs)
    bundles.set(path, build.outputs[0])
  }
  if (interactive && !bundles.has('/compression.js')) {
    const build = await Bun.build({ entrypoints:['benchmarks/compression/client.ts'], target:'browser' })
    if (!build.success) throw new AggregateError(build.logs)
    bundles.set('/compression.js', build.outputs[0])
  }
  if (interactive && !extras.has('/endurance-check.js')) {
    const build = await Bun.build({entrypoints:['benchmarks/hardening/client.ts'],target:'browser',minify:true})
    if (!build.success) throw new AggregateError(build.logs)
    bundles.set('/endurance.js',build.outputs[0])
  }
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self' data: blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'",
  }
  return Bun.serve({
    hostname: '127.0.0.1', port,
    async fetch(req) {
      const { pathname } = new URL(req.url)
      if (pathname === '/favicon.ico') return new Response(null, { status: 204 })
      if (stress && pathname === '/stress') return new Response('<!doctype html><body><script type=module src=/stress.js></script>',
        { headers: { ...headers, 'Content-Type': 'text/html' } })
      if (interactive) {
        const asset = extensionFile(pathname)
        if (asset && await asset.exists()) return new Response(asset, { headers: { 'Cache-Control': 'no-store' } })
        if (/^\/characters\/(?:fox|brainstem)\/[\w-]+\.(?:gltf|bin|ktx2)$/.test(pathname)) {
          const file = Bun.file('output' + pathname)
          if (await file.exists()) return new Response(file, {headers:{'Cache-Control':'no-store'}})
        }
        // The r187 Basis worker generates JS bindings with new Function().
        // Keep this permission confined to the fixed local fixture pages.
        const codecHeaders = { ...headers, 'Content-Security-Policy': headers['Content-Security-Policy'] +
          "; script-src 'self' 'unsafe-eval'; worker-src 'self' blob:", 'Content-Type':'text/html' }
        if (pathname === '/endurance') return new Response(Bun.file('benchmarks/hardening/index.html'), {headers:codecHeaders})
        if (pathname === '/endurance.css') return new Response(Bun.file('benchmarks/hardening/style.css'), {headers})
        if (pathname === '/characters.json') return Response.json(await Bun.file('output/characters/manifest.json').exists(),{headers})
        if (/^\/endurance\/report\/(?:index\.html|checks\.txt|(?:summary|compatibility|manifest|safari|parity)\.json|cycles\.json\.gz)$/.test(pathname)) {
          const report = Bun.file('results/stage-4.5/' + pathname.split('/').pop())
          if (await report.exists()) return new Response(report,{headers})
        }
        if (pathname === '/endurance-check' && extras.has('/endurance-check.js'))
          return new Response('<!doctype html><canvas></canvas><script type=module src=/endurance-check.js></script>',{headers:codecHeaders})
        if (pathname === '/compression')
          return new Response(Bun.file('benchmarks/compression/index.html'), { headers:codecHeaders })
        if (pathname === '/migration') return new Response(Bun.file('migration.html'), { headers })
        if (pathname === '/compression.css') return new Response(Bun.file('benchmarks/compression/style.css'), { headers })
        if (/^\/compression\/report\/(?:index\.html|parity\.json\.gz|checks\.txt|(?:summary|chrome|brave|webkit|software|archive|fixtures|order)\.json)$/.test(pathname)) {
          const file = Bun.file('results/stage-4/' + pathname.split('/').pop())
          if (await file.exists()) return new Response(file, { headers })
        }
      }
      if (pathname === '/validation.json' && interactive)
        return Response.json(await Bun.file('output/validation/manifest.json').exists(), { headers })
      if (/^\/validation\/(?:Fox|BrainStem)\/[\w-]+\.(?:bin|png|gltf)$/.test(pathname)) {
        const file = Bun.file('output' + pathname)
        if (await file.exists()) return new Response(file, {
          headers: { 'Cache-Control': interactive ? 'no-store' : 'public, max-age=3600, immutable' },
        })
      }
      if (pathname === '/motion' && interactive) return new Response(Bun.file('benchmarks/motion/index.html'), { headers })
      if (interactive && /^\/motion\/report\/(?:index\.html|samples\.(?:csv|json\.gz)|(?:validation|before-fix)\.json\.gz|(?:summary|metadata|cycles|retention-before|retention-after)\.json|checks\.txt)$/.test(pathname)) {
        const file = Bun.file('results/stage-3/' + pathname.split('/').pop())
        if (await file.exists()) return new Response(file, { headers })
      }
      if (interactive && /^\/validation\/report\/(?:index\.html|samples\.(?:csv|json\.gz)|(?:summary|crowd|metadata|manifest|retention|regressions)\.json|checks\.txt|controls\.json\.gz|webkit\.json\.gz)$/.test(pathname)) {
        const file = Bun.file('results/stage-3.5/' + pathname.split('/').pop())
        if (await file.exists()) return new Response(file, { headers })
      }
      if (pathname === '/motion.css' && interactive) return new Response(Bun.file('benchmarks/motion/motion.css'), { headers })
      if (pathname === '/baseline' || pathname === '/playback') {
        const script = pathname === '/baseline' ? '/before.js' : '/playback.js'
        if (extras.has(script)) return new Response('<!doctype html><canvas></canvas><script type=module src=' + script + '></script>',
          { headers: { ...headers, 'Content-Type': 'text/html' } })
      }
      const asset = /^\/examples\/banzi2\/[\w.-]+\.(?:bin|jpg|png|gltf)$/.test(pathname) ? '..' :
        /^\/animation\/fixtures\/(?:synthetic|khronos(?:\/Textures)?)\/[\w.-]+\.(?:bin|png|gltf)$/.test(pathname) ? 'tests' :
        /^\/motion\/fixtures\/[\w-]+\.(?:bin|gltf)$/.test(pathname) ? 'benchmarks' : null
      if (asset) return new Response(Bun.file(asset + pathname), {
        headers: { 'Cache-Control': interactive ? 'no-store' : 'public, max-age=3600, immutable' },
      })
      if (pathname === '/trial') return new Response('<!doctype html><canvas></canvas><script type=module src=/engine.js></script>',
        { headers: { ...headers, 'Content-Type': 'text/html' } })
      if (pathname === '/') return new Response(Bun.file(dashboard + 'index.html'), { headers })
      if (pathname === '/style.css') return new Response(Bun.file(dashboard + 'style.css'), { headers })
      if (pathname === '/models.json') return Response.json(models.map(model => ({ ...model, uncached: interactive })), { headers })
      if (pathname === '/samples.json') {
        const combined = []
        for (const path of [samples, 'results/stage-2.5/slow/samples.json.gz']) {
          const file = Bun.file(path)
          if (await file.exists()) combined.push(...JSON.parse(gunzipSync(await file.bytes()).toString()))
        }
        return new Response(JSON.stringify(combined),
          { headers: { ...headers, 'Content-Type': 'application/json' } })
      }
      if (bundles.has(pathname)) return new Response(bundles.get(pathname), { headers: { ...headers, 'Content-Type': 'text/javascript' } })
      const match = /^\/assets\/(\w+)\/([\w-]+\.(?:gltf|glb|bin|png|jpg))$/.exec(pathname)
      if (match && models.some(m => m.id === match[1])) {
        const file = Bun.file(join(directory, match[1], match[2]))
        // Live comparisons must not prime a later method. Only the separate
        // controlled runner uses the paired cold/warm cache policy.
        if (await file.exists()) return new Response(file, {
          headers: { 'Cache-Control': interactive ? 'no-store' : 'public, max-age=3600, immutable' },
        })
      }
      return new Response('Not found', { status: 404 })
    },
  })
}
if (import.meta.main) {
  await prepare()
  const server = await serve(Number(process.env.PORT ?? 4173), true)
  console.log('Loader dashboard at ' + server.url)
}
