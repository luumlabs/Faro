import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { agentReachRuntime, runAgentReach, type AgentReachRequest } from '../src/tools/agent-reach.ts'

const video = 'https://www.youtube.com/watch?v=20SHvU2PKsM'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'faro-agent-reach-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'pkg'),
    dataDir = join(dir, 'server'),
    bin = join(root, 'bin')
  await mkdir(bin, { recursive: true })
  const entry = join(bin, 'agent-reach')
  await writeFile(
    entry,
    `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const root = path.dirname(__dirname), args = process.argv.slice(2)
const [channel,action] = args, target = args.at(-1)
const settings = JSON.parse(fs.readFileSync(path.join(root, 'input')))
fs.appendFileSync(path.join(root, 'calls'), JSON.stringify({args, home:process.env.HOME, keys:Object.keys(process.env), cwd:process.cwd()}) + '\\n')
const env = {schema_version:1, ok:true, channel, action, backend:args[args.indexOf('--backend') + 1], error:null,
 items: [{title:'Read title', url:target, text:'Read text', raw:{lang:'en'}}], meta:{}, ...settings.envelope}
if (settings.mode === 'wait') {
 const sub = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio:'ignore'})
 fs.writeFileSync(path.join(root,'pid'),String(sub.pid))
 setInterval(()=>{},1000)
} else if (settings.mode === 'huge') process.stdout.write('a'.repeat(2400000))
else {process.stdout.write(settings.mode === 'malformed' ? '{' : JSON.stringify(env));process.exitCode = env.ok ? 0 : 1}
`,
    { mode: 0o700 },
  )
  t.mock.method(agentReachRuntime, 'executable', () => entry)
  t.mock.method(agentReachRuntime, 'available', async () => true)
  t.mock.method(
    agentReachRuntime,
    'box',
    (args: string[], policy: { thirdParty: boolean; network: string; inner: unknown[] }) => {
      assert.equal(policy.thirdParty, true)
      assert.equal(policy.network, 'internet')
      assert.deepEqual(policy.inner, [{ path: root, write: false }])
      return { command: args[0], args: args.slice(1) }
    },
  )
  t.mock.property(process, 'env', {
    ...process.env,
    FARO_DISABLE_CLI_SEARCH: '0',
    FARO_QA_SECRET: 'test-only',
    YOUTUBE_COOKIES: 'sensitive',
    HTTPS_PROXY: 'do-not-send',
  })
  const configure = (envelope: Record<string, unknown> = {}, mode = '') =>
    writeFile(join(root, 'input'), JSON.stringify({ envelope, mode }))
  const calls = async (): Promise<{ args: string[]; home: string; keys: string[]; cwd: string }[]> =>
    (await readFile(join(root, 'calls'), 'utf8').catch(() => ''))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((s) => JSON.parse(s))
  const run = (r: AgentReachRequest, opts = {}) => runAgentReach(r, { dataDir, ...opts })
  await configure()
  return { configure, run, calls, root, dataDir }
}

test('a search passes its words as they are and gives back the videos, each once and clean', async (t) => {
  const f = await fixture(t)
  await f.configure({
    items: [
      { url: 'http://127.0.0.1/private', title: 'Private' },
      { url: 'https://outside.org/', title: 'Outside' },
      { url: 'https://youtu.be/20SHvU2PKsM', title: '  A\ntour ', author: 'Vega', published_at: '2026-03-10', text: 'z'.repeat(2000), raw: { key: 'never exposed' } },
      { url: video + '&t=20', title: 'Duplicate' },
    ],
  })
  const q = 'C++ & archives; --backend another'
  const result = await f.run({ action: 'search', query: q, limit: 99 })
  assert.deepEqual(result, { status: 'ok', items: [{ url: video, title: 'A tour', author: 'Vega', published: '2026-03-10', text: 'z'.repeat(1200), kind: 'listing' }] })
  const [call] = await f.calls()
  assert.deepEqual(call!.args, ['youtube', 'search', '--backend', 'yt-dlp', '--timeout', '20', '--limit', '25', '--', q])
  assert.equal(call!.home, call!.cwd)
  assert.ok(!call!.keys.some((k) => /proxy|cookie|qa_secret|api_key/i.test(k)))
  assert.ok(call!.keys.includes('REACH_API_SUPERVISED'))
  await assert.rejects(access(call!.home))
})

test('a video gives what it says it is about, or all that is said in it, in the language of the base', async (t) => {
  const f = await fixture(t)
  const said = 'And then the lighthouse keeper answered.\n'.repeat(3000).trim()
  await f.configure({ items: [{ title: 'Read title', url: video, text: said, raw: { lang: 'en' } }] })
  const item = { url: video, title: 'Read title', text: said }
  assert.deepEqual(await f.run({ action: 'read', url: 'https://youtu.be/20SHvU2PKsM' }), { status: 'ok', items: [{ ...item, kind: 'description' }] })
  assert.deepEqual(await f.run({ action: 'subtitle', url: video, lang: 'en' }), { status: 'ok', items: [{ ...item, kind: 'subtitle', lang: 'en' }] })
  await f.run({ action: 'subtitle', url: video })
  const calls = await f.calls()
  assert.equal(new Set(calls.map((c) => c.home)).size, 3)
  assert.deepEqual(calls[0]!.args, ['youtube', 'read', '--backend', 'yt-dlp', '--timeout', '20', '--', video])
  assert.deepEqual(calls.slice(1).map((c) => c.args.slice(-4)), [['--lang', 'en', '--', video], ['--lang', 'es', '--', video]])
  await f.configure({ items: [{ title: 'Read title', url: video, text: null }] })
  assert.equal((await f.run({ action: 'read', url: video })).status, 'empty')
})

test('without its sandbox, with the search turned off or for an address that is not a video nothing is launched', async (t) => {
  const f = await fixture(t)
  for (const url of ['https://youtube.com/redirect?q=wrong', 'https://www.youtube.com/@vega', 'https://example.org/report', 'http://127.0.0.1:8080/watch?v=20SHvU2PKsM',
    'https://user:pass@www.youtube.com/watch?v=20SHvU2PKsM', video + '&access_token=123']) assert.equal((await f.run({ action: 'read', url })).status, 'invalid', url)
  assert.equal((await f.run({ action: 'search', query: 'password: demo-test-mySecret321' })).status, 'invalid')
  const r = { action: 'read', url: video } as const
  process.env.FARO_DISABLE_CLI_SEARCH = '1'
  assert.equal((await f.run(r)).status, 'unavailable')
  delete process.env.FARO_DISABLE_CLI_SEARCH
  t.mock.method(agentReachRuntime, 'available', async () => false)
  assert.equal((await f.run(r)).status, 'unavailable')
  assert.deepEqual(await f.calls(), [])
})

test('a wall, an answer that cannot be read and another video in place of the asked one are never given', async (t) => {
  const f = await fixture(t)
  const req = { action: 'subtitle', url: video } as const
  await f.configure({ items: [{ title: 'Just a moment...', url: video, text: 'Verify you are human' }] })
  assert.deepEqual(await f.run(req), { items: [], status: 'blocked' })
  for (const body of [{ schema_version: 2 }, { channel: 'web' }, { action: 'read' }, { items: [{ url: video.replace('20S', '30S'), title: 'Other', text: 'Report' }] }]) {
    await f.configure(body)
    assert.equal((await f.run(req)).status, 'unavailable', JSON.stringify(body))
  }
  for (const mode of ['malformed', 'huge']) {
    await f.configure({}, mode)
    assert.equal((await f.run(req)).status, 'unavailable')
  }
  for (const [code, message, status] of [
    ['NOT_FOUND', 'no subtitles in es for this video', 'empty'], ['PLATFORM_BLOCKED', 'Sign in to confirm', 'blocked'], ['TIMEOUT', 'yt-dlp did not finish', 'timeout'],
    ['UPSTREAM_BROKEN', 'HTTP Error 403: Forbidden', 'blocked'], ['UPSTREAM_BROKEN', 'connection reset by peer', 'unavailable'],
  ] as const) {
    await f.configure({ ok: false, backend: null, error: { code, message }, items: [] })
    assert.equal((await f.run(req)).status, status, message)
  }
})

test('caller abort kills the process group; timeout is reported and isolated profiles are removed', async (t) => {
  const f = await fixture(t)
  const r = { action: 'read', url: video } as const
  await f.configure({}, 'wait')
  const controller = new AbortController()
  const pending = f.run(r, { signal: controller.signal })
  let pid: number | undefined
  for (let i = 0; i < 100 && !pid; i++) {
    pid = Number(await readFile(join(f.root, 'pid'), 'utf8').catch(() => '')) || undefined
    if (!pid) await new Promise((r) => setTimeout(r, 20))
  }
  assert.ok(pid)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  let live = true
  for (let i = 0; i < 100 && live; i++) {
    try {
      process.kill(pid, 0)
      await new Promise((r) => setTimeout(r, 20))
    } catch {
      live = false
    }
  }
  assert.equal(live, false)
  assert.equal((await f.run(r, { timeoutMs: 120 })).status, 'timeout')
  assert.deepEqual(await readdir(join(f.dataDir, 'sandbox')), [])
})

test('once YouTube has had enough, nobody asks it again for a minute', async (t) => {
  const f = await fixture(t)
  await f.configure({ ok: false, backend: null, error: { code: 'RATE_LIMITED', message: 'HTTP Error 429: Too Many Requests' }, items: [] })
  assert.equal((await f.run({ action: 'search', query: 'orchards' })).status, 'rate-limited')
  await f.configure()
  assert.equal((await f.run({ action: 'read', url: video })).status, 'rate-limited')
  assert.equal((await f.calls()).length, 1)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 61_000)
  assert.equal((await f.run({ action: 'read', url: video })).status, 'ok')
})
