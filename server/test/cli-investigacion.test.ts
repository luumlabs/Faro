import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../src/cli/faro-research.ts', import.meta.url))
const data = (s: string) => 'data:text/javascript,' + encodeURIComponent(s)
// Replace the shared adapter at the module boundary. This exercises CLI parsing, dispatch, exit code and JSON
// without installing a binary, reaching public services or touching the person's settings.
const adapter = data(`
  export async function runAgentReach(request, options) {
    if (process.env.FARO_QA_NO_CALL) throw Error('Unexpected lookup')
    return {channel:request.channel,action:request.action,status:process.env.FARO_QA_STATUS??'ok',
      items:[{title:'Fixture',kind:'listing',text:request.query??request.url,url:'https://fixture.example/item'}],
      args:request, scratch:options.dataDir}
  }
`)
const preload = data(`
  import {registerHooks} from 'node:module'
  registerHooks({resolve(spec, ctx, next) {return spec==='../tools/agent-reach.ts'
    ? {url:${JSON.stringify(adapter)},shortCircuit:true} : next(spec,ctx)}})
  setInterval(()=>{},60000)
`)
const run = (args: string[], env: Record<string,string> = {}) => spawnSync(process.execPath, ['--import', preload, cli, ...args], {
  env:{...process.env,...env},encoding:'utf8', timeout:5000, maxBuffer:512*1024,
})

test('the CLI dispatches to the same read-only Agent Reach entry point as the chat and flushes its output', () => {
  for(const [argv,expected] of [
    [['web','sunrise','--limit','3'],{channel:'web',action:'search',query:'sunrise',limit:3}],
    [['web','read','https://example.org/paper'],{channel:'web',action:'read',url:'https://example.org/paper'}],
    [['youtube','subtitle','https://www.youtube.com/watch?v=20SHvU2PKsM','--lang=en'],{channel:'youtube',action:'subtitle',url:'https://www.youtube.com/watch?v=20SHvU2PKsM',lang:'en'}],
    [['reddit','thread','https://www.reddit.com/r/ceramics/comments/abc123/'],{channel:'reddit',action:'read',url:'https://www.reddit.com/r/ceramics/comments/abc123/'}],
  ] as const) {
    const p=run([...argv,'--json'])
    assert.equal(p.status,0,p.error?.message??p.stderr)
    const r=JSON.parse(p.stdout)
    assert.equal(r.ok,true)
    assert.deepEqual(r.args,expected)
    assert.equal(existsSync(r.scratch),false)
  }
})

test('obsolete scope, cost and subreddit filters fail before the query can reach any provider', () => {
  for(const argv of [
    ['web','orbit','--query','other'],['web','orbit','--scale','deep'],['web','orbit','--domains','example.org'],
    ['web','orbit','--scan-pages','0'],['web','orbit','--extract','0'],['web','orbit','--private'],['web','orbit','--limit','11'],
    ['reddit','search','orbit','--sub','space'],['reddit','comments','orbit'],['web','read','/private/something'],
  ]){
    const p=run(argv,{FARO_QA_NO_CALL:'1'})
    assert.equal(p.status,2,JSON.stringify(argv))
    assert.equal(p.stdout,'')
    assert.doesNotMatch(p.stderr,/Unexpected lookup/)
  }
})

test('an unsupported search language fails before the provider is called', () => {
  const p = run(['web', 'example', '--lang=en'], { FARO_QA_NO_CALL: '1' })
  assert.equal(p.status, 2)
  assert.match(p.stderr, /subtítulos/)
})

test('the CLI keeps a genuine empty result distinct from a source that declined the request', () => {
  for(const status of ['empty','blocked','rate-limited','timeout']){
    const p=run(['web','daylight','--json'],{FARO_QA_STATUS:status})
    const r=JSON.parse(p.stdout)
    assert.equal(p.status,status==='empty'?0:1)
    assert.equal(r.status,status)
    assert.equal(r.ok,status==='empty')
  }
})
