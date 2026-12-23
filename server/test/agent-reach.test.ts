import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { availableSearchTools } from '../src/tools/web.ts'
import { agentReachRuntime, runAgentReach, type AgentReachRequest } from '../src/tools/agent-reach.ts'

const video = 'https://www.youtube.com/watch?v=20SHvU2PKsM'
const post = 'https://www.reddit.com/r/astronomy/comments/abc123/example/'
const page = 'https://example.com/report'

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
const [channel,action] = args[0] === 'read' ? ['web','read'] : args, target = args.at(-1)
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
  const head = t.mock.method(agentReachRuntime, 'preflight', async (url: string) => ({
    res: new Response(null, { status: 200 }),
    url,
    body: '',
    bytes: Buffer.alloc(0),
  }))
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
  return { configure, run, calls, head, root, dataDir }
}

test('search launches only a fixed backend, passes a literal query and returns bounded scoped listings', async (t) => {
  const f = await fixture(t)
  await f.configure({
    items: [
      { url: 'http://127.0.0.1/private', title: 'Private' },
      { url: 'https://outside.org/', title: 'Outside' },
      { url: page, title: '  A\nreport ', text: 'z'.repeat(2000), raw: { key: 'never exposed' } },
      { url: page + '#fragment', title: 'Duplicate' },
    ],
  })
  const q = 'C++ & archives; --backend another'
  const result = await f.run(
    { channel: 'web', action: 'search', query: q, limit: 99 },
    { allowUrl: (u: string) => u.startsWith('https://example.com/') },
  )
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.items, [{ url: page, title: 'A report', text: 'z'.repeat(1200), kind: 'listing' }])
  const [call] = await f.calls()
  assert.deepEqual(call.args, ['web', 'search', '--backend', 'exa', '--timeout', '20', '--limit', '25', '--', q])
  assert.equal(call.home, call.cwd)
  assert.ok(!call.keys.some((k) => /proxy|cookie|qa_secret|api_key/i.test(k)))
  assert.ok(call.keys.includes('REACH_API_SUPERVISED'))
  await assert.rejects(access(call.home))
  assert.equal(f.head.mock.callCount(), 0)
})

test('the three readers distinguish verified page text, metadata and the selected subtitle track', async (t) => {
  const f = await fixture(t)
  for (const [channel, action, url, kind, backend] of [
    ['web', 'read', page, 'page', 'jina'],
    ['reddit', 'read', post, 'page', 'jina'],
    ['youtube', 'read', video, 'description', 'yt-dlp'],
    ['youtube', 'subtitle', video, 'subtitle', 'yt-dlp'],
  ] as const) {
    const r = await f.run({ channel, action, url, ...(action === 'subtitle' ? { lang: 'en,es' } : {}) })
    assert.equal(r.status, 'ok')
    assert.deepEqual(r.items, [
      { url, title: 'Read title', text: 'Read text', kind, ...(action === 'subtitle' ? { lang: 'en' } : {}) },
    ])
    assert.equal(r.backend, backend)
  }
  assert.equal(f.head.mock.callCount(), 2)
  const calls = await f.calls()
  assert.equal(new Set(calls.map((c) => c.home)).size, 4)
  assert.deepEqual(calls[1].args, ['read', '--backend', 'jina', '--timeout', '20', '--', post])
  assert.deepEqual(calls[0].args, ['web', 'read', '--backend', 'jina', '--timeout', '20', '--', page])
  assert.deepEqual(calls.at(-1)?.args.slice(-4), ['--lang', 'en,es', '--', video])
})

test('unavailable sandbox, administrative disable, untrusted actions, credentials and private addresses never launch', async (t) => {
  const f = await fixture(t)
  for (const [channel, action, url] of [
    ['x', 'search', page],
    ['web', 'setup', page],
    ['youtube', 'transcribe', video],
    ['reddit', 'subtitle', post],
    ['youtube', 'read', 'https://youtube.com/redirect?q=wrong'],
    ['reddit', 'read', 'https://other.org/comments/abc/'],
    ['web', 'read', 'http://127.0.0.1:8080/status'],
    ['web', 'read', 'http://[::ffff:127.0.0.1]/'],
    ['web', 'read', 'http://2130706433/status'],
    ['web', 'read', 'http://user:pass@example.org/'],
    ['web', 'read', 'https://example.org/?access_token=123'],
    ['web', 'read', 'https://example.org/private#token=123'],
  ])
    assert.equal((await f.run({ channel, action, url, query: 'x' } as AgentReachRequest)).status, 'invalid')
  assert.equal((await f.run({ channel: 'web', action: 'search', query: 'password: demo-test-mySecret321' })).status, 'invalid')
  const r = { channel: 'web', action: 'read', url: page } as const
  process.env.FARO_DISABLE_CLI_SEARCH = '1'
  assert.equal((await f.run(r)).status, 'unavailable')
  delete process.env.FARO_DISABLE_CLI_SEARCH
  t.mock.method(agentReachRuntime, 'available', async () => false)
  assert.equal((await f.run(r)).status, 'unavailable')
  assert.deepEqual(await f.calls(), [])
  assert.equal(f.head.mock.callCount(), 0)
})

test('HEAD scope and every redirect precede disclosure to the reader, access denials never fall through', async (t) => {
  const f = await fixture(t)
  f.head.mock.mockImplementation(async (_url, options, _bytes, scope) => {
    assert.equal(options?.method, 'HEAD')
    assert.equal(scope?.('https://other.org/outside'), false)
    assert.equal(scope?.('http://127.0.0.1/'), false)
    assert.equal(scope?.('https://example.com/?password=synthetic'), false)
    return { url: 'https://other.org/outside', res: new Response(), body: '', bytes: Buffer.alloc(0) }
  })
  const req = { channel: 'web', action: 'read', url: page } as const
  assert.equal((await f.run(req, { allowUrl: (u: string) => new URL(u).hostname === 'example.com' })).status, 'invalid')
  f.head.mock.mockImplementation(async () => ({
    url: page,
    res: new Response(null, { status: 403 }),
    body: '',
    bytes: Buffer.alloc(0),
  }))
  assert.equal((await f.run(req)).status, 'blocked')
  assert.deepEqual(await f.calls(), [])
})

test('an ok envelope containing the Reddit network wall is never cited, malformed envelopes and URL substitutions fail closed', async (t) => {
  const f = await fixture(t)
  const req = { channel: 'reddit', action: 'read', url: post } as const
  await f.configure({
    items: [
      {
        title: 'URL Source: ' + post,
        url: post,
        text: 'You’ve been blocked by network security.\n\nTo continue, log in to your Reddit account or use your developer token',
      },
    ],
  })
  assert.deepEqual(await f.run(req), { channel: 'reddit', action: 'read', backend: 'jina', items: [], status: 'blocked' })
  for (const body of [
    { schema_version: 2 },
    { channel: 'reddit' },
    { backend: 'exa' },
    { items: [{ url: post.replace('abc123', 'bbb123'), title: 'Other', text: 'Report' }] },
  ]) {
    await f.configure(body)
    assert.equal((await f.run(req)).status, 'unavailable')
  }
  for (const mode of ['malformed', 'huge']) {
    await f.configure({}, mode)
    assert.equal((await f.run(req)).status, 'unavailable')
  }
  await f.configure({ ok: false, backend: null, error: { code: 'NOT_FOUND', message: 'gone' }, items: [] })
  assert.equal((await f.run(req)).status, 'empty')
  // An index without rows, or without rows of that site, found nothing: it is not out of service.
  for (const [channel, message, status] of [
    ['web', 'Exa returned no recognizable search results', 'empty'],
    ['reddit', 'Public web returned no usable content in the requested scope', 'empty'],
    ['web', 'connection reset by peer', 'unavailable'],
  ] as const) {
    await f.configure({ ok: false, backend: null, error: { code: 'UPSTREAM_BROKEN', message }, items: [] })
    assert.equal((await f.run({ channel, action: 'search', query: 'orchards' })).status, status, message)
  }
})

test('caller abort kills the process group; timeout is reported and isolated profiles are removed', async (t) => {
  const f = await fixture(t)
  const r = { channel: 'youtube', action: 'read', url: video } as const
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

test('429 preserves the wait across isolated profiles and across the Web/Reddit search provider', async (t) => {
  const f = await fixture(t)
  await f.configure({
    ok: false,
    backend: null,
    error: { code: 'RATE_LIMITED', message: 'HTTP 429', hint: 'Wait 187 seconds before retrying this channel.' },
    items: [],
  })
  assert.equal((await f.run({ channel: 'reddit', action: 'search', query: 'orchards' })).retryAfterSeconds, 187)
  assert.equal((await f.run({ channel: 'web', action: 'search', query: 'weekends' })).status, 'rate-limited')
  const originals = [{ name: 'web_search', description: '', parameters: { properties: { query: {} } } }]
  assert.equal(availableSearchTools(originals), originals, 'another index can still serve the live chat')
  assert(!('source' in originals[0]!.parameters.properties))
  t.mock.method(Date, 'now', () => Number.MAX_SAFE_INTEGER)
  assert.equal(availableSearchTools(originals), originals)
  assert.equal((await f.calls()).length, 1)
})

test('a bounded Web read starts at the actual article heading beyond site navigation', async (t) => {
  const f = await fixture(t)
  const lead = '[Site menu](https://example.com/menu)\n'.repeat(600)
  const title = 'Community rainfall report'
  const quoted = ['````md', '```', '# ' + title, 'Not the article', '````', ''].join('\n')
  const lookup = async (text: string, name = title + ' — Weather service') => {
    await f.configure({ items: [{ url: page, title: name, text }] })
    return f.run({ channel: 'web', action: 'read', url: page })
  }
  for (const heading of ['# ' + title, title + '\r\n================']) {
    const body = heading + '\n\nRainfall rose by 7 mm.\n' + 'Records follow. '.repeat(1200)
    const result = await lookup(lead + quoted + body)
    assert.equal(result.status, 'ok')
    assert.equal(result.items[0]?.kind, 'page')
    assert.equal(result.items[0]?.text, body.slice(0, 16000))
    assert.equal(result.items[0]?.url, page)
  }
  const short = 'Introduction\n\n# ' + title + '\n\nRain was measured.'
  assert.equal((await lookup(short)).items[0]?.text, short)
  const plain = 'The original opening.\n' + lead + quoted + '## ' + title + '\n# Other report\nAn unrelated section.'
  assert.equal((await lookup(plain)).items[0]?.text, plain.slice(0, 16000))
  assert.equal((await lookup('Access denied.\n' + lead + '# ' + title + '\n\nPreview')).status, 'blocked')
  assert.equal((await lookup(lead + '# ' + title + '\n\nVerify you are human.')).status, 'blocked')
  const privateNote = 'password: demo-test-mySecret321'
  assert.deepEqual((await lookup(privateNote + '\n' + lead + '# ' + title + '\n\nSafe passage.')).items, [])
  assert.deepEqual((await lookup(lead + '# ' + title + '\n\n' + privateNote)).items, [])
})
