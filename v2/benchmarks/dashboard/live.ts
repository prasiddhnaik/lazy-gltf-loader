import { blocked, getLab, isSample, modeNames, modes, type Mode, type Model, type Sample } from './contract'
import { save } from './export'
import type { Opened } from './files'
import { mountOwn } from './own'
import { bytes, change, conditions, groupBy, metrics, ms, reported, summarize, type Metric } from './stats'
import { bar, byId, el, keepRoles, marker, message, samplesTable, strip } from './view'

interface Trial extends Sample {
  label: string
  recordedAt: string
  /** Browsers pause animation frames in hidden tabs, which spoils the timing. */
  tabHidden: boolean
  initialFileBytes?: number
  activationFileBytes?: number
}
interface Failure { model: string; label: string; mode: Mode; recordedAt: string; error: string }

const explain: Record<Mode, string> = {
  stock: 'GLTFLoader loads the whole file, then shows the part.',
  lazy: 'Skips the part, then loads it on request.',
  split: 'Loads a base file, then a detail file.',
}
const ownValue = 'own'
const width = 480, height = 360

/** Copy the final pose so its WebGL context can be released before the next run. */
function freeze(canvas: HTMLCanvasElement): HTMLCanvasElement | undefined {
  const copy = el('canvas', { width, height }), context = copy.getContext('2d')
  if (!context) return
  context.drawImage(canvas, 0, 0, width, height)
  return context.getImageData(0, 0, width, height).data.some(value => value) ? copy : undefined
}

const pause = () => new Promise(resolve => setTimeout(resolve, 60))

export function mountLive(models: readonly Model[], recorded: readonly Sample[]) {
  const modelSelect = byId('model', HTMLSelectElement), trialsInput = byId('trials', HTMLInputElement)
  const controls = byId('controls', HTMLFieldSetElement), run = byId('run', HTMLButtonElement)
  const stop = byId('stop', HTMLButtonElement), status = byId('status', HTMLParagraphElement)
  const comparison = byId('comparison', HTMLDivElement), gpu = byId('gpu', HTMLDListElement)
  const log = byId('live-log', HTMLDetailsElement), logBody = log.querySelector('.scroll')!
  const tools = (['live-json', 'live-csv', 'clear'] as const).map(id => byId(id, HTMLButtonElement))
  const [exportJSON, exportCSV, clear] = tools

  let trials: Trial[] = [], failures: Failure[] = []
  let running = false, stopping = false
  /** The engine still holds a scene whose canvas is on the page. */
  let held = false

  const bays = new Map(modes.map(mode => {
    const check = el('input', { type: 'checkbox', checked: true })
    const stage = el('div', { className: 'stage' }), reason = el('p', { className: 'reason' })
    const root = el('section', { className: `bay ${mode}` },
      el('h3', {}, el('label', {}, check, marker(mode), modeNames[mode])), reason, stage)
    root.ariaLabel = modeNames[mode]
    check.addEventListener('change', refresh)
    return [mode, { check, stage, reason, root }]
  }))
  byId('bays', HTMLDivElement).replaceChildren(...[...bays.values()].map(bay => bay.root))

  modelSelect.replaceChildren(
    ...models.map((model, index) => el('option', { value: String(index) }, model.label)),
    el('option', { value: ownValue }, 'Your own files…'),
  )
  const example = models.findIndex(model => model.id === 'ToyCar')
  if (example >= 0) modelSelect.value = String(example)
  const own = mountOwn(() => { if (isOwn()) selectionChanged() })
  const isOwn = () => modelSelect.value === ownValue
  const current = (): Model => isOwn() ? own.preview() : models[Number(modelSelect.value)]
  const openCurrent = (): Opened => isOwn() ? own.open() : { model: current(), close() {} }
  const chosen = (model: Model) => modes.filter(mode => bays.get(mode)!.check.checked && !blocked(model, mode))

  function release() {
    if (held) getLab()?.dispose()
    held = false
  }
  function blank(mode: Mode, text: string, failed = false) {
    const { stage } = bays.get(mode)!
    stage.replaceChildren(el('p', { className: failed ? 'failed' : '' }, text))
  }
  function say(text: string) { status.textContent = text }

  function selectionChanged() {
    release()
    for (const mode of modes) blank(mode, 'The final pose appears here.')
    refresh()
    renderResults()
    if (!running) say('Ready to run.')
  }
  // Keep historical context separate from live trials and their exports.
  // Replace all three summaries as soon as a live comparison starts.
  function preview(id: string) {
    const data = recorded.filter(r => r.model === id && r.cache === 'cold' && r.network === '100 Mbps · 25 ms')
    if (!data.length) return
    const medians = modes.map(mode => {
      const samples = data.filter(r => r.mode === mode)
      return { mode, first: summarize(samples.map(r => r.initialMs))?.median,
        later: summarize(samples.flatMap(r => r.activationMs ?? []))?.median }
    })
    const scale = Math.max(1, ...medians.flatMap(m => [m.first ?? 0, m.later ?? 0]))
    for (const { mode, first, later } of medians) {
      if (first === undefined || later === undefined) continue
      const time = (name: string, value: number) => el('div', {}, el('small', {}, name),
        el('strong', {}, ms(value)), bar(mode, value / scale))
      bays.get(mode)!.stage.replaceChildren(el('div', { className: 'previous' },
        el('small', {}, 'Recorded median'), time('Initial view', first), time('Activation', later)))
    }
    gpu.replaceChildren(el('div', {}, el('dt', {}, 'Recorded on Apple M3'),
      el('dd', {}, 'Cold HTTP cache · 100 Mbps · 25 ms')))
  }
  function refresh() {
    own.show(isOwn())
    const model = current()
    for (const [mode, { check, reason, root }] of bays) {
      const why = blocked(model, mode)
      check.disabled = running || !!why
      reason.textContent = why ?? explain[mode]
      root.classList.toggle('off', !!why || !check.checked)
    }
    controls.disabled = running
    own.lock(running)
    run.disabled = !chosen(model).length
    run.hidden = running
    stop.hidden = !running
    clear.disabled = running || !(trials.length + failures.length)
    exportJSON.disabled = running || !(trials.length + failures.length)
    exportCSV.disabled = running || !trials.length
  }

  function cell(mode: Mode, metric: Metric, summaries: Map<Mode, ReturnType<typeof summarize>>) {
    const summary = summaries.get(mode), stock = summaries.get('stock')
    if (!summary) return el('td', { className: 'none' }, '–')
    const value = metric.format(summary.median)
    const delta = mode !== 'stock' && stock && metric.group !== 'Counts' ? change(summary.median, stock.median) : undefined
    const details = [
      delta && el('span', {}, delta),
      summary.n > 1 && summary.min !== summary.max && el('span', {}, `${metric.format(summary.min)} to ${metric.format(summary.max)}`),
    ].filter(item => !!item)
    const top = Math.max(...[...summaries.values()].map(item => item?.median ?? 0))
    return el('td', {}, el('strong', {}, value),
      ...metric.group === 'Counts' || !top ? [] : [bar(mode, summary.median / top)],
      ...details.length ? [el('small', {}, ...details)] : [])
  }
  function sheet(group: readonly Trial[]) {
    const latest = modes.map(mode => group.filter(trial => trial.mode === mode).at(-1))
    // One scale for all three strips, so a taller line always means a slower frame.
    const top = Math.max(20, ...latest.flatMap(trial => summarize(trial?.frameMs ?? [])?.max ?? 0)) * 1.05
    const local: Metric[] = (['initialFileBytes', 'activationFileBytes'] as const).map(key => ({
      key, label: key === 'initialFileBytes' ? 'Local files for initial view' : 'New files for activation',
      group: 'Local files', values: sample => {
        const count = (sample as Trial)[key]
        return count === undefined ? [] : [count]
      }, format: bytes,
    }))
    const shown = group.some(trial => trial.initialFileBytes !== undefined)
      ? [...metrics.filter(metric => metric.group !== 'Transferred'), ...local] : metrics
    const rows = shown.map(metric => {
      const summaries = new Map(modes.map(mode =>
        [mode, summarize(group.filter(trial => trial.mode === mode).flatMap(metric.values))]))
      const label = el('th', { scope: 'row' }, metric.label)
      const row = el('tr', {}, label, ...modes.map(mode => cell(mode, metric, summaries)))
      return { metric, row }
    })
    const strips = el('tr', { className: 'strips' },
      el('th', { scope: 'row' }, 'Frames, latest trial', el('small', {}, 'Dashed line: 16.7 ms, or 60 fps')),
      ...latest.map(trial => el('td', {}, ...trial ? [strip(trial, top)] : ['–'])))
    const counted = el('tr', {}, el('th', { scope: 'row' }, 'Trials'),
      ...modes.map(mode => el('td', {}, String(group.filter(trial => trial.mode === mode).length))))
    const table = el('table', { className: 'compare' },
      el('caption', {}, group.length
        ? conditions.map(key => `${key[0].toUpperCase()}${key.slice(1)}: ${reported(group[0], key)}`).join(' · ')
        : 'No trials of this model yet'),
      el('thead', { className: 'sr' }, el('tr', {}, el('th', { scope: 'col' }, 'Median of live trials'),
        ...modes.map(mode => el('th', { scope: 'col' }, modeNames[mode])))),
      ...groupBy(rows, ({ metric }) => [metric.group]).map(items => el('tbody', {},
        ...items.map(item => item.row), ...items[0].metric.group === 'Rendering' && group.length ? [strips] : [])),
      el('tbody', {}, counted))
    return keepRoles(table)
  }

  function renderResults() {
    const { id } = current()
    const mine = trials.filter(trial => trial.model === id)
    const groups = groupBy(mine, trial => conditions.map(key => trial[key])).reverse()
    comparison.replaceChildren(...groups.length ? groups.map(sheet) : [el('p', { className: 'empty' }, 'No trials of this model yet. Run a comparison to see results from this browser.')])
    const latest = mine.at(-1)
    if (latest) gpu.replaceChildren(
      el('div', {}, el('dt', {}, 'GPU'), el('dd', {}, reported(latest, 'renderer'))),
      el('div', {}, el('dt', {}, 'Acceleration'), el('dd', {}, reported(latest, 'acceleration'))))
    else gpu.replaceChildren(el('div', {}, el('dt', {}, 'GPU'), el('dd', {}, 'Reported with the first trial')))
    if (!latest && !running) preview(id)
    log.hidden = !trials.length
    if (log.open) renderLog()
  }
  function renderLog() {
    const labels = new Map(trials.map(trial => [trial.model, trial.label]))
    logBody.replaceChildren(...samplesTable(trials, metrics, sample => labels.get(sample.model) ?? sample.model))
  }

  async function trial(mode: Mode): Promise<Failure | undefined> {
    const lab = getLab()
    const { stage } = bays.get(mode)!
    const canvas = el('canvas', { width, height })
    stage.replaceChildren(canvas)
    release()
    await pause()
    const recordedAt = new Date().toISOString()
    let tabHidden = document.hidden
    const watch = () => { tabHidden ||= document.hidden }
    document.addEventListener('visibilitychange', watch)
    const { model, close } = openCurrent()
    try {
      if (!lab) throw new Error('The measurement engine isn’t loaded.')
      held = true
      const sample: unknown = await lab.run(model, mode, canvas)
      const copy = freeze(canvas)
      if (!isSample(sample)) throw new Error('The engine returned an incomplete sample, so it was left out.')
      if (sample.model !== model.id || sample.mode !== mode) {
        throw new Error(`The engine answered for ${sample.model} with ${modeNames[sample.mode]}, so it was left out.`)
      }
      for (const image of [canvas, copy]) if (image) {
        image.role = 'img'
        image.ariaLabel = `${model.label} after activation with ${modeNames[mode]}`
      }
      if (copy) {
        stage.replaceChildren(copy)
        release()
      }
      trials.push({ ...sample, label: model.label, recordedAt, tabHidden })
    } catch (error) {
      release()
      const failure = { model: model.id, label: model.label, mode, recordedAt, error: message(error) }
      failures.push(failure)
      blank(mode, `Failed: ${failure.error}`, true)
      return failure
    } finally {
      document.removeEventListener('visibilitychange', watch)
      close()
    }
  }

  async function runAll() {
    const order = chosen(current()), total = trialsInput.valueAsNumber
    const before = { trials: trials.length, failures: failures.length }
    const broken = new Set<Mode>()
    running = true
    stopping = false
    for (const mode of modes) blank(mode, order.includes(mode) ? 'Waiting to run…' : 'Skipped')
    refresh()
    stop.disabled = false
    stop.focus()
    for (let index = 0; index < total && !stopping; index++) {
      // Rotate the order so no loader always goes first.
      for (let turn = 0; turn < order.length && !stopping; turn++) {
        const mode = order[(index + turn) % order.length]
        if (broken.has(mode)) continue
        say(`Trial ${index + 1} of ${total}: ${modeNames[mode]}. Keep this tab visible.`)
        if (await trial(mode)) broken.add(mode)
        renderResults()
      }
    }
    running = false
    refresh()
    run.focus()
    const done = trials.length - before.trials, failed = failures.length - before.failures
    const hidden = trials.slice(before.trials).filter(item => item.tabHidden).length
    say([
      stopping ? 'Stopped.' : 'Finished.', `${done} ${done === 1 ? 'trial' : 'trials'} recorded.`,
      failed && `Failed, so not repeated: ${[...broken].map(mode => modeNames[mode]).join(', ')}.`,
      hidden && `The tab was hidden during ${hidden}, so don’t trust those timings.`,
    ].filter(Boolean).join(' '))
  }

  byId('setup', HTMLFormElement).addEventListener('submit', event => {
    event.preventDefault()
    if (!running) void runAll()
  })
  stop.addEventListener('click', () => {
    stopping = true
    stop.disabled = true
    say('Stopping after this run…')
  })
  modelSelect.addEventListener('change', selectionChanged)
  log.addEventListener('toggle', () => { if (log.open) renderLog() })
  exportJSON.addEventListener('click', () => save('json', 'loader-live-trials', trials, { source: 'live', userAgent: navigator.userAgent, failures }))
  exportCSV.addEventListener('click', () => save('csv', 'loader-live-trials', trials, {}))
  clear.addEventListener('click', () => {
    trials = []
    failures = []
    selectionChanged()
    modelSelect.focus()
  })
  window.addEventListener('pagehide', release)
  selectionChanged()
}
