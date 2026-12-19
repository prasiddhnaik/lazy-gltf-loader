// Run with: bun test ./tests/unit/compatibility.test.ts
import { expect, test } from 'bun:test'
import { adapterNeeds, bypassGate, differences, judge, type Attempt, type Failure } from '../compatibility/verdict'

const refusal: Failure = {
  name: 'SelectionError', code: 'UNSUPPORTED', typed: true, message: 'UNSUPPORTED requires Three.js 0.187.0 (r187), found r186',
}
const attempt = (error?: Partial<Failure>, requests: string[] = []): Attempt => ({
  revision: '186', outcome: error ? 'failed' : 'opened', error: error && { ...refusal, ...error }, requests,
})

test('only a typed, early and actionable refusal is accepted', () => {
  expect(judge(attempt({}), '187')).toBe('refused')
  expect(judge(attempt(), '187')).toBe('opened')
  expect(judge(attempt({ name: 'TypeError', code: undefined, typed: false, message: 'setPriority is not a function' }), '187')).toBe('crashed')
  expect(judge(attempt({ typed: false }), '187')).toBe('crashed')
  expect(judge(attempt({ code: 'MISSING' }), '187')).toBe('crashed')
  expect(judge(attempt({}, ['vehicle.gltf']), '187')).toBe('refused late')
  expect(judge(attempt({ message: 'UNSUPPORTED requires Three.js r187' }), '187')).toBe('refused without guidance')
  expect(judge(attempt({ message: 'UNSUPPORTED found r186' }), '187')).toBe('refused without guidance')
})

test('the bypass changes one gate and refuses to guess', () => {
  const js = 'const a = 1;\nif (Number(REVISION2) < 187)\n  throw e;\nload();'
  expect(bypassGate(js)).toEqual({
    js: 'const a = 1;\nif (false)\n  throw e;\nload();', before: 'if (Number(REVISION2) < 187)', after: 'if (false)', required: '187',
  })
  expect(() => bypassGate('load()')).toThrow('found 0')
  expect(() => bypassGate(js + js)).toThrow('found 2')
})

test('adapter needs are read from the built code', () => {
  expect(adapterNeeds(`
    const { manager, cache } = loader;
    new FileLoader(loader.manager).setPath(loader.path).setPriority(loader.priority).loadAsync(url);
    reader.getDependency('node', 1); parser.loadSkin.bind(parser); parser2.loadMesh(id); factory._createAnimationTracks()`)).toEqual({
    parser: ['_createAnimationTracks', 'getDependency', 'loadMesh', 'loadSkin'],
    loader: ['cache', 'manager', 'path', 'priority'],
    fileLoader: ['loadAsync', 'setPath', 'setPriority'],
  })
})

test('differences name the path and never hide a missing value', () => {
  expect(differences({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([])
  expect(differences({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] })).toEqual(['/a/1/b: 2 -> 3'])
  expect(differences({ a: 1 }, {})).toEqual(['/a: 1 -> absent'])
  expect(differences({}, { error: 'x' })).toEqual(['/error: absent -> "x"'])
  expect(differences([], {})).toEqual(['/: [] -> {}'])
})
