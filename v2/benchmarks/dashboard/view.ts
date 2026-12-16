import { modeNames, type Mode, type Sample } from './contract'
import { count, ms, summarize, type Metric, type Summary } from './stats'

type Child = Node | string

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props)
  element.append(...children)
  return element
}

export function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = document.getElementById(id)
  if (!(element instanceof type)) throw new Error(`Missing #${id}`)
  return element
}

export const message = (error: unknown) => error instanceof Error && error.message ? error.message : String(error)

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value))
  return element
}

/** Colour never carries a loader's identity alone. Each one also has a shape. */
export function marker(mode: Mode) {
  const icon = svg('svg', { class: `marker ${mode}`, viewBox: '0 0 12 12', 'aria-hidden': 'true' })
  icon.append(mode === 'stock' ? svg('rect', { x: 1.5, y: 1.5, width: 9, height: 9, rx: 1 })
    : mode === 'lazy' ? svg('circle', { cx: 6, cy: 6, r: 5 })
      : svg('path', { d: 'M6 0 12 6 6 12 0 6Z' }))
  return icon
}

const percent = (value: number) => `${Math.min(100, Math.max(0, value * 100))}%`

export function bar(mode: Mode, share: number) {
  const fill = el('span', { className: `fill ${mode}` })
  fill.style.width = percent(share)
  const track = el('span', { className: 'bar' }, fill)
  track.ariaHidden = 'true'
  return track
}

/** Min to max, with the median and p95 marked. The same numbers sit beside it. */
export function range(mode: Mode, values: readonly number[], summary: Summary, top: number) {
  const plot = el('span', { className: `range ${mode}` })
  plot.ariaHidden = 'true'
  const add = (className: string, from: number, to = from) => {
    const mark = el('span', { className })
    mark.style.left = percent(from / top)
    if (to !== from) mark.style.width = percent((to - from) / top)
    plot.append(mark)
  }
  add('whisker', summary.min, summary.max)
  // Pooled frames would cover the summary, so only small sets show every value.
  if (values.length <= 40) for (const value of values) add('point', value)
  add('p95', summary.p95)
  add('median', summary.median)
  return plot
}

/** Frame times from one trial. Pointer and arrow keys read single frames. */
export function strip(sample: Sample, top: number) {
  const frames = sample.frameMs, summary = summarize(frames)
  if (!summary) return el('span', { className: 'none' }, 'No frames reported')
  const overall = `${count(summary.n)} frames, slowest ${ms(summary.max)}`
  const readout = el('span', { className: 'value' }, overall)
  const height = 48, last = Math.max(1, frames.length - 1)
  const y = (value: number) => height - Math.min(1, value / top) * (height - 2) - 1
  const plot = svg('svg', { viewBox: `0 0 ${last} ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' })
  const line = frames.length === 1 ? [frames[0], frames[0]] : frames
  plot.append(
    svg('line', { class: 'budget', x1: 0, x2: last, y1: y(1000 / 60), y2: y(1000 / 60) }),
    svg('polyline', { class: sample.mode, points: line.map((value, x) => `${x},${y(value)}`).join(' ') }),
  )
  const cursor = svg('line', { class: 'cursor', y1: 0, y2: height, visibility: 'hidden' })
  plot.append(cursor)
  const box = el('div', { className: 'plot', tabIndex: 0 }, plot)
  box.role = 'slider'
  box.ariaLabel = `${modeNames[sample.mode]} frame times`
  box.ariaValueMin = '1'
  box.ariaValueMax = String(frames.length)
  let at = 0
  function show(index: number) {
    at = Math.min(frames.length - 1, Math.max(0, index))
    cursor.setAttribute('x1', String(at))
    cursor.setAttribute('x2', String(at))
    cursor.setAttribute('visibility', 'visible')
    readout.textContent = `Frame ${at + 1}: ${ms(frames[at])}`
    box.ariaValueNow = String(at + 1)
    box.ariaValueText = readout.textContent
  }
  function reset() {
    cursor.setAttribute('visibility', 'hidden')
    readout.textContent = overall
  }
  box.ariaValueNow = '1'
  box.ariaValueText = overall
  box.addEventListener('pointermove', event => {
    const { left, width } = box.getBoundingClientRect()
    show(Math.round((event.clientX - left) / width * last))
  })
  box.addEventListener('pointerleave', reset)
  box.addEventListener('focus', () => { if (box.matches(':focus-visible')) show(at) })
  box.addEventListener('blur', reset)
  box.addEventListener('keydown', event => {
    const step = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, PageDown: at - 10, PageUp: at + 10, Home: 0, End: last }[event.key]
    if (step === undefined) return
    event.preventDefault()
    show(step)
  })
  return el('div', { className: 'strip' }, box, readout)
}

/** Small screens lay rows out as a grid, which drops the built-in table roles. */
export function keepRoles(table: HTMLTableElement) {
  table.role = 'table'
  for (const row of table.rows) {
    row.role = 'row'
    for (const cell of row.cells) cell.role = cell.tagName === 'TD' ? 'cell' : cell.scope === 'col' ? 'columnheader' : 'rowheader'
  }
  return table
}

const raw: readonly [string, (sample: Sample) => string][] = [
  ['Cache', s => s.cache || 'not reported'], ['Network', s => s.network || 'not reported'],
  ['Acceleration', s => s.acceleration || 'not reported'], ['Renderer', s => s.renderer || 'not reported'],
]

/** Plain table of raw samples. Long sets start short to keep the page responsive. */
export function samplesTable(samples: readonly Sample[], metrics: readonly Metric[], name: (sample: Sample) => string, limit = 100) {
  const value = (sample: Sample, metric: Metric) => {
    const summary = summarize(metric.values(sample))
    return summary ? metric.format(summary.median) : '–'
  }
  const numeric = (text: string) => el('td', { className: 'number' }, text)
  const row = (sample: Sample) => el('tr', {},
    el('th', { scope: 'row' }, name(sample)),
    el('td', {}, marker(sample.mode), ` ${modeNames[sample.mode]}`),
    ...metrics.map(metric => numeric(value(sample, metric))),
    ...raw.map(([, read]) => el('td', {}, read(sample))))
  const body = el('tbody', {}, ...samples.slice(0, limit).map(row))
  const head = ['Model', 'Loader', ...metrics.map(metric => metric.key === 'frameMs' ? 'Median frame time' : metric.label), ...raw.map(([label]) => label)]
  const table = el('table', { className: 'raw' },
    el('thead', {}, el('tr', {}, ...head.map(label => el('th', { scope: 'col' }, label)))), body)
  if (samples.length <= limit) return [table]
  const more = el('button', { type: 'button' }, `Show all ${count(samples.length)}`)
  more.addEventListener('click', () => {
    body.append(...samples.slice(limit).map(row))
    more.remove()
  })
  return [table, more]
}
