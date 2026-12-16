/** output/characters/manifest.json, written by prepare.mjs. */
export interface CharacterManifest {
  schema: 1
  /** Pinned Khronos glTF-Sample-Assets commit. */
  revision: string
  encoders: Record<string, string>
  models: Record<'fox' | 'brainstem', Character>
}

export interface Character {
  /** Served as /characters/<model>/<model>.gltf from output/characters/. */
  url: string
  /** Uncompressed Khronos source, served from output/validation/. */
  original: { url: string; bytes: number; files: Record<string, string> }
  /** The only edits to existing definitions, besides buffer storage. */
  names: { node: number; name: string }[]
  decoders: ('meshopt' | 'ktx2')[]
  /** Valid exclude choices. Pick one. They can overlap. */
  optional: {
    name: string
    node: number
    /** initial: bones stay mounted and clips play without the mesh.
     * subtree: bones travel with the root, so clips need it mounted. */
    joints: 'initial' | 'subtree'
    files: string[]
  }[]
  /** One delayed file per clip. An unnamed clip uses the loader's name. */
  clips: { index: number; name: string; file: string; duration: number; channels: number; keyframes: number }[]
  counts: Record<'nodes' | 'joints' | 'primitives' | 'vertices' | 'triangles' | 'materials' | 'accessors', number>
  files: Record<string, {
    role: 'document' | 'geometry' | 'motion' | 'texture'
    encoding: string
    bytes: number
    /** Decoded accessor bytes, or RGBA8 bytes of the base level. */
    rawBytes?: number
    sha256: string
  }>
}
