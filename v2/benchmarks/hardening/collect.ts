// Bundle a new run in output only. Never overwrite checked-in results.
// Supply the five run files explicitly so partial reruns cannot inherit
// earlier checkpoints. Heap snapshots only contribute aggregate statistics.
import assert from 'node:assert/strict'
import {gzipSync} from 'node:zlib'
import manifest from '../../package.json'
import type {CharacterManifest} from '../characters/contract'
import {fixtures} from './catalog'
import type {} from './driver'

type Driver = Window['hardening']
type Row = Awaited<ReturnType<Driver['run']>>[number]
type Point = ReturnType<Driver['inspect']> & {
  beforeReset?:ReturnType<Driver['inspect']>
  heap?:{usedSize:number;embedderHeapUsedSize:number;backingStorageSize:number}
  snapshot?: {byName:Record<string,number>}
}
type Run = {
  target:string; version:string; pilot:boolean; profile:boolean; sha256:string; errors:string[]
  info?:{features:{webgl:string;gpu_compositing:string};executablePath?:string}
  results: {
    id:string; initial:Awaited<ReturnType<Driver['open']>>; startup:string[]
    rows:Row[]; checkpoints:Point[]; requests:Record<string,number>
  }[]
}

const files=process.argv.slice(2)
assert.equal(files.length,5,'Pass Chrome, Brave, WebKit, software and Chrome --heap JSON paths')
const archive=await Bun.file('output/stage4/archive.json').json()
assert.equal(archive.sha256,Bun.SHA256.hash(await Bun.file('output/lazy-gltf-loader-'+manifest.version+'.tgz').bytes(),'hex'))
const output='output/hardening/verified-'+Date.now()+'/'
const models:CharacterManifest=await Bun.file('output/characters/manifest.json').json()
const runs: Record<string,Run>={}
const totals={cycles:0,failures:0,cancellations:0,checkpoints:0,weakSamples:0,liveAfterReset:0}
const profile=[]
for(const file of files) {
  const run:Run=await Bun.file(file).json()
  assert(!run.pilot)
  assert.equal(run.sha256,archive.sha256,'Mismatched archive in '+file)
  assert.deepEqual(run.errors,[])
  const key = run.profile ? run.target+'-heap' : run.target
  assert(!runs[key])
  runs[key]=run
  const hardware = ['chrome','brave'].includes(run.target)
  if (hardware) {
    assert.equal(run.info?.features.webgl,'enabled')
    assert.equal(run.info?.features.gpu_compositing,'enabled')
    delete run.info!.executablePath
  }
  assert.deepEqual(run.results.map(m=>m.id),run.profile ? ['fox','whole'] : Object.keys(fixtures))
  for (const {id,initial,startup,rows,checkpoints,requests} of run.results) {
    if (hardware) assert.match(initial.gpu,/Apple M3.*Metal|Metal.*Apple M3/)
    const n=run.profile ? 2000 : hardware ? 500 : 10
    assert.equal(rows.length,n)
    assert.deepEqual(checkpoints.map(p=>p.count),run.profile ? [25,100,500,1000,1500,2000] : hardware ? [25,100,200,300,400,500] : [5,10])
    const {failed,aborted}=rows.at(-1)!
    assert.equal(failed,Math.ceil(n/4))
    assert.equal(aborted,Math.floor((n+2)/4))
    assert(rows.every((r,i)=>r.count===i+1 && r.pose.covered>100 && r.loaded.geometries>r.released.geometries))
    const poses=new Map<number,number>()
    for (const row of rows) {
      assert.deepEqual(row.released,rows[0].released)
      assert.equal(row.released.geometries,initial.baseline.geometries)
      assert.equal(row.released.textures,initial.baseline.textures)
      assert.equal(row.failed,Math.ceil(row.count/4))
      assert.equal(row.aborted,Math.floor((row.count+2)/4))
      if (poses.has(row.index)) assert.equal(row.pose.hash,poses.get(row.index))
      poses.set(row.index,row.pose.hash)
    }
    if(id!=='combined') {
      const model=id==='fox'?models.models.fox:models.models.brainstem
      const count=(file:string)=>requests[model.url.slice(0,model.url.lastIndexOf('/')+1)+file]
      assert.deepEqual(startup,[model.url])
      assert.equal(poses.size,model.clips.length)
      assert.equal(requests[model.url],1)
      assert(rows.every(row=>row.loaded.geometries===model.counts.primitives),'Incomplete render for '+id)
      assert.equal(count('mesh.bin'),n+failed+aborted)
      assert.equal(model.clips.reduce((sum,c)=>sum+count(c.file),0),n)
    }
    if (!hardware) continue
    totals.cycles+=n
    totals.failures+=failed
    totals.cancellations+=aborted
    for(const p of checkpoints) {
      totals.checkpoints++
      assert.deepEqual(Object.values(p.clips).filter(Boolean),[])
      for(const group of ['failure.root','abort.root','loaded.root','loaded.geometry','loaded.positions',
        ...(id==='combined'?[]:['played.clip','played.track','loaded.skeleton'])]) assert(p.samples[group]?.sampled>0,group)
      for (const v of Object.values(p.samples)) {
        totals.weakSamples+=v.sampled
        totals.liveAfterReset+=v.live
      }
      const positions=p.beforeReset!.samples['loaded.positions']
      assert(positions.unique<=1)
      if (run.profile) profile.push({id,cycle:p.count,positions:positions.bytes,heap:p.heap!.usedSize,
        backing:p.heap!.backingStorageSize,embedder:p.heap!.embedderHeapUsedSize,
        networkRecords:p.snapshot!.byName['blink::NetworkResourcesData::ResourceData']})
    }
  }
}
assert.deepEqual(Object.keys(runs).sort(),['brave','chrome','chrome-heap','software','webkit'])
assert.equal(totals.liveAfterReset,0)
const network=await Bun.file('output/hardening/network.json').json()
assert.deepEqual(network.points.map((p:{hits:number})=>p.hits),[25,100,500,1000,2000])
delete network.info.executablePath
const parity:Record<string,unknown>={}
for (const target of ['chrome','brave','software','webkit']) {
  const record=await Bun.file('output/characters/parity'+(target==='software'?'':'-'+target)+'.json').json()
  if(record.info) delete record.info.executablePath
  assert.equal(record.target,target)
  assert.equal(record.sha256,archive.sha256,'Mismatched parity archive for '+target)
  assert.equal(record.browser,runs[target].version)
  assert.deepEqual(record.shared.bodies,[30,29])
  assert.equal(record.shared.survivingVertices,13611)
  assert(record.shared.movedCoordinates>0)
  assert.equal(record.shared.disposals,1)
  assert.equal(record.shared.swaps,10)
  assert.deepEqual(record.parity.map((p:{label:string})=>p.label),['fox/fox','brainstem/Body','brainstem/BrainStem'])
  for (const {label,totals:t,control} of record.parity) {
    const model=label==='fox/fox' ? models.models.fox : models.models.brainstem
    assert.equal(t.poses,label==='fox/fox' ? 46 : 14)
    assert.equal(t.vertexComparisons,t.poses*model.counts.vertices*2)
    assert(control.nodes>0 && control.vertices>0,'Missed perturbation')
    assert(t.minCovered>2000 && t.minMovement>.01)
    assert.equal(t.surfacePixels,0)
    assert.equal(t.maxVertexDelta,0)
    assert.equal(t.maxNodeDelta,0)
    assert.equal(t.lazyStockPixels,0)
  }
  parity[target]=record
}
for(const model of Object.values(models.models)) {
  for (const [uri,item] of Object.entries(model.files)) {
    const bytes=await Bun.file('output'+model.url.slice(0,model.url.lastIndexOf('/')+1)+uri).bytes()
    assert.equal(Bun.SHA256.hash(bytes,'hex'),item.sha256)
  }
}
for(const [key,value] of Object.entries({manifest:models,parity,summary:{archive,totals,profile}}))
  await Bun.write(output+key+'.json',JSON.stringify(value,null,2)+'\n')
await Bun.write(output+'cycles.json.gz',gzipSync(JSON.stringify({runs,network})))
console.log(totals,output)
