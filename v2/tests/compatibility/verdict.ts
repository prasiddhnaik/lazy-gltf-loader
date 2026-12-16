// Pure rules of the compatibility probe. No I/O, so verdict.test.ts can feed them every way to fail.

export interface Failure {
  name: string
  message: string
  code?: string
  /** An instance of the SelectionError class that the package exports. */
  typed: boolean
}
/** What one untouched open() did. `requests` comes from the server, not from the client. */
export interface Attempt {
  revision: string
  outcome: 'opened' | 'failed'
  error?: Failure
  requests: string[]
}

/** Only `refused` satisfies the release criterion for a revision outside the peer range. */
export type Verdict = 'opened' | 'refused' | 'refused late' | 'refused without guidance' | 'crashed'

export function judge({ revision, outcome, error, requests }: Attempt, required: string): Verdict {
  if (outcome === 'opened' || !error) return 'opened'
  if (!error.typed || error.name !== 'SelectionError' || error.code !== 'UNSUPPORTED') return 'crashed'
  if (requests.length) return 'refused late'
  // Actionable means that the reader learns what to install and what was found instead.
  const names = (value: string) => new RegExp(`\\br${value}\\b`).test(error.message)
  return names(required) && names(revision) ? 'refused' : 'refused without guidance'
}

const gate = /if \((REVISION\d*) !== "(\d+)"\)/g

/** Disable the revision check and nothing else. Throws rather than guess. */
export function bypassGate(js: string) {
  const found = [...js.matchAll(gate)]
  if (found.length !== 1) throw new Error(`Expected one revision gate in the package, found ${found.length}`)
  const [before, , required] = found[0]
  const after = 'if (false)'
  return { js: js.replace(before, after), before, after, required }
}

/** Three members that the built adapter touches, read from its own code so the list cannot go stale.
 * Bun renames shadowed variables, so parser can appear as parser2. */
export function adapterNeeds(js: string) {
  const members = (...patterns: RegExp[]) =>
    [...new Set(patterns.flatMap(pattern => [...js.matchAll(pattern)].map(([, name]) => name)))].sort()
  const [, chain = ''] = /new FileLoader\w*\([^)]*\)([^;]*);/.exec(js) ?? []
  const fields = [...js.matchAll(/\{([^{}]*)\} = loader\d*\b/g)].flatMap(([, list]) => list.split(',').map(name => name.trim()))
  return {
    parser: members(/\b(?:parser|reader|factory)\d*\.(\w+)/g),
    loader: [...new Set([...members(/\bloader\d*\.(\w+)/g), ...fields.filter(Boolean)])].sort(),
    fileLoader: [...new Set([...chain.matchAll(/\.(\w+)\(/g)].map(([, name]) => name))].sort(),
  }
}

/** JSON paths whose values differ. */
export function differences(expected: unknown, actual: unknown, path = ''): string[] {
  if (Object.is(expected, actual)) return []
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
  if (!isObject(expected) || !isObject(actual) || Array.isArray(expected) !== Array.isArray(actual)) {
    const show = (value: unknown) => (JSON.stringify(value) ?? 'absent').slice(0, 80)
    return [`${path || '/'}: ${show(expected)} -> ${show(actual)}`]
  }
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .flatMap(key => differences(expected[key], actual[key], `${path}/${key}`))
}
