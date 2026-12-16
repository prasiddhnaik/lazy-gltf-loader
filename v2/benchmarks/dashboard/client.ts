import { getLab, isModel, isSample } from './contract'
import { mountLive } from './live'
import { mountRecorded } from './recorded'
import { byId, message } from './view'

async function list<T>(url: string, guard: (value: unknown) => value is T) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered with status ${response.status}.`)
  const body: unknown = await response.json()
  if (!Array.isArray(body)) throw new Error(`${url} isn’t a list.`)
  const valid = body.filter(guard)
  return { valid, rejected: body.length - valid.length }
}

const notices: string[] = []
function warn(text: string) {
  const notice = byId('notice', HTMLParagraphElement)
  notices.push(text)
  notice.textContent = notices.join(' ')
  notice.hidden = false
}

const [models, samples] = await Promise.allSettled([list('/models.json', isModel), list('/samples.json', isSample)])
if (models.status === 'rejected') warn(`The included models didn’t load, but you can use your own files. ${message(models.reason)}`)
else if (models.value.rejected) warn(`${models.value.rejected} entries in /models.json were left out because they’re incomplete.`)
const included = models.status === 'fulfilled' ? models.value.valid : []
mountLive(included, samples.status === 'fulfilled' ? samples.value.valid : [])

if (samples.status === 'fulfilled') mountRecorded(samples.value.valid, included, samples.value.rejected)
else {
  const text = document.createElement('p')
  text.className = 'empty failed'
  text.textContent = `Recorded runs didn’t load. ${message(samples.reason)} Reload the page to try again.`
  byId('ranges', HTMLDivElement).replaceChildren(text)
}

// The engine is its own module and may still be starting when this one runs.
function checkEngine() {
  if (!getLab()) warn('The measurement engine didn’t load, so live trials will fail. Recorded runs still work.')
}
if (document.readyState === 'complete') checkEngine()
else window.addEventListener('load', checkEngine, { once: true })
