import { serve } from '../lab/server'
import assert from 'node:assert/strict'
import pkg from '../../package.json'

// Replace only the public entry. The host provides all Three and decoder imports.
export async function packedClient(entry: string) {
  const bytes = await Bun.file('output/lazy-gltf-loader-' + pkg.version + '.tgz').bytes()
  const files = await new Bun.Archive(bytes).files()
  const esm = await files.get('package/dist/index.js')!.text()
  assert.equal(esm,await Bun.file('dist/index.js').text(),'Stale archive')
  let replaced = 0
  const build = await Bun.build({
    entrypoints:[entry],target:'browser',
    plugins:[{name:'packed-public-entry',setup(builder) {
      builder.onLoad({filter:/\/v2\/src\/index\.ts$/},()=>{
        replaced++
        return {contents:esm,loader:'js'}
      })
    }}],
  })
  if (!build.success) throw new AggregateError(build.logs)
  assert.equal(replaced,1)
  return {client:build.outputs[0],sha256:Bun.SHA256.hash(bytes,'hex')}
}

export async function packedServer() {
  const {client,sha256} = await packedClient('benchmarks/hardening/driver.ts')
  const server = await serve(0,true,false,new Map([['/endurance-check.js',client]]))
  return {server,sha256,url:server.url+'endurance-check'}
}
