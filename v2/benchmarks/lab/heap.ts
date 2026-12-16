import type { CDPSession } from '@playwright/test'

// Retain aggregate counts and shallow bytes only. Snapshots can contain
// application strings, so never include their raw contents in evidence.
export async function snapshot(cdp: CDPSession) {
  const parts: string[] = []
  const onChunk = ({ chunk }: { chunk: string }) => parts.push(chunk)
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk)
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk)
  const { snapshot, nodes, strings } = JSON.parse(parts.join(''))
  const { node_fields: fields, node_types: types } = snapshot.meta
  const byType: Record<string, { count: number; bytes: number }> = {}
  const byName = new Map<string, number>()
  for (let i = 0; i < nodes.length; i += fields.length) {
    const type = types[0][nodes[i + fields.indexOf('type')]]
    const group = byType[type] ??= { count: 0, bytes: 0 }
    group.count++
    group.bytes += nodes[i + fields.indexOf('self_size')]
    if (type === 'object' || type === 'native') {
      const name = strings[nodes[i + fields.indexOf('name')]]
      byName.set(name, (byName.get(name) ?? 0) + 1)
    }
  }
  return { byType, byName: Object.fromEntries([...byName].filter(([,n]) => n > 4)) }
}
