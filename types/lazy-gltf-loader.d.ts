import type { AnimationClip, Object3D } from 'three'
import type { GLTF as ThreeGLTF, GLTFLoader, GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js'

/** Options for v1 (Three.js r129). Names refer to the source glTF document. */
export interface LazyCfg {
  onProgress?: (event: ProgressEvent) => void
  /** Load these subtrees first, deferring their siblings. Takes precedence over exclude. */
  include?: readonly string[]
  /** Defer these subtrees while loading their siblings. */
  exclude?: readonly string[]
  /** Defer all immediate children of the named nodes or scenes. */
  childOfNodes?: readonly string[]
}

export interface GLTF extends ThreeGLTF {
  parser: LazyGLTFParser
}

type Progress = (event: ProgressEvent) => void
type OnError = (event: ErrorEvent) => void

export class LazyGLTFLoader extends GLTFLoader {
  load(url: string, onLoad: (gltf: GLTF) => void, options?: LazyCfg | Progress, onError?: OnError): void
  loadAsync(url: string, options?: LazyCfg | Progress): Promise<GLTF>
  parse(
    data: ArrayBuffer | string,
    path: string,
    onLoad: (gltf: GLTF) => void,
    onError?: OnError,
    parser?: typeof GLTFParser,
    options?: LazyCfg,
  ): void
  setDRACOLoader(loader: Parameters<GLTFLoader['setDRACOLoader']>[0]): this
  setKTX2Loader(loader: Parameters<GLTFLoader['setKTX2Loader']>[0]): this
  setMeshoptDecoder(decoder: Parameters<GLTFLoader['setMeshoptDecoder']>[0]): this
  register(plugin: Parameters<GLTFLoader['register']>[0]): this
  unregister(plugin: Parameters<GLTFLoader['unregister']>[0]): this
}

export class LazyGLTFParser extends GLTFParser {
  /** Only selectable nodes have a registered parent. */
  getLazyNodeParent(name: string): Object3D | null
  /** Load a subtree. By default the parser attaches it to its original parent. */
  lazyNode(name: string, autoMount?: boolean): Promise<Object3D>
  /** Return nodes in the supplied order and mount them once all have loaded. */
  lazyNodes(names: readonly string[], autoMount?: boolean): Promise<Object3D[]>
  lazyAnimation(name: string): Promise<AnimationClip>
  lazyAnimations(names: readonly string[]): Promise<AnimationClip[]>
  /** Prevent pending mounts. The application still owns its renderer and resources. */
  dispose(): void
}
