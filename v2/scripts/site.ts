import { cp } from 'node:fs/promises'
import type { CharacterManifest } from '../benchmarks/characters/contract'

const outdir = 'output/site'
const manifest = Bun.file('output/characters/manifest.json')
if (!await manifest.exists() || !await Bun.file('output/characters/fox/fox.gltf').exists()) {
  await Bun.$`bun run characters:prepare`
}
const { models }: CharacterManifest = await manifest.json()
const sizes = Object.fromEntries(Object.entries(models.fox.files).map(([name, file]) => [name, file.bytes]))
const copy = (source: string, target = source) => cp(source, outdir + '/' + target, { recursive: true })
const bundle = await Bun.build({
  entrypoints: ['site/demo.ts', 'site/style.css'],
  outdir, minify: true, target: 'browser',
  define: { FOX_FILES: JSON.stringify(sizes) },
})
if (!bundle.success) throw new AggregateError(bundle.logs)
await Promise.all([
  copy('site/index.html', 'index.html'), copy('site/case-study.html', 'case-study.html'), copy('migration.html'),
  copy('output/characters/fox', 'fox'),
  copy('tests/fixtures/vehicle', 'vehicle'),
  ...['js', 'wasm'].map(ext => copy('node_modules/three/examples/jsm/libs/basis/basis_transcoder.' + ext, 'basis/basis_transcoder.' + ext)),
  copy('results/stage-2.5'), copy('results/stage-2-samples.csv'),
  copy('benchmarks/investigation/report.html'), copy('benchmarks/investigation/results'), copy('results/stage-4.5'),
])
