import type { Model } from './contract'
import { fromDrop, fromInput, inspect, inspectHalf, isModelFile, open, type Entry, type Opened, type Own } from './files'
import { byId, el, message } from './view'

/** The "Your own files" panel. Reports a new model whenever the choice changes. */
export function mountOwn(changed: () => void) {
  const panel = byId('own', HTMLDivElement), fields = byId('own-fields', HTMLFieldSetElement)
  const drop = byId('drop', HTMLDivElement), state = byId('own-state', HTMLParagraphElement)
  const main = byId('main', HTMLSelectElement), mainField = byId('main-field', HTMLLabelElement)
  const part = byId('part', HTMLSelectElement), swap = byId('swap', HTMLInputElement)
  const pairState = byId('pair-state', HTMLParagraphElement)
  const halves = { base: byId('base', HTMLInputElement), detail: byId('detail', HTMLInputElement) }
  const pickers = [byId('pick-files', HTMLInputElement), byId('pick-folder', HTMLInputElement)]

  let entries: Entry[] = []
  let own: Own = { optional: '', swap: false }
  // Trials of different files must not share a median, so each choice gets an ID.
  let revision = 0, reading = 0

  function say(element: HTMLElement, text: string, failed = false) {
    element.textContent = text
    element.classList.toggle('failed', failed)
  }
  function update(next: Partial<Own>) {
    own = { ...own, ...next }
    revision++
    changed()
  }
  function showParts() {
    const { source } = own, parts = source?.parts ?? []
    part.replaceChildren(el('option', { value: '' }, !source ? 'Choose a model first'
      : source.kind === 'glb' ? 'Not available for a GLB'
        : parts.length ? 'None (stock only)' : 'No part with a unique name'),
    ...parts.map(name => el('option', { value: name }, name)))
    part.disabled = !parts.length
  }

  async function load(entry: Entry | undefined) {
    const turn = ++reading
    update({ source: undefined, optional: '' })
    showParts()
    if (!entry) return say(state, entries.length ? 'No .gltf or .glb among these files.' : '', true)
    say(state, `Reading ${entry.path}…`)
    try {
      const source = await inspect(entry, entries)
      if (turn !== reading) return
      const { size } = new Set(source.sidecars.values())
      const ready = `${entry.path} is ready${size ? ` with ${size} linked ${size === 1 ? 'file' : 'files'}` : ''}.`
      say(state, source.restriction ? ready + ' ' + source.restriction : ready)
      update({ source })
      showParts()
    } catch (error) {
      if (turn === reading) say(state, message(error), true)
    }
  }
  async function add(added: Entry[]) {
    if (!added.length) return
    // A new model replaces the current one. Otherwise files add up, in any order.
    const kept = added.some(isModelFile) && entries.some(isModelFile) ? [] : entries
    const current = kept.some(isModelFile) ? Number(main.value) : 0
    entries = [...new Map([...kept, ...added].map(entry => [entry.path, entry])).values()]
    const found = entries.filter(isModelFile)
    main.replaceChildren(...found.map((entry, index) => el('option', { value: String(index) }, entry.path)))
    main.value = String(current)
    mainField.hidden = found.length < 2
    await load(found[current])
  }

  for (const picker of pickers) picker.addEventListener('change', () => {
    const added = fromInput(picker.files ?? [])
    picker.value = ''
    void add(added)
  })
  main.addEventListener('change', () => void load(entries.filter(isModelFile)[Number(main.value)]))
  part.addEventListener('change', () => update({ optional: part.value }))
  swap.addEventListener('change', () => update({ swap: swap.checked }))

  const pairTurn = { base: 0, detail: 0 }, pairErrors = { base: '', detail: '' }
  for (const half of ['base', 'detail'] as const) halves[half].addEventListener('change', async () => {
    const turn = ++pairTurn[half], file = halves[half].files?.[0]
    pairErrors[half] = ''
    update({ [half]: undefined })
    try {
      const checked = file && await inspectHalf(file)
      if (turn !== pairTurn[half]) return
      if (checked) update({ [half]: checked })
    } catch (error) {
      if (turn !== pairTurn[half]) return
      pairErrors[half] = message(error)
    }
    showPair()
  })
  function showPair() {
    const error = [pairErrors.base, pairErrors.detail].filter(Boolean).join(' ')
    const { base, detail } = own
    say(pairState, error || (base && detail ? 'Both files are ready.'
      : base ? 'Add the detail GLB to run this loader.' : detail ? 'Add the base GLB to run this loader.' : ''), !!error)
  }

  // A file dropped beside the target would otherwise replace the page.
  for (const type of ['dragover', 'drop'] as const) window.addEventListener(type, event => event.preventDefault())
  drop.addEventListener('dragover', () => drop.classList.add('over'))
  drop.addEventListener('dragleave', () => drop.classList.remove('over'))
  drop.addEventListener('drop', event => {
    drop.classList.remove('over')
    if (fields.disabled || !event.dataTransfer) return
    fromDrop(event.dataTransfer).then(add, error => say(state, `Couldn’t read the dropped files. ${message(error)}`, true))
  })

  byId('clear-own', HTMLButtonElement).addEventListener('click', () => {
    entries = []
    reading++
    for (const half of ['base', 'detail'] as const) {
      pairTurn[half]++
      pairErrors[half] = halves[half].value = ''
    }
    swap.checked = false
    mainField.hidden = true
    update({ source: undefined, optional: '', swap: false, base: undefined, detail: undefined })
    say(state, '')
    showParts()
    showPair()
  })
  showParts()

  const id = () => `local-${revision}`
  function label() {
    const name = own.source?.entry.path ?? (own.base && own.detail ? `${own.base.name} + ${own.detail.name}` : 'Your files')
    return own.optional ? `${name}, optional ${own.optional}` : name
  }
  return {
    show(visible: boolean) { panel.hidden = !visible },
    lock(locked: boolean) { fields.disabled = locked },
    /** Enough to tell which loaders can run. The names stand in for URLs. */
    preview: (): Model => ({
      id: id(), label: label(), url: own.source?.entry.path ?? '',
      optional: own.source?.kind === 'gltf' ? own.optional : '', swap: own.swap,
      ...own.base && own.detail && { base: own.base.name, detail: own.detail.name },
    }),
    open: (): Opened => open(own, id(), label()),
  }
}
