// Both the browser suite and the local demo exercise the exact codecs
// installed with the pinned Three.js release.
export function extensionFile(path: string) {
  if (/^\/decoders\/(draco|basis)\/[\w-]+\.(js|wasm)$/.test(path)) {
    return Bun.file('node_modules/three/examples/jsm/libs/' +
      path.slice('/decoders/'.length).replace(/^draco\//, 'draco/gltf/'))
  }
  if (/^\/extensions\/fixtures\/(?:[\w-]+\/)*[\w.-]+\.(?:gltf|glb|bin|jpg|png|ktx2|drc)$/.test(path))
    return Bun.file('tests' + path)
}
