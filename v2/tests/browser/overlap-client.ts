import { AmbientLight, BoxGeometry, type BufferGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, WebGLRenderer } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src/experimental'

type Fault = 'release' | 'abort' | 'partial' | 'switch' | 'texture'
type Body = Mesh<BufferGeometry, MeshStandardMaterial>
const gate = () => Promise.withResolvers<void>()

// Keep the parser alive past the lifetime of its caller. Wait for real
// decoding and a full render on either side of the overlapping reads.
async function overlapProbe(fault: Fault) {
  const base = '/fixtures/vehicle/'
  const doc = await (await fetch(base + 'vehicle.gltf')).json()
  doc.meshes[0].primitives[0].material = 1
  if (fault === 'texture') {
    doc.materials.push(structuredClone(doc.materials[1]))
    doc.meshes[1].primitives[0].material = doc.meshes[2].primitives[0].material = 2
  }
  if (fault === 'partial') {
    doc.buffers.push({ ...doc.buffers[1], uri: 'failed.bin' })
    const bufferView = doc.bufferViews.push({ ...doc.bufferViews[4], buffer: 2 }) - 1
    doc.meshes[2].primitives[0].attributes.POSITION = doc.accessors.push({ ...doc.accessors[4], bufferView }) - 1
  }
  const entered = gate(), resume = gate(), finished = gate(), fail = gate()
  const reloading = gate(), finishReload = gate()
  let bodyReads = 0
  const loader = new GLTFLoader().setResourcePath(base).register(parser => {
    const load = parser.loadBuffer.bind(parser)
    parser.loadBuffer = async id => {
      if (id === 1) { entered.resolve(); await resume.promise }
      if (id === 2) await fail.promise
      if (id === 0 && ++bodyReads === 2 && fault === 'switch') {
        reloading.resolve()
        await finishReload.promise
      }
      return load(id)
    }
    const mesh = parser.loadMesh.bind(parser)
    parser.loadMesh = async id => {
      const result = await mesh(id)
      if (id === 1) finished.resolve()
      return result
    }
    return { name: 'ControlMeshOrder' }
  })
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc)]))
  const session = await createOpen(loader)(url, { exclude: ['Body','Interior'] })
  URL.revokeObjectURL(url)
  const renderer = new WebGLRenderer({ alpha: true })
  renderer.setSize(128,128)
  const camera = new PerspectiveCamera(50,1,.01,100)
  camera.position.set(1.8,2,3.4)
  camera.lookAt(.2,.2,0)
  const stage = new Scene()
  stage.add(session.scene, new AmbientLight(0xffffff, 2))
  function pixels() {
    renderer.render(stage,camera)
    const gl = renderer.getContext(), bytes = new Uint8Array(128*128*4)
    gl.readPixels(0,0,128,128,gl.RGBA,gl.UNSIGNED_BYTE,bytes)
    return new Uint32Array(bytes.buffer)
  }
  try {
    // Warm Three's renderer-owned lighting texture before counting assets.
    const control = new Mesh(new BoxGeometry(), new MeshStandardMaterial())
    stage.add(control)
    pixels()
    control.removeFromParent()
    control.material.dispose()
    control.geometry.dispose()
    const baseline = { ...renderer.info.memory }
    const first = await session.loadNode('Body') as Body
    const bitmap = first.material.map!.image as ImageBitmap
    const original = pixels(), width = bitmap.width
    const cancel = new AbortController()
    const pending = session.loadNode('Interior',{ signal:cancel.signal }).then(()=>'mounted',
      error => error.name === 'AbortError' ? error.name : error.code ?? error.message)
    await entered.promise
    session.release('Body')
    if (fault === 'abort') cancel.abort()
    else if (fault === 'partial') fail.resolve()
    else session.release('Interior')
    const error = await pending
    const quick = fault === 'switch' ? session.loadNode('Body') : undefined
    if (quick) await reloading.promise
    resume.resolve()
    await finished.promise
    await new Promise(requestAnimationFrame)
    finishReload.resolve()
    const late = !!session.getNodeById(2)
    let sharedTextureWidth = width
    if (fault === 'texture') {
      const interior = await session.loadNode('Interior') as Body
      sharedTextureWidth = (interior.material.map!.image as ImageBitmap).width
      session.release('Interior')
    }
    const next = await (quick ?? session.loadNode('Body')) as Body
    const current = next.material.map!.image as ImageBitmap
    const after = pixels()
    const result = {
      error, width, oldWidth:bitmap.width, newWidth:current.width,
      fresh:next.material !== first.material && current !== bitmap,
      covered:original.filter(p=>p!==0).length, colors:new Set(original).size,
      changed:original.filter((p,i)=>p!==after[i]).length, late, sharedTextureWidth, baseline,
    }
    session.release('Body')
    return { ...result, remaining:{ ...renderer.info.memory } }
  } finally { session.dispose(); renderer.dispose() }
}
Object.assign(window, { overlapProbe })
declare global { interface Window { overlapProbe: typeof overlapProbe } }

async function materialProbe(kind: 'instanced' | 'plugin' | 'skin' | 'lines') {
  const rig = kind === 'skin'
  const base = rig ? '/animation/fixtures/synthetic/' : '/fixtures/vehicle/'
  const doc = await (await fetch(base + (rig ? 'rig-shared.gltf' : 'vehicle.gltf'))).json()
  const loader = new GLTFLoader().setResourcePath(base)
  let a = 'Body', b = 'Interior'
  if (rig) {
    a = 'Left'
    b = 'Right'
    delete doc.nodes[3].skin
    doc.images = [{ uri: location.origin + '/fixtures/vehicle/interior.png' }]
    doc.textures = [{ source:0 }]
    doc.materials[0] = { pbrMetallicRoughness:{baseColorTexture:{index:0}} }
    for (const mesh of doc.meshes.slice(0,2)) mesh.primitives[0].material = 0
    doc.scenes[0].nodes = [0,3,4]
  } else {
    doc.nodes[2].children = []
    doc.meshes[0].primitives[0].material = 1
    if (kind === 'instanced') {
      doc.extensionsUsed = ['EXT_mesh_gpu_instancing']
      doc.nodes[1].extensions = { EXT_mesh_gpu_instancing:{ attributes:{ TRANSLATION:0 } } }
    } else if (kind === 'plugin') {
      loader.register(parser => ({ name:'ExternalMaterial', loadMaterial:id=>parser.loadMaterial(id) }))
    } else {
      doc.meshes[0].primitives[0].mode = 1
      doc.meshes[1].primitives[0].mode = 3
    }
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc)]))
  const session = await createOpen(loader)(url, {exclude:[a,b]})
  URL.revokeObjectURL(url)
  try {
    const first = await session.loadNode(a) as Body
    const bitmap = first.material.map!.image as ImageBitmap
    if (kind === 'instanced' || kind === 'plugin') {
      const failure = await session.loadNode(b).then(()=>'mounted', e=>e.message)
      if (!failure.includes('interior.bin')) throw Error(failure)
    } else {
      const second = await session.loadNode(b) as Body
      if (second.material !== first.material) throw Error('Missing shared material')
      session.release(b)
    }
    const live = bitmap.width
    session.release(a)
    const closed = bitmap.width
    const next = await session.loadNode(a) as Body
    return { instanced:"isInstancedMesh" in first && first.isInstancedMesh === true, live, closed, fresh:next.material!==first.material,
      reloaded:(next.material.map!.image as ImageBitmap).width }
  } finally { session.dispose() }
}
Object.assign(window, { materialProbe })
declare global { interface Window { materialProbe: typeof materialProbe } }
