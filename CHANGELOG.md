# Changelog

## Unreleased · English demos and v1 maintenance

The root package still targets Three.js r129. These fixes are in this fork. The published v1.0.2 package and the historical benchmark records are unchanged.

- Retry a failed binary or texture request in the same parser. Concurrent callers share the retry, and successful resources stay cached.
- Keep node names stable on retry. Look up scenes, nodes and clips separately, including names such as `constructor`.
- Accept read-only configuration objects, honor sibling `include` precedence and reuse clips requested concurrently.
- Prevent late mounts after disposal and propagate failed plugin callbacks to the caller.
- Correct the TypeScript signatures for optional parents, batch animations and the four-argument parser call.
- Rebuild the CommonJS, ESM and UMD distributions with Rollup 4. Refresh the pnpm lockfile and move demo tooling out of runtime dependencies.
- Replace the old GIF with [the v2 Fox loading sequence](demo.gif). Refresh both [r129 demos](examples) with English controls, responsive views and a local texture comparison.

## Experimental v2 · Three.js 0.187.0

The [v2 package](v2) has its own entry point, dependency lock and [migration guide](v2/migration.html). It remains experimental and installs from a locally built archive.

- **Scenes** — Load selected subtrees, remount detached objects and release resources when their last owner leaves. [Static loading](v2/results/stage-1.html) · [Resource lifetime](v2/results/stage-2.html)
- **Benchmarks** — Compare eager loading, deferred branches and separately exported assets. [Recorded runs](v2/results/stage-2.5/index.html)
- **Animation** — Request whole clips by name or index, bind tracks to live objects and reload them after a target changes. [Clip tests](v2/results/stage-3/index.html) · [Validation](v2/results/stage-3.5/index.html)
- **Compression and compatibility** — Exercise Draco, Meshopt and KTX2 assets, check packed consumers and refuse incompatible Three.js copies before starting a download. [Compression](v2/results/stage-4/index.html) · [Character and endurance checks](v2/results/stage-4.5/index.html)

## Original releases

### [1.0.2](https://github.com/deepkolos/lazy-gltf-loader/compare/v1.0.1...v1.0.2) (2021-06-25)


#### Bug Fixes

* args onProgress ([7f20004](https://github.com/deepkolos/lazy-gltf-loader/commit/7f200044844ca241c9a0a5dd641fe7aa19a4e090))



### [1.0.1](https://github.com/deepkolos/lazy-gltf-loader/compare/90d6f5041d4b7d86cac300364ea3fdab3c18e006...v1.0.1) (2021-06-23)


#### Bug Fixes

* GLTFLoader.parse API call ([ab86b80](https://github.com/deepkolos/lazy-gltf-loader/commit/ab86b809eab74bbeec4f4a3e0552659db0dee135))
* lazyNodes mount occasion & types add comments ([15dde2a](https://github.com/deepkolos/lazy-gltf-loader/commit/15dde2a5fdfff26f1416ce791536de7f81962292))


#### Features

* add types ([90d6f50](https://github.com/deepkolos/lazy-gltf-loader/commit/90d6f5041d4b7d86cac300364ea3fdab3c18e006))
* texture merge and add gltf-tc example ([0ea6308](https://github.com/deepkolos/lazy-gltf-loader/commit/0ea6308b6ce7f2f84c91a29764a937482401d6d5))
