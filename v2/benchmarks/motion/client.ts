import { models as builtins } from './models'
import { models as rigs } from '../validation/models'
import { player, type Playback, type Player } from './player'
import { fromInput, inspect, open, type Opened } from '../dashboard/files'
import { download, rowsCSV } from '../dashboard/export'

const get = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.getElementById(id) as T
const model = get<HTMLSelectElement>('model'), clip = get<HTMLSelectElement>('clip')
const files = get<HTMLInputElement>('files'), time = get<HTMLInputElement>('time')
const transport = get<HTMLFieldSetElement>('transport')
const status = get('status'), modes = ['stock', 'lazy'] as const
const players: Player[] = [], loaded: Playback[] = []
let local: Opened | undefined, frame = 0, pending: AbortController | undefined
const prepared = await fetch('/validation.json').then(r => r.ok && r.json()).catch(() => false)
get('credits').hidden = !prepared
const models = prepared ? [...builtins, ...rigs] : builtins
for (const m of models) model.add(new Option(m.label, m.id))
const ms = (value?: number | null) => value == null ? '—' : value === 0 ? 'Below resolution' : value.toFixed(2) + ' ms'
const bytes = (value: number) => value.toLocaleString() + ' B'

function measurements() {
  const tbody = document.querySelector('tbody')!
  tbody.replaceChildren()
  if (players.length !== 2) return
  const row = (title: string, value: (p: Player, a?: Playback) => string) => {
    const tr = tbody.insertRow()
    tr.appendChild(document.createElement('th')).textContent = title
    players.forEach((p, i) => { tr.insertCell().textContent = value(p, loaded[i]) })
  }
  row('Scene to first frame', p => ms(p.initial.initialMs))
  row('Clips built at open', p => String(p.initial.built))
  row(local ? 'Initial files' : 'Initial transfer', p => bytes(local ? p.initial.fileBytes : p.initial.transfer.bytes))
  row(local ? 'New clip files' : 'Clip transfer', (_, a) => a ? bytes(local ? a.fileBytes : a.transfer.bytes) : '—')
  if (!local) {
    row('Files requested on selection', (_, a) => a ? a.transfer.entries.map(t => t.file).join(', ') || 'None' : '—')
    row('Clip transfer span', (_, a) => ms(a?.transfer.spanMs))
  }
  row('Clip construction', (p, a) => p.session ? ms(a?.constructionMs) : 'Included at open')
  row('Selection to clip ready', (_, a) => ms(a?.readyMs))
  row('Clip ready to first pose', (_, a) => ms(a?.playMs))
  row('First playback', (_, a) => ms(a?.firstPlaybackMs))
  row('Tracks in selected clip', (_, a) => a ? String(a.tracks) : '—')
  row('Resident clips', p => String(p.session?.getClipStats().clips ?? p.initial.built))
  get('device').textContent = players[0].initial.renderer
}
function controls(busy = false) {
  const ready = players.length === 2
  model.disabled = files.disabled = get('open').disabled = busy
  clip.disabled = get('load').disabled = busy || !ready
  get('json').disabled = get('csv').disabled = busy || !ready
  get('cancel').hidden = !pending
  transport.disabled = loaded.length !== 2 || busy
}
function pause() {
  cancelAnimationFrame(frame)
  frame = 0
  get('play').textContent = 'Play'
}
function seek(t: number) {
  time.value = String(t)
  get('clock').textContent = t.toFixed(2) + ' / ' + Number(time.max).toFixed(2) + ' s'
  players.forEach(p => p.seek(t))
}
function release() {
  pause()
  loaded.length = 0
  players.forEach(p => p.release())
  time.max = '0'
  seek(0)
  measurements()
  controls()
}
function clear() {
  pause()
  loaded.length = 0
  for (const p of players.splice(0)) p.dispose()
  for (const mode of modes) get(mode).replaceChildren()
  clip.replaceChildren()
  time.max = '0'
  seek(0)
  measurements()
  get('device').textContent = ''
}
function failure(error: unknown) {
  status.classList.add('failed')
  status.textContent = error instanceof Error ? error.message : String(error)
}
async function scenes(upload?: File[]) {
  clear()
  controls(true)
  status.classList.remove('failed')
  status.textContent = 'Opening scenes in sequence…'
  try {
    if (upload || model.value !== 'local') {
      local?.close()
      local = undefined
      model.querySelector('[value=local]')?.remove()
    }
    if (upload) {
      const entries = fromInput(upload), roots = entries.filter(e => /\.gltf$/i.test(e.path))
      if (roots.length !== 1) throw Error('Choose one .gltf file with its buffers and textures.')
      const source = await inspect(roots[0], entries)
      local = open({ source, optional: '', swap: false }, 'local', source.entry.file.name)
      model.add(new Option(local.model.label, 'local', true, true))
    }
    const asset = local?.model ?? models.find(m => m.id === model.value)!
    for (const mode of modes) {
      const canvas = document.createElement('canvas')
      get(mode).append(canvas)
      players.push(await player(asset, mode, canvas))
    }
    if (!players[1].names.length) throw Error('No animations found. Choose an animated .gltf.')
    players[1].names.forEach((name, i) => clip.add(new Option(i + ' · ' + name, String(i))))
    clip.selectedIndex = models.find(m => m.id === asset.id)?.selected ?? 0
    status.textContent = 'Scenes ready. Load a clip to compare playback.'
    measurements()
  } catch (error) { clear(); failure(error) }
  finally { controls() }
}
model.onchange = get('open').onclick = () => scenes()
files.onchange = () => {
  if (files.files?.length) void scenes([...files.files])
  files.value = ''
}
get('release').onclick = clip.onchange = () => {
  release()
  status.classList.remove('failed')
  status.textContent = 'Lazy clip released. Choose a clip to load.'
}
get('load').onclick = async () => {
  release()
  pending = new AbortController()
  controls(true)
  status.classList.remove('failed')
  status.textContent = 'Preparing the selected clip…'
  try {
    for (const p of players) loaded.push(await p.activate(clip.selectedIndex, pending.signal))
    time.max = String(loaded[1].duration)
    seek(0)
    measurements()
    status.textContent = 'Ready to play. Drag the timeline to compare poses.'
  } catch (error) { release(); failure(error) }
  finally { pending = undefined; controls() }
}
get('cancel').onclick = () => pending?.abort()
get('reset').onclick = () => { pause(); seek(0) }
time.oninput = () => { pause(); seek(time.valueAsNumber) }
get('play').onclick = () => {
  if (frame) return pause()
  if (time.valueAsNumber >= Number(time.max)) seek(0)
  let previous = performance.now()
  get('play').textContent = 'Pause'
  function tick(t: number) {
    const seconds = Math.max(0, t - previous) / 1000 * Number(get<HTMLSelectElement>('speed').value)
    previous = t
    seek(Math.min(Number(time.max), time.valueAsNumber + seconds))
    if (time.valueAsNumber >= Number(time.max)) pause()
    else frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
}
for (const format of ['json', 'csv']) get(format).onclick = () => {
  const rows = players.map((p, i) => ({ model: model.selectedOptions[0].text, mode: modes[i],
    source: local ? 'local files' : 'no-store', initial: p.initial, playback: loaded[i] ?? null }))
  download('animation.' + format, format === 'json' ? 'application/json' : 'text/csv',
    format === 'json' ? JSON.stringify(rows, null, 2) : rowsCSV(rows))
}
void scenes()

interface Group {
  model: string
  mode: string
  cache: string
  metrics: Record<string, Record<string, number>>
}
async function recorded() {
  const groups: Group[] = []
  for (const path of ['motion', 'validation']) {
    const response = await fetch('/' + path + '/report/summary.json')
    if (response.ok) groups.push(...(await response.json()).groups)
  }
  if (!groups.length) return
  const fixture = get<HTMLSelectElement>('fixture'), cache = get<HTMLSelectElement>('cache')
  const stat = get<HTMLSelectElement>('stat')
  for (const m of [...builtins, ...rigs].filter(m => groups.some(g => g.model === m.id)))
    fixture.add(new Option(m.label + (m.id === 'banzi2' ? ' · an1' : 'clips' in m ? '' : ' · wave'), m.id))
  function refresh() {
    const tbody = document.querySelector<HTMLTableSectionElement>('#recorded tbody')!
    tbody.replaceChildren()
    for (const [key,label] of Object.entries({
      initialMs: 'Scene to first frame', initialBytes: 'Initial transfer', activationBytes: 'Clip transfer',
      clipTransferMs: 'Clip transfer span', constructionMs: 'Clip construction', clipReadyMs: 'Selection to clip ready',
      playMs: 'Clip ready to first pose', firstPlaybackMs: 'First playback',
    })) {
      const tr = tbody.insertRow()
      tr.appendChild(document.createElement('th')).textContent = label
      for (const mode of modes) {
        const group = groups.find(g => g.model === fixture.value && g.mode === mode && g.cache === cache.value)
        const value = group?.metrics[key]?.[stat.value]
        tr.insertCell().textContent = key === 'constructionMs' && mode === 'stock' ? 'Included at open'
          : value !== undefined && key.endsWith('Bytes') ? bytes(value) : ms(value)
      }
    }
  }
  fixture.onchange = cache.onchange = stat.onchange = refresh
  refresh()
  get('recorded').hidden = false
}
void recorded()
