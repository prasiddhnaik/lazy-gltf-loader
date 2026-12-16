# Animation fixtures

`khronos/` holds unmodified copies of Animation_Node 00–05 and their texture from the
[Khronos glTF Asset Generator](https://github.khronos.org/glTF-Asset-Generator/Output/Positive/Animation_Node/),
taken at commit
[`3d99767e`](https://github.com/KhronosGroup/glTF-Asset-Generator/tree/3d99767e9a67fbfe109f0d298c1e8d909bcac9db/Output/Positive/Animation_Node).
Copyright (c) 2017 Khronos Group, MIT, see `khronos/LICENSE`. Sample images, thumbnails
and validator logs were left out.

`synthetic/` is project-made. Nothing in it is an official asset. Regenerate with
`bun tests/animation/fixtures/generate.ts` from `v2`.

- `names.gltf` has three nodes whose names collide, one unnamed node, one channel without a
  target and one clip that targets a node outside the scene. Its `collision` clip is valid glTF
  that stock r187 plays on the wrong node.
- `rig-shared.gltf` and `rig-separate.gltf` are one document: two meshes on one skeleton and a
  two-primitive morph mesh. The first keeps keyframes in `rig.bin` with the geometry. The
  second moves them to `rig-motion.bin`.
