// Native Safari uses Apple's WebDriver, never Playwright WebKit. Exit 2
// distinguishes an unavailable native target from a test pass or failure.
import assert from 'node:assert/strict'
import { fixtures } from './catalog'
import { packedServer } from './server'
import type {} from './driver'

const output = 'output/hardening/safari-' + Date.now() + '.json'
async function record(data:object) {
  await Bun.write(output, JSON.stringify(data,null,2)+'\n')
  console.log(output)
}

async function run() {
  const executable = Bun.which('safaridriver')
  if (!executable) {
    console.error('Skipped native Safari. No safaridriver.')
    await record({status:'skipped',reason:'safaridriver not installed'})
    process.exitCode=2
    return
  }
  const version = Bun.spawnSync([executable,'--version']).stdout.toString().trim()
  const socket = Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()})
  const url = socket.url
  await socket.stop(true)
  let child: Bun.Subprocess | undefined
  let session = ''
  const results = []
  const {url:page,server,sha256}=await packedServer()
  async function command(path:string,data?:object) {
    const res = await fetch(url+path,{
      method:data ? 'POST':'GET',headers:{'Content-Type':'application/json'},
      body:data && JSON.stringify(data),signal:AbortSignal.timeout(125000),
    })
    const {value} = await res.json()
    if (!res.ok) throw Error(res.status+' '+value.message)
    return value
  }
  try {
    child = Bun.spawn([executable,'-p',url.port],{stderr:'inherit'})
    for(let i=0;i<40;i++) {
      if (await command('status').then(()=>true,()=>false)) break
      await Bun.sleep(125)
    }
    const created = await command('session',{capabilities:{alwaysMatch:{browserName:'safari'}}})
    session = 'session/' + created.sessionId
    assert.equal(created.capabilities.browserName.toLowerCase(),'safari')
    await command(session+'/timeouts',{script:120000})
    await command(session+'/url',{url:page})
    for (const id of Object.keys(fixtures)) {
      const result = await command(session+'/execute/async',{
        args:[id],script:`
          const [id,done] = arguments
          const api = window.hardening
          ;(async () => {
            const initial = await api.open(id)
            const rows = await api.run(50)
            const state = api.inspect(true)
            api.close()
            return {initial,rows,state}
          })().then(done,e=>done({error:String(e)}))
        `,
      })
      if(result.error) throw Error(result.error)
      const {count,failed,aborted}=result.state
      assert.deepEqual([count,failed,aborted],[50,13,13])
      assert.equal(result.rows.length,50)
      results.push({id,...result})
    }
    await record({status:'passed',version,sha256,results})
  } catch(error) {
    const reason = String(error)
    const skipped = !session && /Allow remote automation/i.test(reason)
    await record({status:skipped?'skipped':'failed',version,reason,sha256,results})
    console.error(reason)
    process.exitCode = skipped ? 2 : 1
  } finally {
    if (session) await fetch(url+session,{method:'DELETE',signal:AbortSignal.timeout(8000)}).catch(()=>{})
    child?.kill()
    await child?.exited
    server.stop(true)
  }
}
await run()
