# Lazy GLTF Loader v2

Local experimental ESM package for Three.js **0.187.0**. Use a configured Three.js loader to open a single external glTF scene, defer branches and build animation clips on demand. The original r129 package remains separate.

```ts
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '@prasiddhnaik/lazy-gltf-loader'

const session = await createOpen(new GLTFLoader())('/vehicle/vehicle.gltf', {
  exclude: ['Interior'],
})
scene.add(session.scene)
await session.loadNode('Interior')
session.detach('Interior')
await session.loadNode('Interior')
session.release('Interior')
session.scene.removeFromParent()
session.dispose()
```

Use `loadClip(nameOrIndex)` or `loadClips(selectors)` with an application-owned mixer. Mount every required target first. After releasing a branch, reacquire its clips so the tracks target the new objects. A shared binary can be fetched at startup even if some clips are never used.

For migration, decoder configuration, unsupported cases and cleanup, open [the migration guide](migration.html). Install the archive with Bun and a single copy of Three.js r187. TypeScript consumers also need `@types/three@0.187.0`. Newer revisions warn once and are untested.

In the repository, run `bun run test` at the root for the complete automated check. Run `bun run package:local` in `v2` to generate the local archive in `output`.
