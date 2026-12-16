import { collect } from './observer'
import { viewer } from '../../tests/browser/client'

// Evaluated after the viewer, so observers were in place when it created its renderer.
const { open } = viewer
viewer.open = async (asset, mode) => {
  const begin = performance.now()
  const result = await open(asset, mode)
  window.diagnosis = { begin, ...collect() }
  return result
}

declare global { interface Window { diagnosis: { begin: number } & ReturnType<typeof collect> } }
