import { expect, test } from 'bun:test'
import { blocked, isSample, type Model } from '../contract'
import { toCSV } from '../export'
import { fromInput, inspect, inspectHalf, normalize, open, type Entry } from '../files'
import { bytes, change, groupBy, summarize } from '../stats'
import { fakeSample } from './double'

const vehicle = `${import.meta.dir}/../../../tests/fixtures/vehicle/`
const read = async (name: string, path = name): Promise<Entry> =>
  ({ path, file: new File([await Bun.file(vehicle + name).arrayBuffer()], name) })
const gltf = (json: object, path = 'a.gltf'): Entry =>
  ({ path, file: new File([JSON.stringify({ asset: { version: '2.0' }, ...json })], path) })
const entry = (path: string): Entry => ({ path, file: new File([path], path) })

test('summaries use the middle pair and nearest-rank p95', () => {
  expect(summarize([])).toBeUndefined()
  expect(summarize([4, 1, 3, 2])).toEqual({ n: 4, median: 2.5, p95: 4, min: 1, max: 4 })
  expect(summarize(Array.from({ length: 100 }, (_, i) => i + 1))).toEqual({ n: 100, median: 50.5, p95: 95, min: 1, max: 100 })
  expect(summarize([10, 9, 100])?.median).toBe(10)
})

test('formatting and change never invent a ratio', () => {
  expect([bytes(0), bytes(999), bytes(356_797), bytes(4e6)]).toEqual(['0 B', '999 B', '356.8 kB', '4 MB'])
  expect([change(50, 100), change(150, 100), change(100, 100), change(5, 0)]).toEqual(['−50%', '+50%', 'same as stock', undefined])
})

test('grouping keeps separators inside values apart', () => {
  expect(groupBy([['a,b', 'c'], ['a', 'b,c'], ['a', 'b,c']], item => item).map(group => group.length)).toEqual([1, 2])
})

test('incomplete samples are refused', () => {
  const sample = fakeSample('m', 'lazy')
  expect(isSample(sample)).toBe(true)
  expect(isSample({ ...sample, activationMs: null })).toBe(true)
  for (const bad of [{ initialMs: undefined }, { fps: NaN }, { mode: 'eager' }, { frameMs: [1, null] }, { activationMs: undefined }]) {
    expect(isSample({ ...sample, ...bad })).toBe(false)
  }
})

test('loaders are offered only for inputs they can run', () => {
  const model: Model = { id: 'm', label: 'm', url: '/m.gltf', optional: '' }
  expect([blocked(model, 'stock'), !!blocked(model, 'lazy'), !!blocked(model, 'split')]).toEqual([undefined, true, true])
  expect(blocked({ ...model, optional: 'Part' }, 'lazy')).toBeUndefined()
  expect(blocked({ ...model, url: '/m.glb', optional: 'Part' }, 'lazy')).toContain('.gltf')
  const pair = { ...model, url: '', base: 'b', detail: 'd' }
  expect([!!blocked(pair, 'stock'), blocked(pair, 'split')]).toEqual([true, undefined])
})

test('CSV keeps raw fields, quotes text and defuses formulas', () => {
  const csv = toCSV([
    { ...fakeSample('=HYPERLINK("x")', 'stock'), activationMs: null, frameMs: [1, 2] },
    { ...fakeSample('b', 'lazy'), ...{ phase: 'warm', detail: { a: 1 } } },
  ])
  const [header, first, second] = csv.split('\r\n')
  expect(header).toEndWith('frameMs,phase,detail')
  expect(first).toStartWith(`"'=HYPERLINK(""x"")",stock`)
  expect(first).toEndWith('"[1,2]",,')
  expect(first).toContain(',200,,300000,')
  expect(second).toEndWith('warm,"{""a"":1}"')
})

test('paths normalize without hiding a parent folder', () => {
  expect(['./a//b.png', 'x/../b.png', '../t/b.png', 'a\\b.png'].map(normalize)).toEqual(['a/b.png', 'b.png', '../t/b.png', 'a/b.png'])
})

test('a folder resolves sidecars and lists usable parts', async () => {
  const entries = await Promise.all(['vehicle.gltf', 'body.bin', 'interior.bin', 'interior.png'].map(name => read(name, `car/${name}`)))
  const source = await inspect(entries[0], entries)
  expect([...source.sidecars.keys()].sort()).toEqual(['body.bin', 'interior.bin', 'interior.png'])
  // The root holds every mesh, so leaving it out would leave nothing to show first.
  expect(source.parts).toContain('Interior')
  expect(source.parts).toContain('Body')
  expect(source.parts).not.toContain('Vehicle')
})

test('missing, remote and ambiguous sidecars are explained', async () => {
  const main = gltf({ buffers: [{ uri: 'a.bin' }], images: [{ uri: 'data:image/png;base64,AA' }, { uri: 'tex/b%20c.png' }] })
  await expect(inspect(main, [main])).rejects.toThrow('a.bin, tex/b c.png')
  const remote = gltf({ images: [{ uri: 'https://example.com/a.png' }] })
  await expect(inspect(remote, [remote])).rejects.toThrow('Only files you select')
  const twice = gltf({ images: [{ uri: 'l/a.png' }, { uri: 'r/a.png' }] })
  await expect(inspect(twice, [twice, entry('a.png')])).rejects.toThrow('l/a.png, r/a.png')
})

test('loose, encoded and parent-folder sidecars resolve', async () => {
  const main = gltf({ images: [{ uri: 'tex/b%20c.png' }] })
  const loose = await inspect(main, [main, entry('b c.png')])
  expect([...loose.sidecars.keys()]).toEqual(['tex/b c.png', 'tex/b%20c.png'])
  const nested = gltf({ images: [{ uri: '../t/a.png' }] }, 'root/models/a.gltf')
  expect([...(await inspect(nested, [nested, entry('root/t/a.png')])).sidecars.keys()]).toEqual(['../t/a.png'])
})

test('parts need a unique name and a mesh, and cycles end', async () => {
  const main = gltf({
    scenes: [{ nodes: [0, 1, 2, 3, 4] }],
    nodes: [{ name: 'A', mesh: 0 }, { name: 'Twin', mesh: 0 }, { name: 'Twin', mesh: 0 }, { name: 'Empty' }, { name: 'Loop', mesh: 0, children: [4] }, { name: 'Unused', mesh: 0 }],
  })
  expect((await inspect(main, [main])).parts).toEqual(['A', 'Loop'])
})

test('broken files are refused by name', async () => {
  const bad = (text: string, path: string): Entry => ({ path, file: new File([text], path) })
  await expect(inspect(bad('{', 'x.gltf'), [])).rejects.toThrow('x.gltf doesn’t contain valid JSON')
  await expect(inspect(bad('null', 'x.gltf'), [])).rejects.toThrow('isn’t a glTF 2.0')
  await expect(inspect(bad('{"asset":{"version":"1.0"}}', 'x.gltf'), [])).rejects.toThrow('isn’t a glTF 2.0')
  await expect(inspect(bad('short', 'x.glb'), [])).rejects.toThrow('isn’t a GLB')
  const glb = await read('vehicle.glb')
  await expect(inspect({ path: 'cut.glb', file: new File([glb.file.slice(0, 200)], 'cut.glb') }, [])).rejects.toThrow('incomplete')
})

test('a GLB runs alone and can be half of a pair', async () => {
  const glb = await read('vehicle.glb'), source = await inspect(glb, [glb])
  expect([source.kind, source.parts, source.sidecars.size]).toEqual(['glb', [], 0])
  expect(await inspectHalf(glb.file)).toBe(glb.file)
})

test('every object URL is revoked once, and files are shared', async () => {
  const made: string[] = [], revoked: string[] = []
  const { createObjectURL, revokeObjectURL } = URL
  URL.createObjectURL = () => { made.push(`blob:${made.length}`); return made.at(-1)! }
  URL.revokeObjectURL = url => { revoked.push(url) }
  try {
    const main = gltf({ images: [{ uri: 'b%20c.png' }] })
    const source = await inspect(main, [main, entry('b c.png')])
    const half = entry('h.glb').file
    const { model, close } = open({ source, optional: 'P', swap: true, base: half, detail: half }, 'local-1', 'L')
    expect(model.resources!['b c.png']).toBe(model.resources!['b%20c.png'])
    expect(made.length).toBe(4)
    expect([model.url, model.base, model.detail, model.resources!['b c.png']].sort()).toEqual([...made].sort())
    close()
    close()
    expect(revoked.sort()).toEqual([...made].sort())
  } finally {
    Object.assign(URL, { createObjectURL, revokeObjectURL })
  }
})

test('input files use their folder path when there is one', () => {
  const file = new File([], 'a.gltf')
  Object.defineProperty(file, 'webkitRelativePath', { value: 'dir/a.gltf' })
  expect(fromInput([file, new File([], 'b.bin')]).map(item => item.path)).toEqual(['dir/a.gltf', 'b.bin'])
})

test('unsupported uploads explain their limits before a trial starts', async () => {
  const nodes = [{ name: 'Body', mesh: 0 }, { name: 'Detail', mesh: 1 }]
  const document = { scenes: [{ nodes: [0, 1] }], nodes }
  for (const edit of [{ scenes: [...document.scenes, { nodes: [] }] }, { animations: [{}] },
    { nodes: [{ ...nodes[0], skin: 0 }, nodes[1]] }]) {
    const source = await inspect(gltf({ ...document, ...edit }), [])
    expect(source.parts).toEqual([])
    expect(source.restriction).toBeTruthy()
  }
  for (const ext of ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu']) {
    await expect(inspect(gltf({ ...document, extensionsRequired: [ext] }), [])).rejects.toThrow(ext)
  }
})
