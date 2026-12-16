import { AnimationMixer, SkinnedMesh, Vector3, type Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createOpen } from '../../src'

function parts(root:Object3D) {
  const meshes:SkinnedMesh[]=[]
  root.traverse(node=>{ if (node instanceof SkinnedMesh) meshes.push(node) })
  return meshes
}

// Derive two independently selectable sets of primitives. Both still use
// the same skin, compressed buffers and joint tracks from the real rig.
export async function sharedRig() {
  const path = '/characters/brainstem/'
  const doc = await (await fetch(path+'brainstem.gltf')).json()
  const mesh = doc.meshes[0]
  const rest = doc.meshes.push({...mesh,primitives:mesh.primitives.splice(30)})-1
  doc.nodes[0].children.push(doc.nodes.push({...doc.nodes[1],name:'Second',mesh:rest})-1)
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setResourcePath(path)
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc)],{type:'model/gltf+json'}))
  const session = await createOpen(loader)(url,{exclude:['Body','Second']}).finally(()=>URL.revokeObjectURL(url))
  const mixer = new AnimationMixer(session.scene)
  try {
    const [a,b] = await Promise.all([session.loadNode('Body'),session.loadNode('Second')])
    const clip = await session.loadClip(0)
    const left=parts(a), right=parts(b), skin=right[0].skeleton
    const bodies = [left.length,right.length]
    let disposals=0
    const dispose=skin.dispose.bind(skin)
    skin.dispose=()=>{disposals++;dispose()}
    function shared(meshes:SkinnedMesh[]) {
      if (!meshes.every(m=>m.skeleton===skin)) throw Error('Duplicated live skeleton')
    }
    shared([...left,...right])
    mixer.clipAction(clip).play()
    function pose(fraction:number) {
      mixer.setTime(clip.duration*fraction)
      session.scene.updateMatrixWorld(true)
      const v=new Vector3(), values:number[]=[]
      for (const m of right) {
        for (let i=0;i<m.geometry.attributes.position.count;i++) {
          m.getVertexPosition(i,v).applyMatrix4(m.matrixWorld)
          values.push(v.x,v.y,v.z)
        }
      }
      if(!values.length || !values.every(Number.isFinite)) throw Error('Invalid skinned vertices')
      return values
    }
    const start=pose(.17), expected=pose(.72)
    const moved=expected.filter((x,i)=>Math.abs(x-start[i])>1e-6).length
    if(!moved) throw Error('No vertex motion')
    const roots=new Set([a.uuid])
    for(let i=0;i<10;i++) {
      session.release('Body')
      if(disposals || session.getNodeById(1) || b.parent===null) throw Error('Premature retirement')
      if (await session.loadClip(0)!==clip) throw Error('Live tracks invalidated')
      pose(.17)
      if (pose(.72).some((x,j)=>x!==expected[j])) throw Error('The surviving branch changed pose')
      const fresh=await session.loadNode('Body')
      if(roots.has(fresh.uuid)) throw Error('Reused a retired root')
      roots.add(fresh.uuid)
      const reloaded = parts(fresh)
      if (reloaded.length !== left.length) throw Error('Incomplete replacement mesh')
      shared(reloaded)
    }
    mixer.stopAllAction()
    mixer.uncacheRoot(session.scene)
    session.releaseClip(0)
    session.release('Body')
    session.release('Second')
    session.dispose()
    return {bodies,joints:skin.bones.length,disposals,swaps:roots.size-1,
      survivingVertices:expected.length/3,movedCoordinates:moved}
  } finally { session.dispose() }
}
