import manifest from '../package.json'

export const archivePath = 'output/' + manifest.name.slice(1).replace('/', '-') + '-' + manifest.version + '.tgz'
