import { MeshStandardMaterial, SkinnedMesh } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src/experimental'
import { models } from './models'

// Fault after decoding so every failed or abandoned read has a real bitmap,
// skin, material and geometry. Keep the same session open across GC passes.
export async function abandoned() {
  const refs = new Map<string, WeakRef<object>[]>()
  let count = 0, closed = 0, fault: 'fail' | 'abort' | 'retry' = 'fail'
  let cancel: AbortController | undefined
  const loader = new GLTFLoader().register(parser => {
    const load = parser.loadNode.bind(parser)
    parser.loadNode = async id => {
      const root = await load(id)
      if (id === 1) {
        const mesh = root as SkinnedMesh
        const map = (mesh.material as MeshStandardMaterial).map!
        if (!mesh.isSkinnedMesh || !(map.image as ImageBitmap).width) throw Error('Stale mesh')
        for (const [name, value] of Object.entries({ mesh, skeleton: mesh.skeleton, geometry: mesh.geometry,
          material: mesh.material, texture: map, bitmap: map.image as ImageBitmap })) {
          const key = fault + '.' + name
          const values = refs.get(key) ?? []
          values.push(new WeakRef(value))
          refs.set(key, values)
        }
        if (fault === 'fail') throw Error('Injected after decoding')
        if (fault === 'abort') cancel!.abort()
      }
      return root
    }
    return { name: 'AbandonDecodedNode' }
  })
  const session = await createOpen(loader)(models[0].url,{exclude:['fox']})
  return {
    async run(n: number) {
      for (let i=0; i<n; i++) {
        fault = count % 2 ? 'abort' : 'fail'
        cancel = new AbortController()
        const reason = await session.loadNode('fox',{signal:cancel.signal}).then(()=>'mounted',
          e => e.name === 'AbortError' ? e.name : e.message)
        // The controller's DOMException stack holds the parser that called
        // abort(). Drop the harness's reference before looking for leaks.
        cancel = undefined
        if (reason !== (fault === 'fail' ? 'Injected after decoding' : 'AbortError')) throw Error(reason)
        // Let the aborted parser finish before checking what it left.
        await new Promise(resolve => setTimeout(resolve,0))
        const bitmap = refs.get(fault + '.bitmap')!.at(-1)!.deref() as ImageBitmap | undefined
        if (bitmap?.width) throw Error('Abandoned bitmap still open')
        if (session.getNodeById(1)) throw Error('Late mount')
        fault = 'retry'
        const mesh = await session.loadNode('fox') as SkinnedMesh
        if (!mesh.skeleton.bones.every(b => session.scene.getObjectByProperty('uuid',b.uuid) === b))
          throw Error('Stale skeleton')
        session.release('fox')
        if (((mesh.material as MeshStandardMaterial).map!.image as ImageBitmap).width) throw Error('Live bitmap')
        closed++
        count++
      }
    },
    inspect() {
      const refsByKind = Object.fromEntries([...refs].map(([name, values]) =>
        [name, { sampled: values.length, live: values.filter(v=>v.deref()).length }]))
      return { count, closed, refsByKind }
    },
    close: () => session.dispose(),
  }
}
