import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Loader, LoadingManager, Texture, type Object3D } from 'three'
import { GLTFLoader, type GLTF, type GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import { createClips } from '../../../src/experimental/animation'
import type { ClipContext, ClipTiming } from '../../../src/experimental/clip-api'

globalThis.ProgressEvent ??= Event as unknown as typeof ProgressEvent
const root = join(import.meta.dir, '../../../..')
const fixtures = 'v2/tests/animation/fixtures'
export const files = {
  names: `${fixtures}/synthetic/names.gltf`,
  separate: `${fixtures}/synthetic/rig-separate.gltf`,
  shared: `${fixtures}/synthetic/rig-shared.gltf`,
  banzi: 'examples/banzi2/banzi2.gltf',
  khronos: [0, 1, 2, 3, 4, 5].map(i => `${fixtures}/khronos/Animation_Node_0${i}.gltf`),
}

/** One request that reached the server. Held requests wait for send. */
export interface Hit { name: string; headers: Headers; aborted: Promise<void>; send(status?: number): void }

/** Serves the repository's own files and records every request. */
export function serve() {
  const hits: Hit[] = []
  const waiting: (() => void)[] = []
  const state = { hold: false }
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname)
      const answer = Promise.withResolvers<number>()
      const aborted = Promise.withResolvers<void>()
      request.signal.addEventListener('abort', () => { aborted.resolve(); answer.resolve(499) })
      hits.push({
        name: path.split('/').pop()!, headers: new Headers(request.headers), aborted: aborted.promise,
        send: (status = 200) => answer.resolve(status),
      })
      waiting.splice(0).forEach(check => check())
      const status = state.hold ? await answer.promise : 200
      return new Response(status === 200 ? Bun.file(join(root, path)) : null, { status })
    },
  })
  return {
    hits, state, url: server.url.href, stop: () => server.stop(true),
    async hit(index: number) {
      while (hits.length <= index) await new Promise<void>(resolve => waiting.push(resolve))
      // Let Bun finish dispatching the request. It loses an abort that arrives inside its handler.
      await Bun.sleep(1)
      return hits[index]
    },
  }
}

class NoImages extends Loader<Texture> {
  override load(_url: string, done: (texture: Texture) => void) { done(new Texture()) }
}

/** A real r187 scene plus a clip store whose live map the test controls. */
export async function setup(base: string, file: string, {
  edit = () => {}, ...overrides
}: Partial<ClipContext> & { edit?: (json: GLTFParser['json']) => void } = {}) {
  const manager = new LoadingManager().addHandler(/\.(png|jpe?g)$/, new NoImages())
  const loader = new GLTFLoader(manager)
  const path = base + file.slice(0, file.lastIndexOf('/') + 1)
  const json = JSON.parse(await readFile(join(root, file), 'utf8'))
  const stock: GLTF = await new GLTFLoader(manager).parseAsync(JSON.stringify(json), path)
  edit(json)
  const live = new Map<number, Object3D>()
  stock.scene.traverse(object => {
    const id = stock.parser.associations.get(object)?.nodes
    if (id !== undefined) live.set(id, object)
  })
  const timings: ClipTiming[] = []
  const runs: string[] = []
  const context: ClipContext = {
    json, loader, path,
    parserPrototype: Object.getPrototypeOf(stock.parser) as GLTFParser,
    getNodeById: id => live.get(id),
    sharedBuffer: () => undefined,
    async run(work) {
      runs.push('start')
      try {
        const result = await work()
        runs.push('end')
        return result
      } catch (error) {
        runs.push(error instanceof DOMException ? error.name : String((error as { code?: string }).code))
        throw error
      }
    },
    onClipBuilt: timing => { timings.push(timing) },
    ...overrides,
  }
  return { clips: createClips(context), context, json, live, loader, manager, runs, stock, timings }
}
