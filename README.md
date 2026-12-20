# Lazy GLTF Loader

**Load glTF models and animations on demand in Three.js.** Show the first scene, fetch individual parts or clips when needed, and release them when they leave the scene.

**v2 is experimental.** It is tested with Three.js `0.187.0` (r187) and ships as an ESM package. The original r129 loader is still available in [v1](#legacy-v1).

**[Open the live demo](https://prasiddhnaik.github.io/lazy-gltf-loader/)** · [Case study](https://prasiddhnaik.github.io/lazy-gltf-loader/case-study.html) · [Run the full dashboard](#try-the-demo) · [Use it in your app](#use-it-in-your-app) · [API](#session-api) · [Validation](#validation)

![Three stages of loading Fox. Open reads the rig, loadNode adds the textured fox, and loadClip supplies the Run animation.](docs/fox-loading.webp)

The diagram starts with the 24 joints that `open()` reads from `fox.gltf`. `loadNode('fox')` adds the mesh and texture. `loadClip('Run')` fetches just **6,976 bytes** of motion data. Walk and Survey stay on the server. [Watch the loading sequence](demo.gif).

## Try the demo

The [live demo](https://prasiddhnaik.github.io/lazy-gltf-loader/) loads Fox in stages and counts the bytes that stay on the server. For the full benchmark dashboard, install [Bun](https://bun.sh/) and run these commands in a terminal.

```sh
git clone https://github.com/prasiddhnaik/lazy-gltf-loader.git
cd lazy-gltf-loader/v2
bun install --frozen-lockfile
bun run characters:prepare
bun run dashboard
```

Open the local URL printed in the terminal. The first run downloads and verifies pinned Khronos sample assets.

- **Live comparison** compares stock `GLTFLoader`, v2 and manually split GLB files. Drop in your own model and its external files to test them locally.
- **Animations** lets you select a clip, play it and scrub the timeline.
- **Compression** shows when Draco, Meshopt and KTX2 resources load.
- **Endurance** lets you repeat load, detach, remount and release cycles. Choose **Fox** to try the model above.

Use **Recorded runs** for controlled cold and warm cache measurements. The live demo runs under your browser’s current conditions.

## Use it in your app

v2 is not on npm. Install it from the [GitHub release](https://github.com/prasiddhnaik/lazy-gltf-loader/releases). The unscoped `lazy-gltf-loader` on npm is the original r129 version.

```sh
bun add three@0.187.0 https://github.com/prasiddhnaik/lazy-gltf-loader/releases/download/v2.0.0-experimental.2/prasiddhnaik-lazy-gltf-loader-2.0.0-experimental.2.tgz
bun add --dev @types/three@0.187.0  # TypeScript apps
```

Installing runs no scripts, and the package has no runtime dependencies besides `three`. Three.js r187 is the tested version. Older revisions are refused before any request. Newer revisions log one warning per page and are untested.

### Load an optional part

Copy the [vehicle fixture](v2/tests/fixtures/vehicle) to your app’s public `/vehicle/` directory. Keep the relative paths intact. In an existing Three.js scene, open the model with its interior excluded.

```ts
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '@prasiddhnaik/lazy-gltf-loader'

const open = createOpen(new GLTFLoader())
const car = await open('/vehicle/vehicle.gltf', { exclude: ['Interior'] })
scene.add(car.scene)

// Call this when the user opens the door.
async function showInterior() {
  await car.loadNode('Interior')
}
```

Use `car.detach('Interior')` to hide it and keep the same objects ready for a quick return. Use `car.release('Interior')` to free resources that no other part needs. Both paths use `showInterior()` to bring it back.

When the car leaves the application, call `car.scene.removeFromParent()` and `car.dispose()`.

### Play one animation

For the Fox example, serve the generated `v2/output/characters/fox/` directory at `/fox/`. Serve the two `basis_transcoder` files from `node_modules/three/examples/jsm/libs/basis/` at `/basis/`. This example assumes your app already has a WebGL `renderer` and a `scene`.

```ts
import { AnimationMixer } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createOpen } from '@prasiddhnaik/lazy-gltf-loader'

const basis = new KTX2Loader().setTranscoderPath('/basis/').detectSupport(renderer)
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(basis)
const fox = await createOpen(loader)('/fox/fox.gltf', { exclude: ['fox'] })
scene.add(fox.scene)

await fox.loadNode('fox')
const run = await fox.loadClip('Run')
const mixer = new AnimationMixer(fox.scene)
mixer.clipAction(run).play()

// In your render loop, call mixer.update(deltaSeconds) before drawing.
```

The app owns the mixer and decoders. When finished, stop the actions, uncache the mixer root, remove the scene and dispose the session. Dispose the decoder once all sessions using it have finished.

## Session API

| Method | What it does |
| --- | --- |
| `loadNode(name, options?)` | Mounts a deferred subtree at its original parent. Concurrent callers share the work. |
| `detach(name)` | Unmounts an optional root and keeps its resources for reuse. |
| `release(name)` | Drops the optional root and its unshared resources. A reload creates fresh objects. |
| `getNodeById(index)` | Looks up a mounted object by its original glTF node index without downloading anything. |
| `loadClip(nameOrIndex)` | Builds one clip and binds its tracks to the current objects. |
| `loadClips(selectors?)` | Loads clips in the requested order. Omitting the list loads all clips. |
| `releaseClip(nameOrIndex)` | Drops the session’s reference to a clip. Stop and uncache its mixer actions separately. |
| `getClipStats()` | Reports cached clips, pending builds and retained clip buffers. |
| `dispose()` | Closes the session and frees its owned resources. |

Pass an `AbortSignal` as `{ signal }` to cancel a pending load. Cancelling one caller leaves other callers on the same request.

Use exact glTF node names in `exclude`. Pass `[]` to load every node immediately while keeping clips on demand. If a clip needs an unmounted target, `loadClip()` rejects with `UNRESOLVED_TARGET`. Mount the branch and retry. Reacquire clips after replacing their targets.

### When does this save a download?

A loader can skip a file only if nothing in the initial scene needs it. If the car body and interior share one binary, opening the car still fetches that entire binary. Export optional meshes, textures and motion data into separate files to defer their transfer.

v2 supports one scene in an external `.gltf` document. The lazy loader does not accept GLB or embedded binary buffers. Configure the matching decoders on your `GLTFLoader` for compressed assets. See the [migration guide](v2/migration.html) for setup, cleanup and unsupported cases.

Like stock `GLTFLoader`, the loader fetches the resource URIs written in the model, using your loader's `requestHeader` and `withCredentials` settings. Don't set auth headers or credentials on a loader that opens models you don't trust.

## Validation

From `v2/`, run **`bun run hardening`** with Bun, Node.js and tar installed. It runs the existing suites, builds the package, installs it in a clean consumer and checks character playback and Three.js compatibility.

Separate hardware runs completed 8,000 lifecycle cycles on Apple M3 Metal in Chrome and Brave. The tests recovered from 2,000 injected failures and 2,000 cancellations. Native Safari and physical GPU memory remain unverified.

Open the HTML reports locally after cloning, or use the dashboard’s report links.

[Scene benchmarks](v2/results/stage-2.5/index.html) · [Animation](v2/results/stage-3/index.html) · [Compression](v2/results/stage-4/index.html) · [Character and memory tests](v2/results/stage-4.5/index.html) · [Raw results](v2/results/stage-4.5)

## Legacy v1

This fork builds on [DeepKolos’s Lazy GLTF Loader](https://github.com/deepkolos/lazy-gltf-loader). The root package, [examples](examples) and [type declarations](types/lazy-gltf-loader.d.ts) retain the Three.js r129 API. This fork fixes retry and cleanup behavior in its local v1 build. Older measurements describe the original version. See the [changelog](CHANGELOG.md) and [original guide and Blender notes](https://github.com/prasiddhnaik/lazy-gltf-loader/blob/7f5c7b12427b8271d2d6847e31a0a70a2868b709/README.md).

Run the legacy demo from the repository root with Bun, Node.js 22.13 or later and pnpm 11. The root lockfile is separate from v2’s Bun lockfile.

```sh
pnpm install --frozen-lockfile
pnpm run check:legacy
pnpm run example
```

Open the printed address to load objects individually, switch between sets or compare texture sharing. The server binds to loopback and serves only the demo files. Use `pnpm run test` from the root to run the browser regressions alongside the v2 tests.

## Credits

v2 is maintained by [Prasiddh Naik](https://github.com/prasiddhnaik).

The illustration and animation use [Fox](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/Fox) by [PixelMannen](https://opengameart.org/content/fox-and-shiba), [tomkranis](https://sketchfab.com/3d-models/low-poly-fox-by-pixelmannen-animated-371dea88d7e04a76af5763f2a36866bc), [Asobo Studio and scurest](https://github.com/KhronosGroup/glTF-Sample-Models/pull/150#issuecomment-406300118), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). We split and compressed the model, rendered the poses and running animation, and added the joint diagram.
