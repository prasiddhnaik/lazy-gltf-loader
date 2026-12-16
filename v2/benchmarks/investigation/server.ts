// The Stage 2 server runs unmodified. This adds one page whose bundle installs
// observers before the same viewer, so `/` stays the original benchmark page.
const build = await Bun.build({ entrypoints: ['benchmarks/investigation/diagnostic.ts'], target: 'browser' })
if (!build.success) throw new AggregateError(build.logs, 'Diagnostic bundle failed')
const extra = new Map([
  ['/diagnostic', () => new Response('<!doctype html><body><script type="module" src="/diagnostic.js"></script>', {
    headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' },
  })],
  ['/diagnostic.js', () => new Response(build.outputs[0])],
])

const serve = Bun.serve
Bun.serve = ((options: { fetch(request: Request): Promise<Response> }) => serve({
  ...options,
  fetch: request => extra.get(new URL(request.url).pathname)?.() ?? options.fetch(request),
})) as typeof Bun.serve
await import('../../tests/server')
export {}
