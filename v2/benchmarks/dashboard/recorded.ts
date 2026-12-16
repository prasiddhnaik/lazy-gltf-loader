import { modeNames, modes, type Model, type Sample } from './contract'
import { save } from './export'
import { conditions, count, groupBy, metrics, reported, summarize, type Condition, type Metric } from './stats'
import { byId, el, keepRoles, marker, range, samplesTable } from './view'

type Key = 'model' | 'mode' | Condition
const labels: Record<Key, string> = {
  model: 'Model', mode: 'Loader', cache: 'Cache', network: 'Network', acceleration: 'Acceleration', renderer: 'Renderer',
}
const keys = Object.keys(labels) as Key[]

const read = (sample: Sample, key: Key) => key === 'model' || key === 'mode' ? sample[key] : reported(sample, key)

export function mountRecorded(samples: readonly Sample[], models: readonly Model[], rejected: number) {
  const ranges = byId('ranges', HTMLDivElement)
  if (!samples.length) {
    ranges.replaceChildren(el('p', { className: 'empty' }, rejected
      ? `None of the ${count(rejected)} entries in /samples.json is a complete sample.`
      : 'No runs recorded yet. Once /samples.json holds samples, you can filter and compare them here.'))
    return
  }
  const form = byId('filters', HTMLFormElement), note = byId('metric-note', HTMLParagraphElement)
  const log = byId('recorded-log', HTMLDetailsElement), logBody = log.querySelector('.scroll')!
  const modelName = (id: string) => models.find(model => model.id === id)?.label ?? id
  const name = (key: Key, value: string) =>
    key === 'model' ? modelName(value) : key === 'mode' ? modeNames[value as Sample['mode']] : value
  // A filter with one choice would only repeat what every row already says.
  const choices = new Map(keys.map(key => {
    const found = new Set(samples.map(sample => read(sample, key)))
    return [key, key === 'mode' ? modes.filter(mode => found.has(mode)) : [...found]] as const
  }).filter(([, values]) => values.length > 1))

  const metricSelect = el('select', { name: 'metric' }, ...metrics.map(metric => el('option', { value: metric.key }, metric.label)))
  const selects = new Map([...choices].map(([key, values]) => {
    const select = el('select', { name: key }, el('option', { value: '' }, 'All'),
      ...values.map((value, index) => el('option', { value: String(index) }, name(key, value))))
    select.addEventListener('change', render)
    return [key, select] as const
  }))
  form.replaceChildren(
    el('label', { className: 'field' }, 'Measure ', metricSelect),
    ...[...selects].map(([key, select]) => el('label', { className: 'field' }, `${labels[key]} `, select)),
  )
  metricSelect.addEventListener('change', render)
  form.addEventListener('submit', event => event.preventDefault())
  form.hidden = log.hidden = false

  function filters(): Partial<Record<Key, string>> {
    return Object.fromEntries([...selects].flatMap(([key, { value }]) =>
      value === '' ? [] : [[key, choices.get(key)![Number(value)]]]))
  }
  const matching = () => {
    const active = Object.entries(filters()) as [Key, string][]
    return samples.filter(sample => active.every(([key, value]) => read(sample, key) === value))
  }

  function groupBody(group: Sample[], metric: Metric) {
    const rows = modes.flatMap(mode => {
      const runs = group.filter(sample => sample.mode === mode)
      const values = runs.flatMap(metric.values), summary = summarize(values)
      return runs.length ? [{ mode, runs, values, summary }] : []
    })
    const top = Math.max(0, ...rows.map(row => row.summary?.max ?? 0)) || 1
    const title = [modelName(group[0].model), ...conditions.filter(key => key !== 'renderer')
      .map(key => `${labels[key]}: ${reported(group[0], key)}`)].join(', ')
    const heading = el('tr', { className: 'group' },
      el('th', { scope: 'rowgroup', colSpan: 2 }, title, el('small', {}, reported(group[0], 'renderer'))),
      el('td', { className: 'scale' }, el('span', {}, '0'), el('span', {}, metric.format(top))),
      el('td', { colSpan: 4 }))
    return el('tbody', {}, heading, ...rows.map(({ mode, runs, values, summary }) => el('tr', {},
      el('th', { scope: 'row' }, marker(mode), ` ${modeNames[mode]}`),
      el('td', { className: 'number' }, count(runs.length)),
      el('td', { className: 'graphic' }, ...summary ? [range(mode, values, summary, top)] : []),
      ...(['median', 'p95', 'min', 'max'] as const).map(key =>
        el('td', { className: `number ${key}` }, summary ? metric.format(summary[key]) : '–')))))
  }

  function render() {
    const metric = metrics.find(({ key }) => key === metricSelect.value)!
    const matches = matching()
    note.textContent = [
      `${count(matches.length)} of ${count(samples.length)} runs match.`, metric.note,
      rejected && `${count(rejected)} incomplete ${rejected === 1 ? 'entry was' : 'entries were'} left out.`,
    ].filter(Boolean).join(' ')
    note.hidden = false
    for (const id of ['recorded-json', 'recorded-csv']) byId(id, HTMLButtonElement).disabled = !matches.length
    if (matches.length) {
      const head = ['Loader', 'Runs', 'Spread', 'Median', 'p95', 'Min', 'Max']
      ranges.replaceChildren(keepRoles(el('table', { className: 'ranges' },
        el('caption', {}, metric.label),
        el('thead', {}, el('tr', {}, ...head.map(label => el('th', { scope: 'col', className: label.toLowerCase() }, label)))),
        ...groupBy(matches, sample => [sample.model, ...conditions.map(key => sample[key])]).map(group => groupBody(group, metric)))),
      el('p', { className: 'key' }, 'Line: min to max. Solid mark: median. Upright tick: p95. Faint dots: single runs, when 40 or fewer.'))
    } else {
      const reset = el('button', { type: 'button' }, 'Reset filters')
      reset.addEventListener('click', () => {
        for (const select of selects.values()) select.value = ''
        render()
        metricSelect.focus()
      })
      ranges.replaceChildren(el('p', { className: 'empty' }, 'No recorded run matches these filters. ', reset))
    }
    if (log.open) renderLog()
    else logBody.replaceChildren()
  }
  function renderLog() {
    logBody.replaceChildren(...samplesTable(matching(), metrics, sample => modelName(sample.model)))
  }

  log.addEventListener('toggle', () => { if (log.open) renderLog() })
  for (const format of ['json', 'csv'] as const) {
    byId(`recorded-${format}`, HTMLButtonElement).addEventListener('click', () =>
      save(format, 'loader-recorded-runs', matching(), { source: 'recorded', filters: filters() }))
  }
  render()
}
