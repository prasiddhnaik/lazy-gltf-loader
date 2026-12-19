import { cp, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import manifest from '../package.json'
import { archivePath } from './archive'

const { scripts, devDependencies, ...published } = manifest
const stage = await mkdtemp('output/pack-')
try {
  await Promise.all([...published.files, 'README.md'].map(path => cp(path, join(stage, path), { recursive: true })))
  await Bun.write(join(stage, 'package.json'), JSON.stringify(published, null, 2) + '\n')
  await Bun.$`bun pm pack --ignore-scripts --filename ${resolve(archivePath)}`.cwd(stage)
} finally {
  await rm(stage, { recursive: true, force: true })
}
