# lazy-gltf-loader

Load the parts of a glTF scene people actually look at. A thin layer over Three.js `GLTFLoader`: open the scene graph first, then fetch meshes and animation clips one at a time, when your app asks for them.

**[Live demo](https://prasiddhnaik.github.io/lazy-gltf-loader/)** · [Case study](https://prasiddhnaik.github.io/lazy-gltf-loader/case-study.html) · [Source](https://github.com/prasiddhnaik/lazy-gltf-loader)

> **Experimental.** Tested with Three.js r187. Older revisions are refused; newer ones log one warning and are untested.

```sh
bun add three@0.187.0 https://github.com/prasiddhnaik/lazy-gltf-loader/releases/download/v2.0.0-experimental.2/prasiddhnaik-lazy-gltf-loader-2.0.0-experimental.2.tgz
```

It installs from the [GitHub release](https://github.com/prasiddhnaik/lazy-gltf-loader/releases), not npm, and works the same with npm or pnpm. Installing runs no scripts, and `three` is the only dependency (a peer). TypeScript apps also need `@types/three@0.187.0`.

## Use it

```ts
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '@prasiddhnaik/lazy-gltf-loader'

const open = createOpen(new GLTFLoader())
const car = await open('/vehicle/vehicle.gltf', { exclude: ['Interior'] })
scene.add(car.scene)

await car.loadNode('Interior') // fetch and mount it when someone opens the door
car.detach('Interior')         // hide it, keep it ready
car.release('Interior')        // free what no other part needs

car.scene.removeFromParent()
car.dispose()
```

`loadClip(name)` and `loadClips(names)` build animation clips on demand for your own `AnimationMixer`. Mount every node a clip targets before loading it. After releasing a branch, load its clips again so the tracks point at the new objects.

## Limits

- External `.gltf` files only: no GLB and no embedded buffers. One scene per file.
- Small models show no clear gain, and hand-split files can match or beat it.
- Parts that share a binary with the first visible mesh download with it.
- Like stock `GLTFLoader`, it fetches the resource URLs written in the model with your loader's `requestHeader` and `withCredentials`. Don't put credentials on a loader that opens untrusted models.

Setup with Draco, Meshopt and KTX2, cleanup and every unsupported case are in the [migration guide](https://prasiddhnaik.github.io/lazy-gltf-loader/migration.html). Found a problem? [Open an issue](https://github.com/prasiddhnaik/lazy-gltf-loader/issues).

MIT licence. Built on [deepkolos/lazy-gltf-loader](https://github.com/deepkolos/lazy-gltf-loader).
