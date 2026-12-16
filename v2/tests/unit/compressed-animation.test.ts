import { expect, test } from 'bun:test'
import type { KeyframeTrack, Interpolant } from 'three'
import { MeshoptEncoder } from 'meshoptimizer/encoder'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createOpen } from '../../src'

globalThis.ProgressEvent ??= Event as unknown as typeof ProgressEvent
const sample = (t: KeyframeTrack) => (t as unknown as { createInterpolant(): Interpolant }).createInterpolant().evaluate(.47)
const dir = import.meta.dir + '/../animation/fixtures/synthetic/'
const extension = 'EXT_meshopt_compression'

// Pack the independent rig animation into nonzero-offset compressed views.
// The original rig remains the reference for all sampler outputs.
async function fixture() {
  await MeshoptEncoder.ready
  const doc = await Bun.file(dir + 'rig-separate.gltf').json()
  const raw = await Bun.file(dir + 'rig-motion.bin').bytes()
  const parts: Uint8Array[] = []
  let offset = 0
  doc.extensionsUsed = doc.extensionsRequired = [extension]
  doc.buffers[1] = {byteLength:raw.length, extensions:{[extension]:{fallback:true}}}
  for (const view of doc.bufferViews) {
    if (view.buffer !== 1) continue
    const bytes = raw.subarray(view.byteOffset, view.byteOffset + view.byteLength)
    const encoded = MeshoptEncoder.encodeGltfBuffer(bytes,bytes.length/4,4,'ATTRIBUTES',0)
    view.extensions = { [extension]: {buffer:2, byteOffset:offset, byteLength:encoded.length,
      byteStride:4, count:bytes.length/4, mode:'ATTRIBUTES'} }
    parts.push(encoded)
    offset += encoded.length
  }
  doc.buffers.push({uri:'clips/packed.bin',byteLength:offset})
  const packed = Buffer.concat(parts)
  const log: string[] = []
  let fail = false
  const server = Bun.serve({
    port:0, hostname:'127.0.0.1',
    fetch(req) {
      const file = new URL(req.url).pathname.slice(1)
      log.push(file)
      if (file === 'actor.gltf') return Response.json(doc)
      if (file === 'clips/packed.bin') {
        if (fail) { fail = false; return new Response(null,{status:503}) }
        return new Response(packed)
      }
      if (['rig-separate.gltf','rig-motion.bin','rig-mesh.bin'].includes(file)) return new Response(Bun.file(dir + file))
      return new Response(null,{status:404})
    },
  })
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  return { doc, loader, url:server.url.href, log, bytes:packed.byteLength, fault(){fail=true}, close:()=>server.stop(true) }
}

test('on-demand Meshopt rig clips match the original tracks, recover and release one shared binary', async () => {
  const f = await fixture()
  try {
    const expected = (await new GLTFLoader().loadAsync(f.url+'rig-separate.gltf')).animations
    f.log.length = 0
    const session = await createOpen(f.loader)(f.url+'actor.gltf',{exclude:['Face']})
    await expect(session.loadClip('wave')).rejects.toMatchObject({code:'UNRESOLVED_TARGET',ids:[5]})
    expect(f.log).toEqual(['actor.gltf','rig-mesh.bin'])
    await session.loadNode('Face')
    f.fault()
    await expect(session.loadClip(0)).rejects.toThrow('503')
    expect(session.getClipStats().bytes).toBe(0)
    const [clips, same] = await Promise.all([session.loadClips(),session.loadClip('wave')])
    expect(clips[2]).toBe(same)
    expect(clips).toHaveLength(3)
    for (const [i,clip] of clips.entries()) {
      expect(clip.name).toBe(expected[i].name)
      expect(clip.tracks).toHaveLength(expected[i].tracks.length)
      for (const [j,track] of clip.tracks.entries()) {
        const stock = expected[i].tracks[j]
        expect(track.times).toEqual(stock.times)
        expect(track.values).toEqual(stock.values)
        expect(sample(track)).toEqual(sample(stock))
      }
    }
    expect(session.getClipStats()).toEqual({clips:3,pending:0,buffers:1,bytes:f.bytes})
    session.release('Face')
    expect(session.getClipStats().clips).toBe(1)
    session.releaseClip('bend')
    expect(session.getClipStats().buffers).toBe(0)
    expect(f.log.filter(p=>p==='clips/packed.bin')).toHaveLength(2)
    session.dispose()
  } finally { f.close() }
})

test('a missing Meshopt decoder rejects before requesting animation data and allows configuration and retry', async () => {
  const f = await fixture()
  try {
    const loader = new GLTFLoader()
    const session = await createOpen(loader)(f.url+'actor.gltf',{exclude:[]})
    await expect(session.loadClip(0)).rejects.toMatchObject({code:'UNSUPPORTED'})
    expect(f.log).not.toContain('clips/packed.bin')
    loader.setMeshoptDecoder(MeshoptDecoder)
    expect((await session.loadClip(0)).name).toBe('bend')
    session.dispose()
  } finally { f.close() }
})

test('a raw accessor cannot read a Meshopt placeholder as a real buffer', async () => {
  const f = await fixture()
  try {
    delete f.doc.bufferViews[9].extensions
    await expect(createOpen(f.loader)(f.url+'actor.gltf',{exclude:[]})).rejects.toMatchObject({code:'UNSUPPORTED'})
    expect(f.log).toEqual(['actor.gltf'])
  } finally { f.close() }
})

test('a canceled Meshopt decode cannot replace a successful retry', async () => {
  const f = await fixture()
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  let block = true, built = 0
  f.loader.setMeshoptDecoder({
    ...MeshoptDecoder,
    async decodeGltfBufferAsync(...args) {
      if (block) { entered.resolve(); await resume.promise }
      return MeshoptDecoder.decodeGltfBufferAsync(...args)
    },
  })
  try {
    const session = await createOpen(f.loader)(f.url+'actor.gltf',{exclude:[],onClipBuilt:()=>built++})
    const controller = new AbortController()
    const pending = session.loadClip('wave',{signal:controller.signal})
    await entered.promise
    controller.abort()
    await expect(pending).rejects.toMatchObject({name:'AbortError'})
    expect(session.getClipStats()).toEqual({clips:0,pending:0,buffers:0,bytes:0})
    block = false
    const retry = await session.loadClip('wave')
    resume.resolve()
    await Bun.sleep(0)
    expect(await session.loadClip(2)).toBe(retry)
    expect(built).toBe(1)
    expect(f.log.filter(p=>p==='clips/packed.bin')).toHaveLength(2)
    session.dispose()
  } finally { resume.resolve(); f.close() }
})

test('optional Meshopt clips use the marked external fallback without a decoder', async () => {
  const f = await fixture()
  try {
    delete f.doc.extensionsRequired
    f.doc.buffers[1].uri = 'rig-motion.bin'
    const session = await createOpen(new GLTFLoader())(f.url+'actor.gltf',{exclude:[]})
    const clips = await session.loadClips()
    expect(f.log).toEqual(['actor.gltf','rig-mesh.bin','rig-motion.bin'])
    const stock = await new GLTFLoader().loadAsync(f.url+'rig-separate.gltf')
    expect(clips.map(c=>c.tracks.map(sample))).toEqual(stock.animations.map(c=>c.tracks.map(sample)))
    session.dispose()
  } finally { f.close() }
})
