import {
  AnimationMixer, Box3, DirectionalLight, HemisphereLight, LoopOnce, PerspectiveCamera, Scene,
  SkinnedMesh, Vector3, WebGLRenderer, type AnimationAction, type AnimationClip, type Group,
} from 'three'
import { createOpen, type AnimationSession } from '../../src/experimental'
import { loaderFor, inventory, type Model } from '../lab/engine'

const now = () => performance.now()

// Only one loader runs at a time. Resource Timing never intercepts a request.
function transfers() {
  const entries = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter(e => e.name.startsWith(location.origin + '/') && /\.(bin|gltf|png|jpg)$/.test(e.name))
    .map(e => ({ file: new URL(e.name).pathname.split('/').pop()!, bytes: e.transferSize,
      body: e.encodedBodySize, start: e.startTime, end: e.responseEnd }))
  return { entries, bytes: entries.reduce((n, e) => n + e.bytes, 0),
    spanMs: entries.length ? Math.max(...entries.map(e => e.end)) - Math.min(...entries.map(e => e.start)) : null }
}

export async function player(model: Model, mode: 'stock' | 'lazy', canvas: HTMLCanvasElement, exclude: string[] = []) {
  const { loader, fileBytes, check } = loaderFor(model)
  const renderer = new WebGLRenderer({ canvas, alpha: true, preserveDrawingBuffer: true })
  renderer.setSize(640, 360, false)
  const gl = renderer.getContext()
  const ext = gl.getExtension('WEBGL_debug_renderer_info')
  const gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown'
  const scene = new Scene(), key = new DirectionalLight(0xffffff, 2.4)
  key.position.set(2, 4, 4)
  scene.add(key, new HemisphereLight(0xf5faff, 0x8899aa, 1.8))
  const camera = new PerspectiveCamera(40, 16 / 9)
  const pixel = new Uint8Array(4)
  let session: AnimationSession | undefined
  let root: Group, mixer: AnimationMixer, action: AnimationAction | undefined
  let stock: AnimationClip[] = [], current: number | undefined, constructionMs: number | null = null
  function draw(sync = true) {
    renderer.render(scene, camera)
    if (sync) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    if (gl.isContextLost()) throw Error('Lost WebGL context')
  }
  function release() {
    if (action) {
      action.stop()
      mixer.uncacheClip(action.getClip())
      action = undefined
    }
    if (current !== undefined) session?.releaseClip(current)
    current = undefined
  }
  function dispose() {
    release()
    if (session) session.dispose()
    else {
      scene.traverse(o => { if (o instanceof SkinnedMesh) o.skeleton.dispose() })
      inventory(scene).dispose()
    }
    renderer.dispose()
    renderer.forceContextLoss()
  }
  function seek(seconds: number) {
    if (action) {
      action.paused = false
      mixer.setTime(seconds)
    }
    draw(false)
  }
  async function activate(index: number, signal?: AbortSignal) {
    release()
    constructionMs = null
    performance.clearResourceTimings()
    const fileStart = fileBytes()
    const start = now()
    const clip = session ? await session.loadClip(index, { signal }) : stock[index]
    const ready = now()
    current = index
    action = mixer.clipAction(clip)
    action.clampWhenFinished = true
    action.setLoop(LoopOnce, 1).play()
    mixer.setTime(Math.min(clip.duration / 2, 1 / 60))
    draw()
    const end = now()
    return { index, name: clip.name, duration: clip.duration, tracks: clip.tracks.length,
      constructionMs: constructionMs as number | null, readyMs: ready - start,
      playMs: end - ready, firstPlaybackMs: end - start,
      transfer: transfers(), fileBytes: fileBytes() - fileStart, stats: session?.getClipStats() }
  }
  function signature() {
    const rgba = new Uint8Array(canvas.width * canvas.height * 4)
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
    let covered = 0, hash = 2166136261
    for (const value of new Uint32Array(rgba.buffer)) {
      if (value >>> 24) covered++
      hash = Math.imul(hash ^ value, 16777619)
    }
    if (!covered) throw Error('No visible pixels')
    return { covered, hash: hash >>> 0 }
  }
  try {
    performance.clearResourceTimings()
    const start = now()
    if (mode === 'lazy') {
      session = await createOpen(loader)(model.url, { exclude, onClipBuilt: t => { constructionMs = t.constructionMs } })
      root = session.scene
    } else {
      const gltf = await loader.loadAsync(model.url)
      root = gltf.scene
      stock = gltf.animations
    }
    check()
    const ready = now()
    scene.add(root)
    const box = new Box3().setFromObject(root, true)
    if (box.isEmpty()) throw Error('The scene has no visible mesh.')
    const center = box.getCenter(new Vector3())
    const size = box.getSize(new Vector3())
    if (model.id === 'banzi2') {
      // Two coplanar paddles with different colors and identical motion.
      // Preserve source draw order regardless of texture decode order.
      root.children.forEach((branch, i) => branch.traverse(o => { o.renderOrder = i }))
      center.set(.05, .035, .07)
      size.y = .38
    }
    const scale = Math.max(size.y, size.x * 9 / 16, size.z, 0.001)
    camera.near = scale / 1000
    camera.far = scale * 100
    camera.position.set(0.18, 0.12, 1).setLength(1.93 * scale).add(center)
    camera.lookAt(center)
    camera.updateProjectionMatrix()
    draw()
    const end = now()
    mixer = new AnimationMixer(root)
    const names = session?.clipNames ?? stock.map(c => c.name)
    const initial = { readyMs: ready - start, initialMs: end - start, transfer: transfers(), fileBytes: fileBytes(),
      built: session ? session.getClipStats().clips : stock.length, renderer: gpu }
    return { session, names, initial, activate, seek, signature, release, dispose,
      memory: () => ({ ...renderer.info.memory, programs: renderer.info.programs?.length }),
      bindings: () => action?.getClip().tracks.map(t => t.name) ?? [] }
  } catch (error) { dispose(); throw error }
}
export type Player = Awaited<ReturnType<typeof player>>
export type Playback = Awaited<ReturnType<Player['activate']>>
