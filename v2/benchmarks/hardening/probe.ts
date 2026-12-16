import {
  AnimationMixer, Box3, BoxGeometry, DirectionalLight, HemisphereLight, Mesh, MeshStandardMaterial,
  PerspectiveCamera, Sphere, Scene, SkinnedMesh, Texture, Vector3, WebGLRenderer, type Object3D,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createOpen } from '../../src'
import type { Fixture } from './catalog'

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

type Fault = 'abort' | 'failure'
type Sample = Record<string, WeakRef<object>[]>
const usage = (renderer: WebGLRenderer) => ({
  ...renderer.info.memory, programs: renderer.info.programs?.length,
})

// Keep no strong references to a retired tree. Sample at both ends of
// every block, then discard the block's weak refs after the GC checkpoint.
function sample(refs: Sample, phase: string) {
  return (name: string, value: object | undefined) => {
    if (value) (refs[phase + '.' + name] ??= []).push(new WeakRef(value))
  }
}

function observe(root: Object3D, refs: Sample, phase: string) {
  const add = sample(refs,phase)
  add('root',root)
  const seen = new Set<object>()
  root.traverse(o => {
    if (!(o instanceof Mesh)) return
    add('mesh',o)
    if (!seen.has(o.geometry)) {
      seen.add(o.geometry)
      add('geometry',o.geometry)
      add('positions',o.geometry.attributes.position?.array?.buffer)
    }
    if (o instanceof SkinnedMesh && !seen.has(o.skeleton)) {
      seen.add(o.skeleton)
      add('skeleton',o.skeleton)
      add('boneTexture',o.skeleton.boneTexture ?? undefined)
    }
    for (const m of [o.material].flat()) {
      if (seen.has(m)) continue
      seen.add(m)
      add('material',m)
      for (const t of Object.values(m)) {
        if (!(t instanceof Texture) || seen.has(t)) continue
        seen.add(t)
        add('texture',t)
        add('image',t.image as object)
      }
    }
  })
}

function describe(values: WeakRef<object>[]) {
  const live = values.flatMap(v=>v.deref() ?? [])
  const unique = new Set(live)
  let bytes = 0
  for (const item of unique) if (item instanceof ArrayBuffer) bytes += item.byteLength
  return {sampled:values.length,live:live.length,unique:unique.size,bytes}
}

export async function start(model: Fixture, canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({canvas,alpha:true,preserveDrawingBuffer:true})
  renderer.sortObjects = false
  renderer.setSize(480,320,false)
  const scene = new Scene()
  const key = new DirectionalLight(0xffffff,2.5)
  key.position.set(2,4,3)
  const camera = new PerspectiveCamera(40,1.5)
  camera.position.z = 3
  const gl = renderer.getContext()
  const ext = gl.getExtension('WEBGL_debug_renderer_info')
  const gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'Unknown'
  const draco = new DRACOLoader().setDecoderPath('/decoders/draco/')
  const basis = new KTX2Loader().setTranscoderPath('/decoders/basis/').detectSupport(renderer)
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(basis)
  if (!model.animated) loader.setDRACOLoader(draco)
  function closeRenderer() {
    draco.dispose()
    basis.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
  let refs: Sample = {}
  let fault: Fault | undefined
  let cancel: AbortController | undefined
  let count = 0, aborted = 0, failed = 0
  let sampling = false
  loader.register(parser => {
    const load = parser.loadNode.bind(parser)
    parser.loadNode = async id => {
      const root = await load(id)
      if (fault && id === model.node) {
        if (sampling) observe(root,refs,fault)
        if (fault === 'failure') throw Error('Injected post-decode failure')
        cancel!.abort()
      }
      return root
    }
    return {name:'RetirementControl'}
  })
  const session = await createOpen(loader)(model.url,{exclude:[model.branch]}).catch(error=>{
    closeRenderer()
    throw error
  })
  scene.add(session.scene, key, new HemisphereLight(0xf5faff,0x8899aa,1.8))
  const mixer = new AnimationMixer(session.scene)
  const draw = () => {
    renderer.render(scene,camera)
    ensure(!gl.isContextLost() && gl.getError() === 0,'WebGL failure')
  }
  // Allocate renderer-owned PBR resources before reading the baseline.
  const warm = new Mesh(new BoxGeometry(),new MeshStandardMaterial())
  scene.add(warm)
  draw()
  warm.removeFromParent()
  warm.geometry.dispose()
  warm.material.dispose()
  draw()
  const baseline = usage(renderer)
  function checkBaseline() {
    const current = usage(renderer)
    ensure(current.geometries === baseline.geometries && current.textures === baseline.textures,
      'Release did not restore renderer counts: '+JSON.stringify({baseline,current}))
    ensure(!Object.values(session.getClipStats()).some(Boolean),'Clip store retained released data')
    ensure(!session.getNodeById(model.node),'Stale live binding')
  }
  const hashes = new Map<number,number>()
  let previous: string | undefined
  const pixels = new Uint8Array(canvas.width*canvas.height*4)
  function signature(index: number) {
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
    let covered = 0, hash = 2166136261
    const values = new Uint32Array(pixels.buffer)
    for (let i=0;i<values.length;i++) {
      const value = values[i]
      if (value >>> 24) {
        ensure(i>=canvas.width && i<values.length-canvas.width && i%canvas.width!==0 &&
          i%canvas.width!==canvas.width-1,'Cropped pose')
        covered++
      }
      hash = Math.imul(hash ^ value,16777619)
    }
    ensure(covered>100,'Blank loaded frame')
    if (hashes.has(index)) ensure(hashes.get(index) === hash,'Changed pose on reload')
    hashes.set(index, hash)
    return {hash:hash>>>0,covered}
  }

  async function interrupt(kind: Fault) {
    fault = kind
    cancel = new AbortController()
    const result = await session.loadNode(model.branch,{signal:cancel.signal}).then(
      ()=>'mounted',e=>e.name === 'AbortError' ? e.name : e.message)
    cancel = undefined
    fault = undefined
    ensure(result === (kind === 'abort' ? 'AbortError' : 'Injected post-decode failure'),'Unexpected failure: '+result)
    if (kind === 'abort') aborted++
    else failed++
    await new Promise(resolve=>setTimeout(resolve,0))
    checkBaseline()
  }

  // Fit the actual deformed pose. BrainStem moves far from its rest bounds.
  // Use a bounding sphere so perspective and an oblique view cannot crop it.
  const framed = new Map<number,Sphere>()
  function drawPose(index: number) {
    if (!framed.has(index)) {
      session.scene.updateMatrixWorld(true)
      const box = new Box3().setFromObject(session.scene,true)
      const sphere = box.getBoundingSphere(new Sphere())
      ensure(sphere.radius>0,'Missing bounds')
      framed.set(index,sphere)
    }
    const {center,radius} = framed.get(index)!
    const distance = 1.1*radius/Math.sin(camera.fov*Math.PI/360)
    camera.near = radius/100
    camera.far = distance+2*radius
    if (model.label==='Fox') camera.position.set(1.7,.48,1)
    else camera.position.set(.38,.23,1)
    camera.position.setLength(distance).add(center)
    camera.lookAt(center)
    camera.updateProjectionMatrix()
    draw()
  }

  async function cycle(index: number, audit: boolean, show?: () => Promise<void>) {
    sampling = audit
    performance.clearResourceTimings()
    if (count%4===0) await interrupt('failure')
    if (count%4===1) await interrupt('abort')
    const [root,same] = await Promise.all([session.loadNode(model.branch),session.loadNode(model.branch)])
    ensure(root===same && root===session.getNodeById(model.node),'Incorrect concurrent mount')
    ensure(root.uuid!==previous,'Released branch reused')
    previous = root.uuid
    if (model.animated) {
      const clip = await session.loadClip(index)
      if (sampling) {
        const add = sample(refs,'played')
        add('clip',clip)
        for (const track of clip.tracks) {
          add('track',track)
          add('values',track.values.buffer)
        }
      }
      const action = mixer.clipAction(clip).play()
      mixer.setTime(clip.duration*.37)
      drawPose(index)
      action.stop()
      mixer.uncacheClip(clip)
      session.releaseClip(index)
    } else drawPose(index)
    const pose = signature(index)
    const loaded = usage(renderer)
    if (model.animated) ensure(loaded.geometries===(model.branch==='fox'?1:59),'Incomplete rig render')
    if (sampling) observe(root,refs,'loaded')
    if (show) await show()
    performance.clearResourceTimings()
    session.detach(model.branch)
    draw()
    ensure(!root.parent && !session.getNodeById(model.node),'Detached root still mounted')
    ensure(await session.loadNode(model.branch)===root,'Remount replaced retained object')
    draw()
    ensure(!performance.getEntriesByType('resource').length,'Remount triggered a download')
    session.release(model.branch)
    draw()
    checkBaseline()
    count++
    return {count, index, pose, loaded, released:usage(renderer), failed, aborted}
  }

  return {
    gpu, baseline, clips:session.clipNames,
    async run(n: number, show?: () => Promise<void>) {
      const rows = []
      for (let i=0;i<n;i++) rows.push(await cycle(count%Math.max(1,session.clipNames.length),i<4 || i===n-1,show))
      return rows
    },
    // The app owns WebGL state. A blank frame alone can leave r187's
    // current vertex binding pointing at the last drawn geometry.
    resetBindings() { renderer.resetState() },
    inspect(clear = false) {
      const samples = Object.fromEntries(Object.entries(refs).map(([k,values])=>
        [k, describe(values)]))
      if (clear) refs = {}
      return {count,failed,aborted,samples,clips:session.getClipStats(),memory:usage(renderer)}
    },
    close() {
      mixer.stopAllAction()
      mixer.uncacheRoot(session.scene)
      session.scene.removeFromParent()
      session.dispose()
      closeRenderer()
    },
  }
}
