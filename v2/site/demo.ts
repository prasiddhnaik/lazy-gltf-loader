import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createOpen, type AnimationSession } from '../src/index.ts'

declare const FOX_FILES: Record<string, number>
const select = <E extends HTMLElement = HTMLElement>(query: string) => document.querySelector<E>(query)!
const button = (id: string) => select<HTMLButtonElement>('#' + id)
const status = select('[role=status]')
const files = Object.entries(FOX_FILES)
const transfers = new Map<string, number>()
function updateCounter() {
  const remaining = files.filter(([name]) => !transfers.has(name))
  const deferred = remaining.reduce((sum, [, bytes]) => sum + bytes, 0)
  const total = files.reduce((sum, [, bytes]) => sum + bytes, 0)
  select('#received').textContent = [...transfers.values()].reduce((sum, bytes) => sum + bytes, 0).toLocaleString('en-US')
  select('#pending').textContent = deferred.toLocaleString('en-US')
  select<HTMLProgressElement>('progress').value = 1 - deferred / total
  select('#files').replaceChildren(...files.map(([name, bytes]) => {
    const item = document.createElement('li')
    item.dataset.state = transfers.has(name) ? 'fetched' : 'waiting'
    const size = (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB'
    for (const [className, text] of [['name', name], ['size', size], ['state', transfers.has(name) ? 'fetched' : 'on server']]) {
      const cell = item.appendChild(document.createElement('span'))
      cell.className = className
      cell.textContent = text
    }
    return item
  }))
}
const observer = new PerformanceObserver(list => {
  for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
    const file = files.find(([name]) => new URL('fox/' + name, document.baseURI).href === entry.name)
    if (file) transfers.set(file[0], entry.transferSize || entry.encodedBodySize)
  }
  updateCounter()
})
observer.observe({ type: 'resource', buffered: true })
updateCounter()

button('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(select('#install').textContent!)
    button('copy').textContent = 'Copied'
  } catch {
    button('copy').textContent = 'Select and copy'
  }
  setTimeout(() => { button('copy').textContent = 'Copy' }, 1600)
}

const originalFetch = window.fetch
const slow = select<HTMLInputElement>('#slow')
window.fetch = async (...args) => {
  if (slow.checked) await new Promise(resolve => setTimeout(resolve, 600))
  return originalFetch(...args)
}

const canvas = select<HTMLCanvasElement>('canvas')
const context = canvas.getContext('webgl2', { antialias: true, alpha: true })
if (!context) {
  select('figcaption').textContent = 'This viewer requires WebGL 2.'
  status.textContent = 'The measurements and case study are still available below.'
  document.querySelectorAll('aside button, .tabs button, input').forEach(control => control.setAttribute('disabled', ''))
  observer.disconnect()
  window.fetch = originalFetch
} else {
  start(context)
}

function start(context: WebGL2RenderingContext) {
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  const basis = new KTX2Loader().setWorkerLimit(1).setTranscoderPath('./basis/').detectSupport(renderer)
  const open = createOpen(new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(basis))
  const scene = new T.Scene()
  const light = new T.DirectionalLight(0xfff4df, 2)
  light.position.set(3, 5, 4)
  scene.add(light, new T.HemisphereLight(0xffffff, 0xb5cabc, 2))
  const camera = new T.PerspectiveCamera(35)
  const floor = (size: number) => {
    const grid = new T.GridHelper(size, 16, 0x3c5a4c, 0x23342c)
    scene.add(grid)
    return grid
  }
  const foxFloor = floor(420)
  const vehicleFloor = floor(8)
  vehicleFloor.visible = false
  let fox: AnimationSession | undefined
  let vehicle: AnimationSession | undefined
  let rig: T.SkeletonHelper | undefined
  let mixer: T.AnimationMixer | undefined
  let showingFox = true
  let playing = false
  let disposed = false
  let frame = 0
  let previous = 0

  function draw() {
    if (disposed || document.hidden || frame) return
    frame = requestAnimationFrame(time => {
      frame = 0
      if (document.hidden || disposed) return
      if (playing && showingFox) {
        mixer?.update(previous ? Math.min((time - previous) / 1000, .1) : 0)
        previous = time
        draw()
      }
      renderer.render(scene, camera)
    })
  }
  function stop() {
    cancelAnimationFrame(frame)
    frame = previous = 0
  }
  document.addEventListener('visibilitychange', () => document.hidden ? stop() : draw())
  function layout() {
    if (disposed) return
    const { clientWidth: width, clientHeight: height } = canvas
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    const center = showingFox ? new T.Vector3(0, 37, -6) : new T.Vector3(.2, .5, 0)
    const direction = showingFox ? new T.Vector3(1, .18, .32) : new T.Vector3(.8, .55, 1)
    const distance = showingFox ? Math.max(190, 320 / camera.aspect) : Math.max(5, 6 / camera.aspect)
    camera.position.copy(center).addScaledVector(direction.normalize(), distance)
    camera.lookAt(center)
    camera.updateProjectionMatrix()
    draw()
  }
  const resize = new ResizeObserver(layout)
  resize.observe(canvas)

  function refresh() {
    if (fox) fox.scene.visible = showingFox
    if (vehicle) vehicle.scene.visible = !showingFox
    select('figcaption').hidden = !showingFox || !!fox
    if (rig) rig.visible = showingFox
    foxFloor.visible = showingFox
    vehicleFloor.visible = !showingFox
    layout()
  }

  async function act(control: HTMLButtonElement, work: () => Promise<string>) {
    control.disabled = true
    button('vehicle').disabled = button('fox').disabled = true
    status.textContent = 'Loading…'
    try {
      status.textContent = await work()
    } catch {
      control.disabled = !showingFox && !vehicle
      status.textContent = control.disabled ? 'Select Vehicle to retry.' : 'Could not load the files. Try again.'
    } finally {
      button('vehicle').disabled = button('fox').disabled = false
      refresh()
    }
  }

  button('open').onclick = () => act(button('open'), async () => {
    fox = await open('./fox/fox.gltf', { exclude: ['fox'] })
    if (disposed) { fox.dispose(); return '' }
    rig = new T.SkeletonHelper(fox.scene)
    scene.add(fox.scene, rig)
    button('open').classList.add('done')
    button('mesh').disabled = false
    return '24 joints ready. Mesh and clips deferred.'
  })
  button('mesh').onclick = () => act(button('mesh'), async () => {
    await fox!.loadNode('fox')
    if (rig) { scene.remove(rig); rig.dispose(); rig = undefined }
    button('mesh').classList.add('done')
    button('run').disabled = false
    return 'Mesh ready. All three clips deferred.'
  })
  button('run').onclick = () => act(button('run'), async () => {
    if (!mixer) {
      const clip = await fox!.loadClip('Run')
      if (disposed) return ''
      mixer = new T.AnimationMixer(fox!.scene)
      mixer.clipAction(clip).play()
    }
    playing = !playing
    previous = 0
    button('run').disabled = false
    const label = playing ? 'Pause' : 'Play Run'
    button('run').setAttribute('aria-label', label)
    select('#run .t').textContent = label
    return playing ? 'Running. Walk and Survey stay deferred.' : 'Paused'
  })
  button('interior').onclick = () => act(button('interior'), async () => {
    await vehicle!.loadNode('Interior')
    button('interior').classList.add('done')
    return 'Interior and seat loaded.'
  })
  let foxStatus = status.textContent
  function switchModel(isFox: boolean) {
    showingFox = isFox
    previous = 0
    button('fox').setAttribute('aria-pressed', String(isFox))
    button('vehicle').setAttribute('aria-pressed', String(!isFox))
    select('#steps').hidden = select('#counter').hidden = !isFox
    select('#vehicle-steps').hidden = isFox
    refresh()
  }
  button('vehicle').onclick = () => {
    if (!showingFox && vehicle) return
    if (showingFox) foxStatus = status.textContent
    switchModel(false)
    void act(button('interior'), async () => {
      if (!vehicle) {
        vehicle = await open('./vehicle/vehicle.gltf', { exclude: ['Interior'] })
        if (disposed) { vehicle.dispose(); return '' }
        scene.add(vehicle.scene)
        vehicleFloor.position.y = new T.Box3().setFromObject(vehicle.scene).min.y
      }
      button('interior').disabled = !!vehicle.scene.getObjectByName('Interior')
      button('interior').classList.toggle('done', button('interior').disabled)
      return button('interior').disabled ? 'Interior and seat loaded.' : 'Body ready. Interior deferred.'
    })
  }
  button('fox').onclick = () => {
    if (showingFox) return
    switchModel(true)
    status.textContent = foxStatus
  }
  window.addEventListener('pagehide', () => {
    disposed = true
    stop()
    observer.disconnect()
    resize.disconnect()
    window.fetch = originalFetch
    mixer?.stopAllAction()
    if (fox) mixer?.uncacheRoot(fox.scene)
    rig?.dispose()
    fox?.dispose()
    vehicle?.dispose()
    basis.dispose()
    renderer.dispose()
  })
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
}
