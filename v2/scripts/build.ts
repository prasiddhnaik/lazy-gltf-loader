import { mkdir } from 'node:fs/promises'

const build = await Bun.build({
  entrypoints: ['src/index.ts'],
  format: 'esm',
  target: 'browser',
  external: ['three', 'three/*'],
})
if (!build.success) throw new AggregateError(build.logs, 'Unable to build v2')
if (build.outputs.length !== 1) throw Error('Expected a single ESM entry')
await mkdir('dist/experimental', { recursive: true })
await Bun.write('dist/index.js', build.outputs[0])
for (const file of ['index.d.ts', 'experimental/contract.d.ts', 'experimental/clip-api.d.ts']) {
  await Bun.write('dist/' + file, Bun.file('output/declarations/' + file))
}
