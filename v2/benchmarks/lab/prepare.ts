import { createHash } from 'node:crypto'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { NodeIO, Logger } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { prune, unpartition } from '@gltf-transform/functions'
import { assets, revision } from './sources.json'
import { models, directory } from './models'

const source = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/' + revision + '/Models/'
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
// The dashboard and runner share artifacts. Never truncate an identical file
// that another session might be reading. Replace changed files atomically.
async function save(path: string, data: Uint8Array | string) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const current = Bun.file(path)
  if (await current.exists() && current.size === bytes.length && digest(await current.bytes()) === digest(bytes)) return
  const temporary = path + '.' + crypto.randomUUID()
  await Bun.write(temporary, bytes)
  await rename(temporary, path)
}
async function download([name, file, hash]: string[]) {
  const target = Bun.file(join(directory, name, file))
  const check = (bytes: Uint8Array) =>
    createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') === hash
  if (await target.exists() && check(await target.bytes())) return
  const response = await fetch(source + name + '/glTF/' + file)
  if (!response.ok) throw Error(file + ' ' + response.status)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!check(bytes)) throw Error('Git blob checksum mismatch for ' + file)
  await save(join(directory, name, file), bytes)
}

// Hand-authored cuts for these four fixtures. Prune each independent file so
// the base cannot fetch or decode the detail. Preserve the ancestor transforms.
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
async function split(file: string, optional: string, detail: boolean) {
  const doc = await io.read(file)
  doc.setLogger(new Logger(Logger.Verbosity.ERROR))
  const branch = doc.getRoot().listNodes().find(node => node.getName() === optional)
  if (!branch) throw Error('Missing cut ' + optional)
  const optionalNodes = new Set([branch])
  branch.traverse(node => optionalNodes.add(node))
  for (const node of doc.getRoot().listNodes())
    if (optionalNodes.has(node) !== detail) node.setMesh(null)
  await doc.transform(prune({ keepAttributes: true, keepIndices: true, keepSolidTextures: true }), unpartition())
  return io.writeBinary(doc)
}

export async function prepare() {
  for (let i = 0; i < assets.length; i += 4) await Promise.all(assets.slice(i, i + 4).map(download))
  const files: Record<string, { size: number; sha256: string }> = {}
  for (const model of models) {
    const folder = join(directory, model.id)
    const original = model.id === 'vehicle' ? 'tests/fixtures/vehicle' : folder
    const doc = await Bun.file(join(original, model.id + '.gltf')).json()
    if (model.id === 'CesiumMilkTruck') {
      // Static test. Give both wheel sets a common, transform-free parent.
      delete doc.animations
      const body = doc.nodes.find((n: { name: string }) => n.name === 'Cesium_Milk_Truck')
      body.children = [doc.nodes.push({ name: model.optional, children: body.children }) - 1]
    }
    if (model.id === 'ToyCar') {
      // The eight authored views are not part of the visible geometry.
      doc.nodes = doc.nodes.filter((node: { camera?: number }) => node.camera === undefined)
      doc.scenes[0].nodes = [0, 1, 2]
      delete doc.cameras
    }
    const shared = join(folder, 'scene.gltf')
    await save(shared, JSON.stringify(doc))
    for (const { uri } of [...doc.buffers, ...(doc.images ?? [])]) {
      if (original !== folder) await save(join(folder, uri), await Bun.file(join(original, uri)).bytes())
    }
    for (const detail of [false, true])
      await save(join(folder, detail ? 'detail.glb' : 'base.glb'), await split(shared, model.optional, detail))
    for (const file of ['scene.gltf', 'base.glb', 'detail.glb', ...[...doc.buffers, ...doc.images].map(x => x.uri)]) {
      const bytes = await Bun.file(join(folder, file)).bytes()
      files[model.id + '/' + file] = { size: bytes.length, sha256: digest(bytes) }
    }
  }
  await save(join(directory, 'hashes.json'), JSON.stringify(files, null, 2) + '\n')
}
if (import.meta.main) await prepare()
