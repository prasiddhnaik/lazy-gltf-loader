// Serves the dashboard with the test double in place of the real engine.
import { join } from 'node:path'
import { fakeSample } from './double'
import { modes, type Model } from '../contract'

const root = join(import.meta.dir, '..'), vehicle = join(root, '../../tests/fixtures/vehicle')
async function bundle(entry: string) {
  const build = await Bun.build({ entrypoints: [join(root, entry)], target: 'browser' })
  if (!build.success) throw new AggregateError(build.logs, 'Browser bundle failed')
  return build.outputs[0]
}
const dashboard = await bundle('client.ts'), double = await bundle('tests/double.ts')
const models: Model[] = [
  { id: 'vehicle', label: 'Vehicle (test)', url: '/f/vehicle.gltf', optional: 'Interior', base: '/f/vehicle.glb', detail: '/f/vehicle.glb' },
  { id: 'single', label: 'Single GLB (test)', url: '/f/vehicle.glb', optional: '' },
]
const samples = ['cold', 'warm'].flatMap(cache => models.flatMap(model => modes.flatMap(mode =>
  Array.from({ length: 5 }, (_, turn) => ({ ...fakeSample(model.id, mode, cache === 'warm' ? turn - 8 : turn), cache, rawExtra: turn })))))

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.PORT ?? 0),
  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url)
    const referrer = new URL(request.headers.get('referer') ?? request.url).searchParams
    const on = (flag: string) => referrer.has(flag) || searchParams.has(flag)
    if (pathname === '/ready') return new Response('ready')
    if (pathname === '/') return new Response(Bun.file(join(root, 'index.html')))
    if (pathname === '/style.css') return new Response(Bun.file(join(root, 'style.css')))
    if (pathname === '/dashboard.js') return new Response(dashboard)
    if (pathname === '/engine.js' && !on('no-engine')) return new Response(double)
    if (pathname === '/models.json' && !on('no-models')) return Response.json(models)
    if (pathname === '/samples.json' && !on('no-samples')) return Response.json(on('empty') ? [] : on('dirty') ? [...samples, { mode: 'lazy' }] : samples)
    if (pathname.startsWith('/f/')) return new Response(Bun.file(join(vehicle, pathname.slice(3))))
    return new Response('Not found', { status: 404 })
  },
})
console.log(`Dashboard test server: ${server.url}`)
