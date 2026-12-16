// Samples any scene and clip through its own stock mixer. No loader here, and no
// page side effects, so another browser bundle can import it for a candidate.
import {
  AnimationMixer, LoopOnce, PropertyBinding, Vector3,
  type AnimationActionLoopStyles, type AnimationClip, type Mesh, type Object3D, type SkinnedMesh,
} from 'three'
import type { Capture, NodePose } from './compare'

export interface Subject {
  /** Mixer root. Track names resolve below it. */
  root: Object3D
  clip: AnimationClip
  /** Live objects by original glTF node ID. */
  nodes: ReadonlyMap<number, Object3D>
}

const isMesh = (o: Object3D): o is Mesh => 'isMesh' in o
const isSkinned = (o: Object3D): o is SkinnedMesh => 'isSkinnedMesh' in o

function pose(node: Object3D, meshes: Mesh[]): NodePose {
  const deformed = meshes.filter(m => isSkinned(m) || m.morphTargetInfluences)
  return {
    translation: node.position.toArray(),
    rotation: node.quaternion.toArray(),
    scale: node.scale.toArray(),
    weights: meshes.flatMap(m => m.morphTargetInfluences ? [[...m.morphTargetInfluences]] : []),
    vertices: deformed.map(m => Array.from({ length: m.geometry.attributes.position.count }, (_, i) =>
      m.getVertexPosition(i, new Vector3()).applyMatrix4(m.matrixWorld).toArray()).flat()),
  }
}

/** Seek to each time with scale 1. LoopOnce and clamping keep the last sample at the end. */
export function capture({ root, clip, nodes }: Subject, times: readonly number[], loop: AnimationActionLoopStyles = LoopOnce): Capture {
  // A multi-primitive mesh is a group whose primitives have no node ID of their own.
  const owners = new Map([...nodes].map(([id, node]) => [node, id]))
  const meshes = new Map([...nodes].map(([id, node]) => [id, [node, ...node.children.filter(c => !owners.has(c))].filter(isMesh)]))
  for (const [id, list] of meshes) for (const mesh of list) owners.set(mesh, id)

  const bindings = clip.tracks.map(({ name }) => {
    const { nodeName, propertyName } = PropertyBinding.parseTrackName(name)
    const target = PropertyBinding.findNode(root, nodeName) as Object3D | null
    return `${target ? owners.get(target) ?? '?' : '?'}.${propertyName}`
  }).sort()
  const joints = Object.fromEntries([...meshes].flatMap(([id, list]) => {
    const skin = list.find(isSkinned)
    return skin ? [[id, skin.skeleton.bones.map(bone => owners.get(bone) ?? -1)]] : []
  }))

  const mixer = new AnimationMixer(root), action = mixer.clipAction(clip)
  mixer.timeScale = 1
  action.clampWhenFinished = true
  action.setLoop(loop, loop === LoopOnce ? 1 : Infinity)
  const samples = times.map(time => {
    action.reset().setEffectiveTimeScale(1).play() // Each seek is exact and independent of the last.
    mixer.setTime(time)
    root.updateWorldMatrix(true, false)
    root.updateMatrixWorld(true) // Skinned meshes refresh their bind matrix only here.
    return { time, nodes: Object.fromEntries([...nodes].map(([id, node]) => [id, pose(node, meshes.get(id)!)])) }
  })
  mixer.stopAllAction()
  mixer.uncacheRoot(root)
  return { clip: clip.name, duration: clip.duration, bindings, joints, samples }
}
