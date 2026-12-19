import { expect, test } from 'bun:test'

// Isolate the Three.js module mock and the once-per-page flag from the rest of the suite.
test.each(['185', '186', '187', '188', '188dev'])('opening twice with Three.js r%s', async label => {
  const revision = parseInt(label, 10)
  const script = `
    import { mock } from 'bun:test'
    import * as three from 'three'
    const original = { ...three }
    mock.module('three', () => ({ ...original, REVISION: '${label}' }))
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    const { createOpen, SelectionError } = await import('./src/index.ts')
    const warnings = [], errors = []
    let requests = 0, starts = 0
    console.warn = message => warnings.push(message)
    globalThis.ProgressEvent ??= Event
    globalThis.fetch = async () => {
      requests++
      return Response.json({ asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{}] })
    }
    for (const i of [1, 2]) {
      const loader = new GLTFLoader(new three.LoadingManager())
      loader.manager.onStart = () => starts++
      try {
        const session = await createOpen(loader)('https://example.invalid/' + i + '.gltf', { exclude: [] })
        session.dispose()
      } catch (error) {
        if (!(error instanceof SelectionError)) throw error
        errors.push({ code: error.code, message: error.message })
      }
    }
    console.log(JSON.stringify({ warnings, errors, requests, starts }))
  `
  const result = await Bun.$`${process.execPath} -e ${script}`.quiet().json()
  if (revision < 187) {
    expect(result.requests).toBe(0)
    expect(result.starts).toBe(0)
    expect(result.errors).toHaveLength(2)
    for (const error of result.errors) {
      expect(error.code).toBe('UNSUPPORTED')
      expect(error.message).toContain('r187')
      expect(error.message).toContain('r' + label)
    }
  } else {
    expect(result.errors).toEqual([])
    expect(result.requests).toBe(2)
  }
  expect(result.warnings).toHaveLength(revision > 187 ? 1 : 0)
  if (revision > 187) {
    expect(result.warnings[0]).toContain('r187')
    expect(result.warnings[0]).toContain('r' + label)
    expect(result.warnings[0]).toContain('https://github.com/prasiddhnaik/lazy-gltf-loader/issues')
  }
})
