import { join } from 'node:path'

export function exampleFile(path: string) {
  if (
    !/^\/examples\/(?:index\.html|texture-test\.html|style\.css|main\.min\.js|(?:gltf-tc\/banzi2|banzi2|banzi\+bag)\/[\w+.-]+\.(?:gltf|bin|jpg|png))$/.test(
      path,
    )
  )
    return
  return Bun.file(join(import.meta.dir, path.slice('/examples/'.length)))
}

if (import.meta.main) {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: Number(process.env.PORT || 8080),
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (['/', '/examples', '/examples/'].includes(path))
        return Response.redirect(new URL('/examples/index.html', request.url))
      const file = exampleFile(path)
      if (file && (await file.exists())) return new Response(file)
      return new Response('Not found', { status: 404 })
    },
  })
  console.log('Legacy loader demo at ' + server.url + 'examples/index.html')
}
