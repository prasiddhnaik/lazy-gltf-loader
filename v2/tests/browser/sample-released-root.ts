import { PropertyBinding, type Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src/experimental'
import { capture } from '../animation/capture'

// Test only. Use stock clips for these TRS fixtures with one track per channel.
// The session supplies live objects, never keyframes or animation data.
export async function sampleReleasedRoot(url: string, optional: string, id: number, index: number, times: number[]) {
  const session = await createOpen(new GLTFLoader())(url, { exclude: [optional] })
  const lookup = () => session.getNodeById(id)
  if (lookup()) throw Error('Deferred target was visible at startup')
  const stock = await new GLTFLoader().loadAsync(url)
  const source = stock.parser.json
  function sample() {
    const nodes = new Map<number, Object3D>()
    for (let i = 0; i < source.nodes.length; i++) {
      const node = session.getNodeById(i)
      if (node) nodes.set(i, node)
    }
    const clip = stock.animations[index].clone()
    clip.tracks.forEach((track, i) => {
      const channel = source.animations[index].channels[i]
      const target = nodes.get(channel.target.node)
      if (!target) throw Error('Unresolved source ID')
      track.name = target.uuid + '.' + PropertyBinding.parseTrackName(track.name).propertyName
    })
    return capture({ root: session.scene, clip, nodes }, times)
  }

  const original = await session.loadNode(optional)
  if (lookup() !== original) throw Error('Wrong initial binding')
  const first = sample()
  session.detach(optional)
  if (lookup()) throw Error('Detached ID remained active')
  await session.loadNode(optional)
  if (lookup() !== original) throw Error('Detach lost identity')
  session.release(optional)
  if (lookup()) throw Error('Released ID remained active')
  const replacement = await session.loadNode(optional)
  if (original === replacement || lookup() !== replacement) throw Error('Stale node after reload')
  const second = sample()
  session.dispose()
  if (lookup()) throw Error('Disposed ID remained active')
  return { first, second }
}
