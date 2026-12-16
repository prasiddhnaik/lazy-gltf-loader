import {
  AnimationMixer, DirectionalLight, HemisphereLight, OrthographicCamera, Scene,
  SkinnedMesh, Vector3, WebGLRenderer,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src/experimental'
import { inventory } from '../lab/engine'
import { player } from '../motion/player'
import { models } from './models'

type Mode = 'stock' | 'lazy'
const canvas = () => document.querySelector('canvas')!
const next = () => new Promise<number>(resolve => requestAnimationFrame(resolve))

// Use the same timer boundaries and camera setup as Stage 3.
async function trial(id: string, mode: Mode) {
  const model = models.find(m => m.id === id)!
  const viewer = await player(model, mode, canvas())
  try {
    const rest = viewer.signature()
    const playback = await viewer.activate(model.selected)
    const poses = [.17, .35, .68, .91].map(fraction => {
      viewer.seek(playback.duration * fraction)
      return viewer.signature()
    })
    return { initial: viewer.initial, rest, playback, poses, memory: viewer.memory() }
  } finally { viewer.dispose() }
}

async function actor(mode: Mode, index: number) {
  const loader = new GLTFLoader()
  const url = models[1].url
  const session = mode === 'lazy' ? await createOpen(loader)(url, { exclude: [] }) : undefined
  const { scene, animations } = session
    ? { scene: session.scene, animations: await session.loadClips() }
    : await loader.loadAsync(url)
  const mixer = new AnimationMixer(scene)
  const actions = animations.map(clip => mixer.clipAction(clip).play())
  const mesh = scene.getObjectByName('fox') as SkinnedMesh
  if (!mesh.isSkinnedMesh || actions.length !== 3 || mesh.skeleton.bones.length !== 24)
    throw Error('Unexpected Fox rig')
  scene.position.set((index % 4 - 1.5) * 170, (index < 4 ? 25 : -115), 0)
  scene.rotation.y = Math.PI * .35
  return {
    scene, mesh,
    tick(seconds: number) {
      // Blend Survey, Walk and Run in a cycle with staggered transitions.
      const t = seconds + index * .137
      const phase = Math.floor(t) % 3, weight = Math.min(1, (t % 1) * 4)
      actions.forEach((action, i) =>
        action.setEffectiveWeight(i === phase ? weight : i === (phase + 2) % 3 ? 1 - weight : 0))
      mixer.setTime(t)
    },
    dispose() {
      mixer.stopAllAction()
      mixer.uncacheRoot(scene)
      if (session) session.dispose()
      else { mesh.skeleton.dispose(); inventory(scene).dispose() }
    },
  }
}

// One renderer, eight independent rig instances and mixers. Pose comparisons
// run before timing. Each window measures 60 consecutive displayed callbacks.
async function crowd(mode: Mode, windows: number) {
  const renderer = new WebGLRenderer({ canvas: canvas(), alpha: true, preserveDrawingBuffer: true })
  renderer.setSize(960, 540, false)
  const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info')
  const gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown'
  const camera = new OrthographicCamera(-360,360,202.5,-202.5,.1,3000)
  camera.position.set(0,50,800)
  camera.lookAt(0,0,0)
  const scene = new Scene(), light = new DirectionalLight(0xffffff,2.5)
  light.position.set(1,2,3)
  scene.add(light,new HemisphereLight(0xffffff,0x8899aa,1.8))
  const actors: Awaited<ReturnType<typeof actor>>[] = []
  try {
    for (let i = 0; i < 8; i++) {
      const item = await actor(mode,i)
      actors.push(item)
      scene.add(item.scene)
    }
    const bones = new Set(actors.flatMap(a => a.mesh.skeleton.bones))
    if (bones.size !== 192) throw Error('Mixers share target bones')
    function draw(t: number) {
      for (const a of actors) a.tick(t)
      renderer.render(scene,camera)
    }
    const poses = Array.from({ length: 32 }, (_,i) => {
      draw(i / 8)
      const vertices: number[] = [], v = new Vector3()
      for (const { mesh } of actors) {
        for (let j = 0; j < mesh.geometry.attributes.position.count; j += 53) {
          mesh.getVertexPosition(j,v).applyMatrix4(mesh.matrixWorld)
          vertices.push(v.x,v.y,v.z)
        }
      }
      return vertices
    })
    const rgba = new Uint8Array(960 * 540 * 4)
    gl.readPixels(0,0,960,540,gl.RGBA,gl.UNSIGNED_BYTE,rgba)
    const coverage = new Array(8).fill(0)
    for (let i = 0; i < rgba.length / 4; i++) if (rgba[i * 4 + 3])
      coverage[Math.floor(i / (960 * 270)) * 4 + Math.floor((i % 960) / 240)]++
    if (coverage.some(n => n < 100)) throw Error('Empty character cell')
    const samples = []
    const start = await next()
    draw(0)
    let last = start
    for (let w = 0; w < windows; w++) {
      const frames: number[] = [], cpu: number[] = []
      for (let n = 0; n < 60; n++) {
        const t = await next()
        frames.push(t-last)
        last = t
        const begin = performance.now()
        draw((t-start) / 1000)
        cpu.push(performance.now() - begin)
      }
      if (gl.isContextLost() || document.hidden) throw Error('Invalid window')
      samples.push({ frames, cpu, fps: 60000 / frames.reduce((x,y) => x+y),
        calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, ...renderer.info.memory })
    }
    return { gpu, samples, poses, coverage }
  } finally {
    for (const a of actors) a.dispose()
    renderer.dispose()
  }
}

const validation = { trial, crowd }
Object.assign(window,{ validation })
declare global { interface Window { validation: typeof validation } }
