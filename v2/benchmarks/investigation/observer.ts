import { Group, Scene, type Object3D } from 'three'
import { GLTFLoader, type GLTFParser } from 'three/addons/loaders/GLTFLoader.js'

/** `sync` spans occupy the main thread. `async` spans only bound a wait and overlap freely. */
export interface Span { name: string; kind: 'sync' | 'async'; start: number; end: number; detail?: string }
/** Totals for one WebGL function inside the frame that first drew the model. */
export interface Call { name: string; count: number; ms: number; maxMs: number; bytes: number }
interface Frame { start: number; renderStart: number; renderEnd: number; end: number; calls: Call[]; sequence: string[] }

const spans: Span[] = []
let attached = 0
let frame: Frame | undefined, drawn: Frame | undefined
const now = () => performance.now()

type Method = (this: unknown, ...args: never[]) => unknown
function wrap(owner: object, key: string, around: (call: () => unknown, args: unknown[]) => unknown) {
  const target = owner as Record<string, Method>, original = target[key]
  target[key] = function (...args) { return around(() => original.apply(this, args), args) }
}

function sync(owner: object, key: string, name: string, detail?: (args: unknown[]) => string) {
  wrap(owner, key, (call, args) => {
    const start = now()
    try { return call() } finally { spans.push({ name, kind: 'sync', start, end: now(), detail: detail?.(args) }) }
  })
}

function async(owner: object, key: string, name: string, detail?: (args: unknown[]) => string) {
  wrap(owner, key, (call, args) => {
    const span: Span = { name, kind: 'async', start: now(), end: Infinity, detail: detail?.(args) }
    spans.push(span)
    const done = () => { span.end = now() }
    const result = call() as Promise<unknown>
    result.then(done, done)
    return result
  })
}

const size = ([value]: unknown[]) => typeof value === 'string' ? `${value.length} chars` : 'object'
sync(JSON, 'parse', 'JSON.parse', size)
sync(JSON, 'stringify', 'JSON.stringify', size)
sync(TextDecoder.prototype, 'decode', 'TextDecoder.decode')
async(globalThis, 'createImageBitmap', 'createImageBitmap')
async(globalThis, 'fetch', 'fetch', ([request]) => String((request as Request).url ?? request).split('/').pop()!)
sync(GLTFLoader.prototype, 'parse', 'GLTFLoader.parse (synchronous part)')

// The stock loader registers its own extensions first. Wrapping that callback
// reaches each parser without adding a plugin to the list under test.
const methods = ['loadBuffer', 'loadBufferView', 'loadAccessor', 'loadGeometries', 'loadMaterial', 'loadTexture',
  'loadMesh', 'loadNode', 'loadScene']
const { register } = GLTFLoader.prototype
GLTFLoader.prototype.register = function (callback) {
  if ((this as unknown as { pluginCallbacks: unknown[] }).pluginCallbacks.length) return register.call(this, callback)
  return register.call(this, (parser: GLTFParser) => {
    for (const key of methods) async(parser, key, `GLTFParser.${key}`, ([id]) => typeof id === 'number' ? String(id) : '')
    sync(parser, 'parse', 'GLTFParser.parse (synchronous part)')
    return callback(parser)
  })
}

// The viewer adds one glTF root to its Scene. Its render loop runs before that.
const { add } = Scene.prototype
Scene.prototype.add = function (...objects: Object3D[]) {
  if (objects.some(o => o instanceof Group)) attached = now()
  return add.apply(this, objects) as typeof this
}
Scene.prototype.onBeforeRender = () => { if (frame) frame.renderStart = now() }
Scene.prototype.onAfterRender = () => { if (frame) frame.renderEnd = now() }

// Frame boundaries. Only frames after attachment are kept, so idle frames cost nothing here.
const request = window.requestAnimationFrame.bind(window)
window.requestAnimationFrame = callback => request(time => {
  if (attached && !drawn) frame = { start: now(), renderStart: 0, renderEnd: 0, end: 0, calls: [], sequence: [] }
  callback(time)
  if (frame) {
    frame.end = now()
    drawn ??= frame
    frame = undefined
  }
})

const byteLength = (value: unknown) => ArrayBuffer.isView(value) || value instanceof ArrayBuffer ? value.byteLength : 0
/** Identify a call without its object identities, so two pages can be compared. */
const signature = (name: string, args: unknown[]) => `${name}(${args.map(a =>
  typeof a === 'number' || typeof a === 'boolean' ? a : typeof a === 'string' ? `s${a.length}` : byteLength(a) || '_').join()})`

for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(WebGL2RenderingContext.prototype))) {
  if (typeof value !== 'function' || name === 'constructor') continue
  wrap(WebGL2RenderingContext.prototype, name, (call, args) => {
    if (!frame) return call()
    const start = now()
    const result = call()
    const ms = now() - start
    frame.sequence.push(signature(name, args))
    let entry = frame.calls.find(c => c.name === name)
    if (!entry) frame.calls.push(entry = { name, count: 0, ms: 0, maxMs: 0, bytes: 0 })
    entry.count++
    entry.ms += ms
    entry.maxMs = Math.max(entry.maxMs, ms)
    if (name.startsWith('buffer')) entry.bytes += args.reduce((sum: number, a) => sum + byteLength(a), 0)
    return result
  })
}

/** Everything observed so far. Network times come from the browser, not from these hooks. */
export function collect() {
  if (!drawn) throw new Error('No frame was observed')
  const network = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter(e => e.name.includes('/fixtures/'))
    .map(e => ({
      file: e.name.split('/').pop()!, start: e.startTime, requestStart: e.requestStart,
      responseStart: e.responseStart, end: e.responseEnd, transferSize: e.transferSize,
    }))
  return { attached, frame: drawn, spans: spans.map(s => ({ ...s })), network }
}
export type Diagnosis = { begin: number } & ReturnType<typeof collect>
