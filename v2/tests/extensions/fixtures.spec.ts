import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { NodeIO, type Document } from '@gltf-transform/core'
import { EXTMeshoptCompression, KHRDracoMeshCompression, KHRTextureBasisu } from '@gltf-transform/extensions'
import { MeshoptDecoder } from 'meshoptimizer/decoder'
import manifest from './resources.json' with { type: 'json' }
import { variants } from './support'

// The package has no types.
const { createDecoderModule } = createRequire(import.meta.url)('draco3dgltf')

/** Triangle corners in drawing order, sorted because encoders may reorder them. */
const corners = (document: Document, node: string) => {
  const [primitive] = document.getRoot().listNodes().find(n => n.getName() === node)!.getMesh()!.listPrimitives()
  const attributes = ['POSITION', 'NORMAL', 'TEXCOORD_0'].map(name => primitive.getAttribute(name)!)
  return [...primitive.getIndices()!.getArray()!]
    .map(i => attributes.flatMap(a => a.getElement(i, [])).map(n => (Math.round(n * 1000) / 1000 + 0).toFixed(3)).join(' ')).sort()
}

for (const name of variants) test(`${name} files hold genuine compressed data for the source vehicle`, async () => {
  const folder = join(import.meta.dirname, 'fixtures', name), variant = manifest.variants[name]
  const json = JSON.parse(await readFile(join(folder, 'vehicle.gltf'), 'utf8'))
  expect(json.extensionsRequired).toEqual(variant.extensions)
  const uris = [...json.buffers, ...json.images].map((r: { uri?: string }) => r.uri).filter(Boolean)
  expect(uris.sort()).toEqual(variant.resources.map(r => r.uri).sort())
  for (const { uri, sha256, encoding, bytes, rawBytes } of variant.resources) {
    const data = await readFile(join(folder, uri))
    expect(createHash('sha256').update(data).digest('hex'), uri).toBe(sha256)
    if (encoding === 'none') continue
    expect(bytes, `${uri} is smaller than its raw data`).toBeLessThan(rawBytes)
    if (encoding.startsWith('KHR_draco')) expect(data.toString('latin1', 0, 5)).toBe('DRACO')
    if (encoding.startsWith('KHR_texture')) expect(data.toString('latin1', 1, 7)).toBe('KTX 20')
  }

  // Decode with the encoders' own decoders. Three is not involved.
  const io = new NodeIO().registerExtensions([KHRDracoMeshCompression, EXTMeshoptCompression, KHRTextureBasisu])
    .registerDependencies({ 'draco3d.decoder': await createDecoderModule(), 'meshopt.decoder': MeshoptDecoder })
  const source = await io.read(join(import.meta.dirname, '../fixtures/vehicle/vehicle.gltf'))
  const decoded = await io.read(join(folder, 'vehicle.gltf'))
  for (const node of ['Body', 'Interior', 'Seat']) expect(corners(decoded, node), node).toEqual(corners(source, node))
})
