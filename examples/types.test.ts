import { LazyGLTFLoader, type LazyCfg } from '..'
import type { AnimationClip, Object3D } from 'three'

const loader = new LazyGLTFLoader().setPath('models/')
const options = { exclude: ['Interior'] } as const satisfies LazyCfg
loader.load('scene.gltf', (model) => model.parser.lazyNode('Interior'), options)
loader.parse('{}', '', (model) => model.parser.dispose())
loader.loadAsync('scene.gltf', (event) => console.log(event.loaded))
loader.loadAsync('scene.gltf', options).then(async ({ parser }) => {
  const parent: Object3D | null = parser.getLazyNodeParent('Interior')
  const [part] = await parser.lazyNodes(options.exclude, false)
  parent?.add(part)
  const clips: AnimationClip[] = await parser.lazyAnimations(['open', 'close'])
  // @ts-expect-error A batch requires a list of clip names.
  parser.lazyAnimations('open')
  // @ts-expect-error A name outside the selection can have no registered parent.
  parser.getLazyNodeParent('missing').add(part)
  return clips
})
