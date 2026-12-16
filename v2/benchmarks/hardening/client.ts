import { download } from '../dashboard/export'
import { fixtures, type Model } from './catalog'
import { start } from './probe'

const get = <T extends HTMLElement = HTMLButtonElement>(id:string) => document.getElementById(id) as T
const select = get<HTMLSelectElement>('model')
const count = get<HTMLSelectElement>('count')
const progress = document.querySelector('progress')!
const preview = document.querySelector('canvas')!.getContext('2d')!
const status = get('status')
const rows: Awaited<ReturnType<Awaited<ReturnType<typeof start>>['run']>> = []
let stop = false
let running = false
function usage(id:string, stats?: {geometries:number;textures:number}) {
  get(id+'G').textContent = stats?.geometries.toString() ?? '–'
  get(id+'T').textContent = stats?.textures.toString() ?? '–'
}

async function run(n:number) {
  if (running) return
  running = true
  stop = false
  rows.length = 0
  select.disabled = count.disabled = get('start').disabled = get('save').disabled = true
  get('stop').disabled = false
  status.classList.remove('failed')
  progress.max = n
  progress.value = 0
  get('total').textContent = '0 / '+n
  for(const id of ['failed','aborted','renderer','caption']) get(id).textContent='–'
  for(const id of ['base','load','free']) usage(id)
  preview.clearRect(0,0,480,320)
  const model = fixtures[select.value as Model]
  status.textContent='Opening '+model.label+'…'
  const canvas = document.createElement('canvas')
  let active: Awaited<ReturnType<typeof start>> | undefined
  try {
    active = await start(model,canvas)
    usage('base',active.baseline)
    get('renderer').textContent = active.gpu
    get('details').textContent = model.animated
      ? 'The initial scene contains no visible mesh. Each cycle loads the character and samples a pose 37% of the way through the selected clip.'
      : 'The body stays visible in the scene. Each cycle loads the interior and seat, then releases both.'
    while (!stop && rows.length<n) {
      status.textContent='Checking load, remount and release…'
      const [row]=await active.run(1,async ()=>{
        preview.clearRect(0,0,480,320)
        preview.drawImage(canvas,0,0)
      })
      active.resetBindings()
      active.inspect(true)
      rows.push(row)
      usage('load',row.loaded)
      usage('free',row.released)
      get('failed').textContent=String(row.failed)
      get('aborted').textContent=String(row.aborted)
      get('caption').textContent=(active.clips[row.index] ?? model.label)+' · Frame before release'
      get('total').textContent=rows.length+' / '+n
      progress.value=rows.length
      await new Promise(requestAnimationFrame)
    }
    status.textContent=rows.length===n ? (n===1?'Preview passed.':'All cycles passed.') : 'Stopped after the current cycle.'
  } catch(error) {
    status.textContent=String(error)
    status.classList.add('failed')
  } finally {
    active?.close()
    running = false
    select.disabled = count.disabled = get('start').disabled = false
    get('stop').disabled = true
    get('save').disabled = rows.length === 0
  }
}

get('start').onclick = () => run(Number(count.value))
get('stop').onclick = () => {stop = true}
select.onchange = () => run(1)
get('save').onclick = () => download('endurance.json','application/json',JSON.stringify({
  model:select.value,renderer:get('renderer').textContent,status:status.textContent,
  requested:progress.max,completed:rows.length,rows,
},null,2))

const available = await (await fetch('/characters.json')).json()
get('prepare').hidden = available
for(const [id,f] of Object.entries(fixtures)) {
  if (available || !f.animated) select.add(new Option(f.label,id))
}
await run(1)
