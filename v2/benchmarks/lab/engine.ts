import {
  Box3, DirectionalLight, HemisphereLight, LoadingManager, Mesh, Object3D, PerspectiveCamera,
  Scene, Texture, Vector3, WebGLRenderer, type BufferGeometry, type Material,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen, type StaticSession } from '../../src/experimental'
import type { Lab, Model, Mode } from '../dashboard/contract'

export type { Model, Mode }
const now = () => performance.now()
const next = () => new Promise<number>(resolve => requestAnimationFrame(resolve))

export function loaderFor(model: Model) {
  const manager = new LoadingManager()
  const failures: string[] = []
  const reads = new Set<string>()
  const read = (url: string) => { reads.add(url); return url }
  manager.onError = url => failures.push(url)
  const local = model.resources ?? {}
  if (model.resources || [model.url, model.base, model.detail].some(url => url?.startsWith('blob:'))) {
    manager.setURLModifier(url => {
      if (/^(blob:|data:)/i.test(url)) return read(url)
      if (/^(?:[a-z]+:|\/)/i.test(url)) throw Error('Upload the referenced file locally')
      // Keep leading ../ and percent escapes. Folder imports index the exact
      // URI in the document, even when a resource is a sibling of its folder.
      const spelling = url.replace(/^\.\//, '')
      const key = Object.hasOwn(local, spelling) ? spelling : decodeURIComponent(spelling)
      const file = Object.hasOwn(local, key) && local[key]
      if (!file || !file.startsWith('blob:')) throw Error('Missing local file: ' + key)
      return read(file)
    })
  }
  // Three passes its resource path to the blob URL's dependencies.
  const loader = new GLTFLoader(manager)
  if (model.url.startsWith('blob:')) loader.setResourcePath('./')
  const fileBytes = () => [...reads].reduce((sum, url) => sum + (model.fileSizes?.[url] ?? 0), 0)
  return { loader, fileBytes, check() { if (failures.length) throw Error('Failed to load ' + failures[0]) } }
}

export function inventory(root: Object3D) {
  const geometry = new Set<BufferGeometry>(), textures = new Set<Texture>(), materials = new Set<Material>()
  const arrays = new Set<ArrayBufferLike>(), images = new Set<ImageBitmap>()
  root.traverse(obj => {
    const mesh = obj as Mesh
    if (mesh.geometry) geometry.add(mesh.geometry)
    if (mesh.material) for (const mat of [mesh.material].flat()) materials.add(mat)
  })
  for (const g of geometry) {
    for (const attr of Object.values(g.attributes)) arrays.add(attr.array.buffer)
    if (g.index) arrays.add(g.index.array.buffer)
  }
  for (const mat of materials) for (const t of Object.values(mat))
    if (t instanceof Texture) {
      textures.add(t)
      if (t.image) images.add(t.image)
    }
  return {
    geometryBytes: [...arrays].reduce((sum, a) => sum + a.byteLength, 0),
    textureBytes: [...images].reduce((sum, img) => sum + (img.width * img.height * 4 || 0), 0),
    dispose() {
      for (const item of [...geometry, ...materials, ...textures]) item.dispose()
      for (const img of images) img.close?.()
    },
  }
}

function frameCamera(scene: Scene, model: Model) {
  const box = new Box3()
  scene.updateMatrixWorld()
  scene.traverseVisible(o => {
    const g = (o as Mesh).geometry
    if (g) {
      if (!g.boundingBox) g.computeBoundingBox()
      box.union(g.boundingBox!.clone().applyMatrix4(o.matrixWorld))
    }
  })
  if (box.isEmpty()) throw Error('No visible geometry')
  const center = box.getCenter(new Vector3())
  let radius = box.getSize(new Vector3()).length() / 2
  // Leave space for the tripod and floor in the initial view.
  if (model.id === 'AntiqueCamera') { center.set(0, 3.6, 0); radius = 4 }
  if (model.id === 'ToyCar') { center.set(0, 0, 0); radius = 0.044 }
  const camera = new PerspectiveCamera(42, 4 / 3, radius / 1000, radius * 100)
  camera.position.set(0.9, 0.55, 1.4).setLength(radius * 2.65).add(center)
  camera.lookAt(center)
  return camera
}

function transfers() {
  return (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter(e => e.name.startsWith(location.origin + '/assets/'))
    .map(e => ({ file: new URL(e.name).pathname.split('/').pop()!, bytes: e.transferSize,
      body: e.encodedBodySize, start: e.startTime, end: e.responseEnd }))
}
const total = (entries: ReturnType<typeof transfers>) => entries.reduce((n, e) => n + e.bytes, 0)

let dispose = () => {}
async function run(model: Model, mode: Mode, canvas: HTMLCanvasElement) {
  dispose()
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, preserveDrawingBuffer: true })
  renderer.setSize(480, 360, false)
  const gl = renderer.getContext()
  const ext = gl.getExtension('WEBGL_debug_renderer_info')
  const gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown'
  const scene = new Scene(), sun = new DirectionalLight(0xffffff, 2.5)
  sun.position.set(2, 3, 4)
  scene.add(sun, new HemisphereLight(0xffffff, 0x8899aa, 2))
  let session: StaticSession | undefined
  dispose = () => {
    if (session) session.dispose()
    else inventory(scene).dispose()
    renderer.dispose()
    dispose = () => {}
  }
  const { loader, check, fileBytes } = loaderFor(model)
  let optional: Object3D | undefined
  const canActivate = mode === 'split' || !!model.optional
  const pixel = new Uint8Array(4)
  performance.clearResourceTimings()
  const begin = now()
  if (mode === 'lazy') {
    if (!model.optional) throw Error('Choose an optional node')
    session = await createOpen(loader)(model.url, { exclude: [model.optional] })
    scene.add(session.scene)
  } else {
    const url = mode === 'stock' ? model.url : model.base
    if (!url) throw Error('Choose the base GLB')
    const root = (await loader.loadAsync(url)).scene
    if (canActivate && mode === 'stock') {
      root.traverse(o => {
        if (o.userData.name !== model.optional) return
        if (optional) throw Error('Ambiguous optional node')
        optional = o
        o.visible = false
      })
      if (!optional) throw Error('Missing optional node')
    }
    scene.add(root)
  }
  check()
  const initialReady = now()
  const camera = frameCamera(scene, model)
  function render() {
    renderer.render(scene, camera)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    if (gl.isContextLost()) throw Error('WebGL context lost')
    return now()
  }
  function counts() {
    const { geometryBytes, textureBytes } = inventory(scene)
    return { geometryBytes, textureBytes, ...renderer.info.memory, drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles }
  }
  function signature() {
    // Outside both timing intervals. Detect blanks and different rendered outputs.
    const rgba = new Uint8Array(canvas.width * canvas.height * 4)
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
    let covered = 0, hash = 2166136261
    for (const value of new Uint32Array(rgba.buffer)) {
      if (value >>> 24) covered++
      hash = Math.imul(hash ^ value, 16777619)
    }
    if (!covered) throw Error('Empty frame')
    return { covered, hash: hash >>> 0 }
  }
  await next()
  const initialDraw = now(), first = render()
  const initial = { ...counts(), ...signature() }
  const startup = transfers()
  const initialFileBytes = fileBytes()
  let last = await next()
  const frameMs: number[] = []
  const tick = (t: number) => { frameMs.push(t - last); last = t }
  let active = true
  function animate(time: number) {
    if (!active) return
    tick(time)
    renderer.render(scene, camera)
    requestAnimationFrame(animate)
  }
  const activationStart = now()
  if (canActivate) {
    requestAnimationFrame(animate)
    try {
      if (session) optional = await session.loadNode(model.optional)
      else if (mode === 'split') {
        if (!model.detail) throw Error('Choose the detail GLB')
        const detail = (await loader.loadAsync(model.detail)).scene
        if (model.swap) for (const child of scene.children) if (child.type === 'Group') child.visible = false
        scene.add(detail)
      } else optional!.visible = true
      if (model.swap && optional) {
        let selected = optional
        while (selected.parent && selected.parent !== scene) {
          if (selected.parent instanceof Mesh) selected.parent.layers.disable(0)
          for (const sibling of selected.parent.children) sibling.visible = sibling === selected
          selected = selected.parent
        }
      }
      check()
    } finally { active = false }
  }
  const ready = now()
  tick(await next())
  const draw = now(), end = render()
  const loaded = counts()
  // Include the frame delayed by the new draw. Measure frame pacing before
  // doing another full readback, and keep rendering on every sampled frame.
  for (let i = 0; i < 5; i++) {
    tick(await next())
    renderer.render(scene, camera)
  }
  const activation = transfers().slice(startup.length)
  return {
    model: model.id, mode, cache: model.resources ? 'local files' : model.uncached ? 'no-store' : 'uncontrolled', network: 'interactive',
    ...(model.resources ? { initialFileBytes, activationFileBytes: fileBytes() - initialFileBytes } : {}),
    renderer: gpu, acceleration: /swiftshader|software|llvmpipe/i.test(gpu) ? 'software' : 'unverified',
    initialMs: first - begin, initialReadyMs: initialReady - begin, initialDrawMs: first - initialDraw,
    activationMs: canActivate ? end - activationStart : null, activationReadyMs: ready - activationStart,
    activationDrawMs: end - draw, initialBytes: total(startup), activationBytes: total(activation),
    fps: 1000 * frameMs.length / frameMs.reduce((sum, t) => sum + t, 0), frameMs,
    maxGapMs: Math.max(...frameMs), initial, ...loaded, ...signature(), startup, activation,
  }
}
export type Sample = Awaited<ReturnType<typeof run>>
const lab = { run, dispose: () => dispose() } satisfies Lab
Object.assign(window, { lab })
export default lab
