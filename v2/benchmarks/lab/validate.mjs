import { validateBytes } from 'gltf-validator'
import { models, directory } from './models.ts'

const results = {}
for (const { id } of models) {
  for (const name of ['scene.gltf','base.glb','detail.glb']) {
    const folder = directory + '/' + id + '/'
    const { issues, info } = await validateBytes(await Bun.file(folder + name).bytes(), {
      uri: name, externalResourceFunction: uri => Bun.file(folder + uri).bytes(),
    })
    results[id + '/' + name] = { issues, triangles: info.totalTriangleCount, draws: info.drawCallCount }
    console.log(id, name, issues.numErrors, 'errors', issues.numWarnings, 'warnings', info.totalTriangleCount, 'triangles')
    if (issues.numErrors) {
      console.error(issues.messages.filter(i => !i.severity))
      process.exitCode = 1
    }
  }
}
await Bun.write(directory + '/validation.json', JSON.stringify(results, null, 2) + '\n')
