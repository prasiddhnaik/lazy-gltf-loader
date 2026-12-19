import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createReadStream, statSync } from 'node:fs'
import { createServer } from 'node:http'

const root = fileURLToPath(new URL('../../output/site/', import.meta.url))
const prefix = '/lazy-gltf-loader/'
const types: Record<string, string> = { html: 'text/html', css: 'text/css', js: 'text/javascript', wasm: 'application/wasm', png: 'image/png' }
createServer((req, res) => {
  const url = new URL(req.url!, 'http://localhost')
  const path = resolve(root, url.pathname.slice(prefix.length) || 'index.html')
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!url.pathname.startsWith(prefix) || !path.startsWith(resolve(root) + sep) || !stat?.isFile()) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, { 'Content-Type': types[path.split('.').pop()!] ?? 'application/octet-stream', 'Content-Length': stat.size })
  createReadStream(path).pipe(res)
}).listen(Number(process.env.SITE_PORT), '127.0.0.1')
