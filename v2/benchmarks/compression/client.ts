import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createOpen, type AnimationSession } from '../../src'
import { download } from '../dashboard/export'
import { variants } from '../../tests/extensions/resources.json'

const get = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.getElementById(id) as T
const canvas = document.querySelector('canvas')!
const model = get<HTMLSelectElement>('model')
const requested = new URLSearchParams(location.search).get("model")
if (requested && Object.hasOwn(variants, requested)) model.value = requested
const renderer = new WebGLRenderer({canvas,alpha:true,antialias:true,preserveDrawingBuffer:true})
const scene = new Scene()
const camera = new PerspectiveCamera(36,1,.01,100)
camera.position.set(1.9,1.9,4)
const controls = new OrbitControls(camera,canvas)
controls.target.set(.2,.3,.1)
controls.minDistance = 2
controls.maxDistance = 12
controls.update()
controls.saveState()
const light = new DirectionalLight(0xffffff,2.8)
light.position.set(1,3,2)
scene.add(light, new HemisphereLight(0xffffff,0x8999b0,1.6))
const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info')
const gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'Unknown renderer'
get('device').textContent = gpu
const draw = () => renderer.render(scene,camera)
controls.addEventListener('change',draw)
get('camera').onclick = () => controls.reset()
new ResizeObserver(() => {
  const {clientWidth:w,clientHeight:h} = canvas
  if (!w || !h) return
  camera.aspect=w/h
  camera.updateProjectionMatrix()
  renderer.setSize(w,h,false)
  draw()
}).observe(canvas)

// Application-owned decoders remain available across release and reopening.
const draco = new DRACOLoader().setDecoderPath('/decoders/draco/')
const basis = new KTX2Loader().setTranscoderPath('/decoders/basis/').detectSupport(renderer)
const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(basis)
const open = createOpen(loader)
let session: AnimationSession | undefined
let detached = false
type Action = 'Open' | 'Load' | 'Detach' | 'Remount' | 'Release'
type Request = { file:string; bytes:number; body:number; decoder:boolean }
type Step = { action:Action; resources:Request[]; geometries:number; textures:number; node?:string; error?:string }
const history:Step[] = []
const bytes = (n:number) => n.toLocaleString() + ' B'
function report(step:Step) {
  history.push(step)
  const list = get('requests')
  const heading = document.createElement('strong')
  heading.textContent = step.action + (step.error ? ' · failed' : '')
  list.append(heading)
  if (!step.resources.length) list.append('No new requests')
  for (const resource of step.resources) {
    const row = document.createElement('div')
    const label = document.createElement('code'), size = document.createElement('span')
    label.textContent = resource.file
    size.textContent = bytes(resource.bytes)
    row.append(label,size)
    list.append(row)
  }
  list.scrollTop = list.scrollHeight
  const totals = {model:0, decoder:0}
  for (const event of history) for (const r of event.resources) totals[r.decoder?'decoder':'model'] += r.bytes
  get('modelBytes').textContent = bytes(totals.model)
  get('decoderBytes').textContent = bytes(totals.decoder)
  get('geometries').textContent = String(step.geometries)
  get('textures').textContent = String(step.textures)
}
const messages = {
  Open:'Body visible. The interior files are deferred.',
  Load:'Interior mounted. The geometry and texture are ready.',
  Detach:'Interior hidden. Its resources are retained.',
  Remount:'Interior restored from the session.',
  Release:'Interior released. Load it again to request fresh resources.',
}
let busy = false
async function act(action:Action) {
  if (busy) throw Error('An action is already in progress')
  busy=true
  const status = get('status')
  status.textContent = action + '…'
  status.classList.remove('failed')
  model.disabled = true
  for (const id of ['load','detach','release','reset','export']) get(id).disabled = true
  performance.clearResourceTimings()
  let error: string | undefined
  try {
    if (action === 'Open') {
      history.length=0
      get('requests').replaceChildren()
      session?.scene.removeFromParent()
      session?.dispose()
      session = undefined
      detached = false
      const variant = variants[model.value as keyof typeof variants]
      session = await open(variant.url,{exclude:['Interior']})
      scene.add(session.scene)
    } else if (action === 'Load' || action === 'Remount') {
      await session!.loadNode('Interior')
      detached = false
    } else if (action === 'Detach') {
      session!.detach('Interior')
      detached=true
    } else {
      session!.release('Interior')
      detached=false
    }
  } catch (e) {
    error = String(e)
    status.classList.add('failed')
  }
  draw()
  await new Promise(requestAnimationFrame)
  const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter(e=>/^\/(extensions\/fixtures|decoders)\//.test(new URL(e.name).pathname))
    .map(e=>{
      const path = new URL(e.name).pathname
      return {file:path.replace(/^\/(extensions\/fixtures\/[^/]+|decoders)\//,''),
        decoder:path.startsWith('/decoders/'),bytes:e.transferSize,body:e.encodedBodySize}
    })
  const node = session?.getNodeById(2)?.uuid
  const step = { action, resources, ...renderer.info.memory, node, error }
  report(step)
  status.textContent = error ?? messages[action]
  model.disabled = get('reset').disabled = get('export').disabled = busy = false
  get('load').textContent = detached ? 'Remount interior' : 'Load interior'
  get('load').disabled = !session || !!node
  get('detach').disabled = !node
  get('release').disabled = !node && !detached
  return step
}
get('load').onclick = () => act(detached ? 'Remount':'Load')
get('detach').onclick = () => act('Detach')
get('release').onclick = () => act('Release')
model.onchange = get('reset').onclick = () => act('Open')
get('export').onclick = () => download('compression.json','application/json',
  JSON.stringify({gpu, model:model.value, steps:history},null,2))
window.addEventListener('pagehide', event=>{
  if (event.persisted) return
  session?.dispose()
  draco.dispose()
  basis.dispose()
  renderer.dispose()
})
const compression = { act, history, gpu }
Object.assign(window,{compression})
declare global { interface Window { compression: typeof compression } }
void act('Open')
