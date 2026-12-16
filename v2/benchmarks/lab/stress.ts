import { HemisphereLight, Mesh, PerspectiveCamera, Scene, WebGLRenderer, type MeshStandardMaterial } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src/experimental'
import { banzi } from '../../tests/manifest'

const check = (ok: boolean, message: string) => { if (!ok) throw Error(message) }
const next = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
export async function stress() {
  const renderer = new WebGLRenderer({ alpha: true })
  renderer.setSize(480, 360)
  document.body.appendChild(renderer.domElement)
  const gl = renderer.getContext()
  const ext = gl.getExtension('WEBGL_debug_renderer_info')
  const device = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
  const stage = new Scene()
  const session = await createOpen(new GLTFLoader())(banzi.url, { exclude: [banzi.optional] })
  stage.add(session.scene, new HemisphereLight(0xffffff, 0xcccccc, 3))
  const cameras = [-0.055, 0.055].map(x => {
    const camera = new PerspectiveCamera(50, 4 / 3, 0.01, 10)
    camera.position.set(x, -0.036, 0.3)
    camera.lookAt(0, -0.036, 0)
    return camera
  })
  const base = await session.loadNode(banzi.initial)
  const counts = () => ({ ...renderer.info.memory })
  const draw = (camera: number) => {
    renderer.render(stage, cameras[camera])
    check(renderer.info.render.triangles > 0 && !gl.isContextLost(), 'Blank frame or context loss')
  }
  function hash() {
    const pixels = new Uint8Array(480 * 360 * 4)
    gl.readPixels(0, 0, 480, 360, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    let h = 2166136261, covered = 0
    for (const val of new Uint32Array(pixels.buffer)) {
      if (val >>> 24) covered++
      h = Math.imul(h ^ val, 16777619)
    }
    check(covered > 100, 'No board in camera')
    return h >>> 0
  }
  const map = (mesh: Mesh) => (mesh.material as MeshStandardMaterial).map!
  const shared = base.children[1] as Mesh
  let sharedFrees = 0, sharedMapFrees = 0, blueFrees = 0
  shared.geometry.addEventListener('dispose', () => sharedFrees++)
  map(shared).addEventListener('dispose', () => sharedMapFrees++)
  draw(0)
  const initial = counts()
  const roots = new Set<string>(), textures = new Set<string>()
  const cycles = []
  const hashes: Record<string, number> = {}
  const switchPairs = []
  for (let i = 1; i <= 100; i++) {
    const root = await session.loadNode(banzi.optional)
    const blue = map(root.children[0] as Mesh)
    roots.add(root.uuid)
    textures.add(blue.uuid)
    blue.addEventListener('dispose', () => blueFrees++)
    check((root.children[1] as Mesh).geometry === shared.geometry && map(root.children[1] as Mesh) === map(shared), 'Lost sharing')
    base.visible = false
    draw(i % 2)
    const mounted = counts()
    session.detach(banzi.optional)
    check(!root.parent && (blue.image as ImageBitmap).width > 0, 'Detach failed')
    check(await session.loadNode(banzi.optional) === root, 'Remount changed identity')
    check(root.parent === session.scene, 'Wrong parent')
    // Switch a live object and camera on consecutive frames. Alternate the
    // starting camera by cycle so each combination is checked repeatedly.
    let last = await next()
    const times = []
    for (let j = 0; j < 4; j++) {
      const camera = (j + i) % 2
      base.visible = j % 2 === 0
      root.visible = !base.visible
      draw(camera)
      if (i <= 2 || i > 98) {
        const key = camera + '-' + (base.visible ? 'base' : 'blue')
        const current = hash()
        hashes[key] ??= current
        check(hashes[key] === current, 'Inconsistent switched frame')
      }
      const now = await next()
      times.push(now - last)
      last = now
    }
    switchPairs.push(times)
    base.visible = true
    session.release(banzi.optional)
    draw(0)
    const released = counts()
    check(sharedFrees === 0 && sharedMapFrees === 0 && blueFrees === i, 'Incorrect disposal')
    check(!root.parent && (blue.image as ImageBitmap).width === 0 && (map(shared).image as ImageBitmap).width > 0, 'Incorrect bitmap lifetime')
    check(mounted.geometries === initial.geometries && mounted.textures === initial.textures + 1, 'Unexpected allocation')
    check(released.geometries === initial.geometries && released.textures === initial.textures, 'Allocation growth')
    cycles.push({ i, mounted, released, blueFrees })
  }
  check(new Set(Object.values(hashes)).size === 4, 'Expected four unique views')
  check(roots.size === 100 && textures.size === 100, 'Reused released resources')
  session.scene.removeFromParent()
  session.dispose()
  session.dispose()
  check(sharedFrees === 1 && sharedMapFrees === 1, 'Shared asset not disposed exactly once')
  const final = counts()
  renderer.dispose()
  return { device, initial, final, roots: roots.size, textures: textures.size, sharedFrees, sharedMapFrees,
    blueFrees, cycles, hashes, switchPairs }
}
Object.assign(window, { stress })
