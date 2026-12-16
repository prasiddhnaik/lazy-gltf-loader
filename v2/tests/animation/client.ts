import { Bone, InterpolateLinear, LoopOnce, LoopRepeat, PropertyBinding, REVISION, Skeleton, type KeyframeTrack, type Object3D, type SkinnedMesh } from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { capture, type Subject } from './capture'

interface Animation { channels: { target: { node?: number } }[]; samplers: { interpolation?: string }[] }
type Json = { animations?: Animation[] }

/** Deliberate candidate defects. `none`, `negate` and `byId` are correct and must pass. */
const faults = {
  none() {},
  negate: each(track => { if (track.ValueTypeName === 'quaternion') track.values = track.values.map(v => -v) }),
  /** Bind each channel to its node's unique ID instead of a name. One track per channel only. */
  byId({ clip, nodes }: Subject, { channels }: Animation) {
    clip.tracks.forEach((track, i) => {
      track.name = `${nodes.get(channels[i].target.node!)!.uuid}.${PropertyBinding.parseTrackName(track.name).propertyName}`
    })
  },
  drop({ clip }: Subject) { clip.tracks.shift() },
  duplicate({ clip }: Subject) { clip.tracks.push(clip.tracks[0].clone()) },
  late({ clip }: Subject) {
    for (const track of clip.tracks) track.scale(1.01)
    clip.resetDuration()
  },
  /** Keep the vertices of each spline and play them linearly. */
  linear({ clip }: Subject, { samplers }: Animation) {
    const cubic = samplers.some(s => s.interpolation === 'CUBICSPLINE')
    clip.tracks = clip.tracks.map(({ constructor, name, times, values }) => {
      const size = values.length / times.length
      const kept = cubic ? values.filter((_, i) => Math.floor(i % size / (size / 3)) === 1) : values
      return new (constructor as typeof KeyframeTrack)(name, times, kept, InterpolateLinear)
    })
  },
  /** Send the last track to another node. */
  retarget({ clip, nodes }: Subject) {
    const track = clip.tracks.at(-1)!, { nodeName, propertyName } = PropertyBinding.parseTrackName(track.name)
    track.name = `${[...nodes.values()].find(n => n.name && n.name !== nodeName)!.name}.${propertyName}`
  },
  /** Resolve by authored name, which is ambiguous, instead of by ID. */
  authoredName({ clip, nodes, root }: Subject) {
    for (const track of clip.tracks) {
      const { nodeName, propertyName } = PropertyBinding.parseTrackName(track.name)
      const name = [...nodes.values()].find(n => n === PropertyBinding.findNode(root, nodeName))?.userData.name as string | undefined
      if (name) track.name = `${PropertyBinding.sanitizeNodeName(name)}.${propertyName}`
    }
  },
  /** Bind the meshes to copies of the joints that the clip does not move. */
  bones({ nodes }: Subject) {
    for (const node of nodes.values()) {
      const { skeleton } = node as SkinnedMesh
      if (skeleton) (node as SkinnedMesh).skeleton = new Skeleton(skeleton.bones.map(b => new Bone().copy(b, false)), skeleton.boneInverses)
    }
  },
  loop() {},
} satisfies Record<string, (subject: Subject, source: Animation) => void>
export type Fault = keyof typeof faults

function each(change: (track: KeyframeTrack) => void) {
  return ({ clip }: Subject) => { clip.tracks.forEach(change) }
}

/** Original node IDs, from the association table that stock GLTFLoader keeps. r187
 * rebuilds that table per scene, so this holds for single-scene documents only. */
function subject({ scene, animations, parser }: GLTF, clip: number): Subject {
  const nodes = new Map<number, Object3D>()
  scene.traverse(o => {
    const id = parser.associations.get(o)?.nodes
    if (id !== undefined) nodes.set(id, o)
  })
  return { root: scene, clip: animations[clip], nodes }
}

const api = {
  revision: REVISION,
  async countClips(url: string) {
    return (await new GLTFLoader().loadAsync(url)).animations.length
  },
  /** A fresh scene and mixer for every call. */
  async play(url: string, clip: number, times: number[], fault?: Fault) {
    const gltf = await new GLTFLoader().loadAsync(url), target = subject(gltf, clip)
    if (fault) {
      target.clip = target.clip.clone() // Stock tracks share accessor arrays.
      faults[fault](target, (gltf.parser.json as Required<Json>).animations[clip])
    }
    return capture(target, times, fault === 'loop' ? LoopRepeat : LoopOnce)
  },
  /** Load an edited document with the stock loader. */
  async edited(url: string, edit: 'static' | 'dangling') {
    const json = await (await fetch(url)).json() as Json
    if (edit === 'static') delete json.animations
    else json.animations![0].channels[0].target.node = 99
    const { scene, animations } = await new GLTFLoader().parseAsync(JSON.stringify(json), url.slice(0, url.lastIndexOf('/') + 1))
    return { children: scene.children.length, clips: animations.length }
  },
}
declare global { interface Window { animation: typeof api } }
window.animation = api
