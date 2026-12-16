import type { Sample } from './contract'

const columns = [
  'model', 'mode', 'cache', 'network', 'renderer', 'acceleration', 'initialMs', 'activationMs',
  'initialBytes', 'activationBytes', 'fps', 'geometryBytes', 'textureBytes', 'geometries', 'textures',
  'drawCalls', 'triangles', 'frameMs',
] as const satisfies readonly (keyof Sample)[]

function cell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  let text = typeof value === 'string' ? value : JSON.stringify(value)
  // Spreadsheets run text that starts like a formula. Model names are user input.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** One row per sample. Extra raw fields follow the known columns. */
export function toCSV(samples: readonly Sample[]): string {
  const extra = new Set(samples.flatMap(Object.keys))
  for (const column of columns) extra.delete(column)
  const header = [...columns, ...extra]
  return rowsCSV(samples, header)
}

export function rowsCSV(samples: readonly object[], header = [...new Set(samples.flatMap(Object.keys))]) {
  const rows = samples.map(sample => {
    const fields = new Map<string, unknown>(Object.entries(sample))
    return header.map(key => cell(fields.get(key))).join(',')
  })
  return [header.map(cell).join(','), ...rows].join('\r\n') + '\r\n'
}

export function download(name: string, type: string, text: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
}

export function save(format: 'json' | 'csv', name: string, samples: readonly Sample[], context: object) {
  const stamp = new Date().toISOString()
  const file = `${name}-${stamp.slice(0, 19).replaceAll(':', '-')}.${format}`
  if (format === 'csv') download(file, 'text/csv', toCSV(samples))
  else download(file, 'application/json', JSON.stringify({ exportedAt: stamp, ...context, samples }, null, 2))
}
