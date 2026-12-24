import assert from 'node:assert/strict'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { createConversation } = await import('../src/agents/conversations.ts')
const { localStt } = await import('../src/services/local-stt.ts')
const { deskSpeech } = await import('../src/services/companion-speech.ts')
const { leavePanel, openPanel } = await import('../src/services/companion-live.ts')
const { previewDictation } = await import('../src/services/preview-dictation.ts')
const { reportAvailability } = await import('../src/services/availability.ts')
const { sandboxAvailable } = await import('../src/tools/seatbelt.ts')

const boxed = sandboxAvailable() ? {} : { skip: 'No local sandbox' }
const admin = 'a'.repeat(32), strong = 's'.repeat(32)
const proof = createHmac('sha256', strong).update('faro:companion:v1').digest('hex')
const pcm = (frames: number) => Buffer.alloc(frames * 1024, 12).toString('base64')
/** A phone is told how much one packet may bring. */
const open = { ready: true, packet: 256_000 }

// Exercise the real worker and its pipe protocol with a tiny fake model and no microphone, app or provider.
async function fixture(t: TestContext, host: 'app' | 'server' = 'app') {
  const root = mkdtempSync(join(tmpdir(), 'faro-panel-speech-'))
  const dataDir = join(root, 'data')
  const app = new App({ dataDir, realMac: true, host })
  const agent = app.agents.create({ template: 'main', provider: 'none', model: 'none' })
  const id = createConversation(app.db, agent.id, 'chat', '', true, { bank: 0, tainted: false, deferPublish: true }).id
  const path = '/api/companion/speech'
  const key = randomUUID()
  const lock = (locked: boolean) => reportAvailability(app, app, 1, { mode: 'working', holding: true, suspended: false, locked, error: false, onBattery: false })
  lock(false)
  const model = join(dataDir, 'models', 'parakeet')
  mkdirSync(model, { recursive: true })
  const weights = join(model, 'tokens.txt')
  const files = [{ name: 'tokens.txt', bytes: 2, sha256: createHash('sha256').update('ok').digest('hex'), url: 'https://invalid.test/model' }]
  const worker = join(root, 'worker.cjs')
  copyFileSync(new URL('../src/services/sensevoice-worker.cjs', import.meta.url), worker)
  mkdirSync(join(root, 'node_modules'))
  writeFileSync(join(root, 'node_modules/sherpa-onnx-node.js'), `
    if (process.argv.includes('--wav') || !process.argv.includes('--companion')) process.exit(2)
    exports.Vad = class {
      constructor() { this.reset() }
      reset() { this.count = 0; this.empty = true }
      acceptWaveform(samples) {
        if (samples.length !== 512) throw new Error('wrong VAD window')
        if (samples[0]) this.count += samples.length
      }
      flush() { if (this.count) this.empty = false }
      isEmpty() { return this.empty }
      front() { return { start: 0, samples: { length: this.count } } }
      pop() { this.empty = true }
    }
    exports.OfflineRecognizer = class {
      createStream() { return { acceptWaveform({samples}) { this.n = samples.filter(v => v).length } } }
      decode() {}
      getResult(stream) { return { text: stream.n === 6400 ? 'prefix ' + 'long '.repeat(60) + 'tail' : process.pid + '/' + stream.n } }
    }
  `)
  localStt(app, { model: 'parakeet', worker, files, supported: true, fetch: () => { throw new Error('Unexpected download') } })
  app.media.chooseStt('parakeet')
  const auth = new Auth(app.db, { admin, strong, bridge: 'b'.repeat(32) })
  const api = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void api(req, res))
  const port = await new Promise<number>(r => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
  t.after(async () => {
    server.close()
    await app.stop()
    rmSync(root, { recursive: true, force: true })
  })
  const request = (endpoint: string, token = admin) => async (data: Record<string, unknown>, status = 200, main = true) => {
    const response = await fetch('http://127.0.0.1:' + port + endpoint, {
      method: 'POST', body: JSON.stringify({ key, ...data }),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...(main ? { 'x-faro-companion': proof } : {}) },
    })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return await response.json() as { text?: string; partial?: string; ready?: boolean }
  }
  const direct = (body: Record<string, unknown>, signal = new AbortController().signal) => deskSpeech(app, 'panel', { key, ...body }, signal)
  const voice = (route: 'speak' | 'transcribe', body: object, signal?: AbortSignal) => fetch('http://127.0.0.1:' + port + '/api/voice/' + route, {
    method: 'POST', headers: { authorization: 'Bearer ' + admin, 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  const pair = (name: string) => auth.completePairing({ secret: auth.startPairing('direct').secret, name, platform: 'ios' }, name, host)
  const preview = (token: string) => (data: Record<string, unknown>, status = 200) =>
    request('/api/voice/preview', token)(data, status, false)
  return { app, id, key, lock, send: request(path), chat: request('/api/voice/local/live'), direct, model, weights, voice, pair, preview, request, auth, path }
}

test('a voice preview accepts only paired clients or a server base, never panel credentials or room IDs', async t => {
  const f = await fixture(t)
  const start = { op: 'start', seq: 0 }
  const { token } = f.pair('phone')
  const phone = f.preview(token)
  await f.preview('invalid')(start, 401)
  await f.preview(admin)(start, 403)
  await f.request('/api/voice/preview')(start, 403, true)
  await f.request(f.path, token)({ start: true }, 403, true)
  await f.request('/api/voice/local/live', token)({ start: true }, 403, true)
  for (const extra of [{ id: f.id }, { conversationId: f.id }, { owner: 'base' }, { key: '' }, { seq: -1 }, { op: 'other' }, { pcm: pcm(1) }])
    await phone({ ...start, ...extra }, 400)
  await phone({ op: 'pcm', seq: 1, pcm: pcm(251) }, 413)
  assert.deepEqual(await phone(start), { ready: false })
  f.app.media.chooseStt('groq')
  assert.deepEqual(await phone(start), { ready: false })
})

test('paired audio remains bound to its device and sequence, including when every caller uses the same key', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  const phone = f.preview(f.pair('phone').token), tablet = f.preview(f.pair('tablet').token)
  const start = { op: 'start', seq: 0 }
  const packet = { op: 'pcm', seq: 1, pcm: pcm(6) }
  const finish = { op: 'finish', seq: 2 }
  assert.deepEqual(await f.send({ start: true }), { ready: true })
  assert.deepEqual(await phone(start), { ready: false })
  await phone({ op: 'cancel', seq: 1 })
  assert.ok((await f.send({ pcm: pcm(12), final: true })).text?.endsWith('/6144'))
  await f.send({ stop: true })
  assert.deepEqual(await phone(start), open)
  assert.deepEqual(await tablet(start), { ready: false })
  assert.deepEqual(await f.send({ start: true }), { ready: false })
  await f.chat({ stop: true })
  await tablet(packet, 409)
  await tablet({ op: 'cancel', seq: 1 })
  await phone({ ...packet, key: randomUUID() }, 409)
  await phone({ ...packet, seq: 2 }, 409)
  await phone(packet)
  f.lock(true)
  await phone(packet, 409)
  await tablet(finish, 409)
  const answer = await phone(finish)
  assert.ok(answer.text?.endsWith('/3072'))
  f.lock(false)
  await phone(finish, 409)
  assert.deepEqual(await tablet(start), open)
  await phone({ op: 'cancel', seq: 3 })
  await tablet({ ...packet, pcm: 'AA==' }, 400)
  await tablet(packet, 409)
  assert.deepEqual(await f.chat({ start: true }), { ready: true })
  await f.chat({ stop: true })
  assert.equal(f.app.conversations.messages(f.id).length, 0)
  assert.deepEqual(readdirSync(f.model), ['tokens.txt'])
})

test('a phone whose link went in the middle can dictate again at once, and nobody else takes its place', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  const phone = f.preview(f.pair('phone').token), tablet = f.preview(f.pair('tablet').token)
  const again = randomUUID(), start = { op: 'start', seq: 0 }
  assert.deepEqual(await phone(start), open)
  await phone({ op: 'pcm', seq: 1, pcm: pcm(6) })
  assert.deepEqual(await tablet({ ...start, key: again }), { ready: false })
  assert.deepEqual(await phone(start), { ready: false }, 'the same take does not begin twice')
  assert.deepEqual(await phone({ ...start, key: again }), open)
  await phone({ op: 'finish', seq: 2 }, 409)
  await phone({ op: 'cancel', seq: 3 })
  assert.ok((await phone({ op: 'finish', seq: 1, key: again, pcm: pcm(4) })).text?.endsWith('/2048'), 'none of what was left')
})

test('the end of a take waits for the packet it overtook, brings the last of the recording, and has a limit', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  const { device } = f.pair('phone')
  const left = new AbortController()
  const call = (op: string, seq: number, samples?: string, signal = new AbortController().signal) =>
    previewDictation(f.app, device.id, { op, seq, key: f.key, ...(samples ? { pcm: samples } : {}) }, signal)
  const text = async (answer: ReturnType<typeof call>) => String((await answer as { text?: string }).text)
  // While the packet before it is being heard, and before that one arrives.
  await call('start', 0)
  const packet = call('pcm', 1, pcm(6))
  assert.ok((await text(call('finish', 2, pcm(2)))).endsWith('/4096'))
  assert.deepEqual(await packet, {})
  await call('start', 0)
  const early = call('finish', 2, pcm(2))
  await assert.rejects(call('finish', 2), { status: 409 }, 'there is one end')
  await call('pcm', 1, pcm(6))
  assert.ok((await text(early)).endsWith('/4096'))
  // Nothing else may arrive out of its turn, and an end with nothing before it does not wait.
  await call('start', 0)
  await assert.rejects(call('finish', 3), { status: 409 })
  assert.ok((await text(call('finish', 1, pcm(250)))).endsWith('/128000'), 'eight seconds in one packet')
  await call('start', 0)
  await assert.rejects(call('finish', 1, Buffer.alloc(256_002).toString('base64')), { status: 400 })
  // It is let go when she leaves, when she cancels and when the packet never comes.
  for (const cause of ['leaves', 'cancels', 'waits']) {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    try {
      await call('start', 0)
      const waiting = assert.rejects(call('finish', 2, pcm(2), left.signal), { status: 409 }, cause)
      await new Promise(resolve => setImmediate(resolve))
      if (cause === 'waits') t.mock.timers.tick(20_001)
      if (cause === 'cancels') await call('cancel', 3)
      if (cause === 'leaves') left.abort()
      await waiting
      await assert.rejects(call('pcm', 1, pcm(6)), { status: 409 })
    } finally { t.mock.timers.reset() }
  }
  assert.deepEqual(readdirSync(f.model), ['tokens.txt'])
})

test('a server base needs no desktop session and passes the full prefix for the client’s sensitive-input check', boxed, async t => {
  const f = await fixture(t, 'server')
  writeFileSync(f.weights, 'ok')
  assert.equal(f.app.realMac, false)
  const base = f.preview(admin)
  const other = f.preview(f.pair('tablet').token)
  assert.deepEqual(await base({ op: 'start', seq: 0 }), open)
  await base({ op: 'pcm', seq: 1, pcm: Buffer.alloc(6400, 12).toString('base64') })
  await base({ op: 'pcm', seq: 2, pcm: Buffer.alloc(6400, 12).toString('base64') })
  let partial: string | undefined
  let seq = 3
  while (!partial && seq < 35) {
    await new Promise(r => setTimeout(r, 10))
    const read = { op: 'pcm', seq: seq++, pcm: 'AAA=' }
    await other(read, 409)
    partial = (await base(read)).partial
  }
  assert.equal(partial, 'prefix ' + 'long '.repeat(60) + 'tail')
  assert.deepEqual(await base({ op: 'finish', seq }), { text: partial })
  assert.equal(f.app.conversations.messages(f.id).length, 0)
})

test('preview shutdown drops buffered speech on revocation, disconnect, pause and base shutdown', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  const first = f.pair('first'), second = f.pair('second')
  const start = { op: 'start', seq: 0 }
  const cancelled = new AbortController()
  const cold = previewDictation(f.app, first.device.id, { ...start, key: f.key }, cancelled.signal)
  cancelled.abort()
  await assert.rejects(cold, { status: 409 })
  const next = f.preview(second.token)
  assert.deepEqual(await f.preview(first.token)(start), open)
  f.auth.revoke(first.device.id)
  await f.preview(first.token)({ op: 'finish', seq: 1 }, 401)
  assert.deepEqual(await next(start), open)
  await f.request('/api/pause')({ paused: true })
  assert.deepEqual(await next(start), { ready: false }, 'paused, what she says is written down when she ends, as with any other engine')
  await f.request('/api/pause')({ paused: false })
  await next({ op: 'finish', seq: 1 }, 409)
  assert.deepEqual(await next(start), open)
  await next({ op: 'pcm', pcm: pcm(6), seq: 1 })
  f.app.runtime.stopAll()
  await next({ op: 'finish', seq: 2 }, 409)
  await next(start, 409)
})

test('a paired take cannot overlap another packet, outlive a cancellation or retain an idle worker', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  const { device } = f.pair('phone')
  const call = (op: string, seq: number, samples?: string) =>
    previewDictation(f.app, device.id, { op, seq, key: f.key, ...(samples ? { pcm: samples } : {}) }, new AbortController().signal)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    assert.deepEqual(await call('start', 0), open)
    const first = call('pcm', 1, pcm(6))
    await assert.rejects(call('pcm', 2, pcm(6)), { status: 409 })
    await first
    const late = assert.rejects(call('finish', 2), { status: 409 })
    await call('cancel', 3)
    await late
    assert.deepEqual(await call('start', 0), open)
    t.mock.timers.tick(19_000)
    await call('pcm', 1, pcm(1))
    t.mock.timers.tick(19_000)
    await call('pcm', 2, pcm(1))
    t.mock.timers.tick(20_001)
    await assert.rejects(call('finish', 3), { status: 409 })
    assert.deepEqual(await f.direct({ start: true }), { ready: true })
    await f.direct({ stop: true })
  } finally { t.mock.timers.reset() }
})

test('panel speech requires Electron main, an unlocked Mac and verified local weights', async t => {
  const f = await fixture(t)
  await f.send({ start: true }, 403, false)
  await f.send({ start: true, key: 'invalid' }, 400)
  await f.send({ start: true, pcm: pcm(1) }, 400)
  await f.send({ pcm: pcm(1), final: true }, 409)
  f.lock(true)
  await f.send({ start: true }, 409)
  f.lock(false)
  assert.deepEqual(await f.send({ start: true }), { ready: false })
  writeFileSync(f.weights, 'no')
  assert.deepEqual(await f.send({ start: true }), { ready: false })
  assert.deepEqual(readdirSync(f.model), ['tokens.txt'])
})

test('a single resident worker decodes fresh prefixes and a final, with no audio file or chat message', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  assert.deepEqual(await f.send({ start: true }), { ready: true })
  const a = await f.send({ pcm: pcm(20), final: false })
  const pid = a.text!.split('/')[0]
  assert.equal(a.text, pid + '/10240')
  assert.deepEqual(await f.send({ pcm: pcm(70), final: false }), { text: pid + '/35840' })
  assert.deepEqual(await f.send({ pcm: pcm(150), final: true }), { text: pid + '/76800' })
  assert.deepEqual(await f.send({ pcm: Buffer.alloc(16000).toString('base64'), final: true }), { text: '' })
  assert.equal(f.app.conversations.messages(f.id).length, 0)
  assert.deepEqual(readdirSync(f.model), ['tokens.txt'])
  for (const data of [{ pcm: 'AB==', final: false }, { pcm: 'x', final: true }, { pcm: '   !', final: false }, { pcm: pcm(3) }, { pcm: '', final: false }]) await f.send(data, 400)
  await f.send({ pcm: pcm(940), final: true }, 413)
  await f.send({ key: randomUUID(), pcm: pcm(20), final: true }, 409)
  await f.send({ key: randomUUID(), stop: true })
  // Stopping what Faro does is not letting go of her microphone.
  f.app.runtime.stop(f.id)
  assert.deepEqual(await f.send({ pcm: pcm(10), final: true }), { text: pid + '/5120' })
  assert.deepEqual(await f.send({ stop: true }), { ok: true })
  await f.send({ pcm: pcm(10), final: true }, 409)
})

test('no queued guesses or late answers on abort, screen lock or once the panel closes', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  for (const cause of ['abort', 'lock', 'leave']) {
    openPanel(f.app)
    assert.deepEqual(await f.send({ start: true }), { ready: true })
    const controller = new AbortController()
    const sample = { pcm: pcm(12), final: false }
    const first = assert.rejects(f.direct(sample, controller.signal), { status: 409 })
    const second = assert.rejects(f.direct(sample), { status: 409 })
    if (cause === 'abort') controller.abort()
    if (cause === 'lock') { f.lock(true); f.lock(false) }
    if (cause === 'leave') leavePanel(f.app)
    await Promise.all([first, second])
    await f.send(sample, 409)
  }
})

test('the resident recognizer renews on valid speech and is reaped only after sustained inactivity', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    assert.deepEqual(await f.direct({ start: true }), { ready: true })
    // Cross the original deadline twice on the same microphone key, without sleeping in this test.
    for (let i = 0; i < 3; i++) {
      t.mock.timers.tick(7 * 60_000)
      const reply = await f.direct({ pcm: pcm(24), final: i === 2 })
      assert.ok('text' in reply && reply.text?.endsWith('/12288'))
    }
    t.mock.timers.tick(9 * 60_000 + 1)
    await assert.rejects(f.direct({ pcm: pcm(12), final: true }), { status: 409 })
  } finally { t.mock.timers.reset() }
})

test('muting during cold start and a delayed stop cannot revive or cancel another mic', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  const pending = assert.rejects(f.direct({ start: true }), { status: 409 })
  await f.direct({ stop: true })
  const replacement = randomUUID()
  assert.deepEqual(await f.direct({ key: replacement, start: true }), { ready: true })
  await pending
  await f.direct({ stop: true })
  await assert.rejects(f.direct({ pcm: pcm(8), final: true }), { status: 409 })
  const reply = await f.direct({ key: replacement, pcm: pcm(8), final: true })
  assert.ok('text' in reply && reply.text?.endsWith('/4096'))
  await f.direct({ key: replacement, stop: true })
})

test('the chat mic requires the desktop main proof, a fresh unlocked Mac and a selected local model', async t => {
  const f = await fixture(t)
  await f.chat({ start: true }, 403, false)
  await f.chat({ start: true, key: 'x' }, 400)
  await f.chat({ start: true, id: f.id }, 400)
  await f.chat({ pcm: pcm(940), final: false }, 413)
  f.lock(true)
  await f.chat({ start: true }, 409)
  f.lock(false)
  assert.deepEqual(await f.chat({ start: true }), { ready: false })
  writeFileSync(f.weights, 'ok')
  for (const engine of ['mac', 'groq', 'openai', 'sensevoice'] as const) {
    f.app.media.chooseStt(engine)
    assert.deepEqual(await f.chat({ start: true }), { ready: false })
    assert.deepEqual(await f.send({ start: true }), { ready: false })
  }
})

test('chat and panel keep distinct microphone owners even with matching keys and a delayed stop', boxed, async t => {
  const f = await fixture(t)
  writeFileSync(f.weights, 'ok')
  const sample = { pcm: pcm(11), final: false }
  assert.deepEqual(await f.send({ start: true }), { ready: true })
  assert.deepEqual(await f.chat({ start: true }), { ready: false })
  await f.chat(sample, 409)
  await f.chat({ stop: true })
  const panel = await f.send(sample)
  assert.ok(panel.text?.endsWith('/5632'))
  await f.send({ stop: true })

  // Chat dictation does not need access to the user's apps or create a private panel session.
  f.app.db.setSetting('capabilities.disabled', ['mac'])
  assert.deepEqual(await f.chat({ start: true }), { ready: true })
  const local = localStt(f.app, undefined, 'parakeet')
  await local.prepare()
  await assert.rejects(local.transcribe(Buffer.from('test')), { status: 409 })
  assert.equal(await local.openCompanion(new AbortController().signal), undefined)
  f.app.db.setSetting('capabilities.disabled', [])
  assert.deepEqual(await f.send({ start: true }), { ready: false })
  await f.send(sample, 409)
  await f.send({ stop: true })
  f.app.runtime.stop(f.id)
  const chat = await f.chat(sample)
  assert.notEqual(panel.text, chat.text)
  const pid = chat.text!.split('/')[0]
  // A non-aligned final frame must be included exactly once, without any VAD padding in the answer.
  const short = Buffer.alloc(1024 * 11 + 242, 12).toString('base64')
  assert.deepEqual(await f.chat({ pcm: short, final: true }), { text: pid + '/5753' })
  assert.deepEqual(await f.chat({ pcm: Buffer.alloc(242, 12).toString('base64'), final: true }), { text: pid + '/121' })
  // She pressed to be heard: no detector decides for the model that there was nothing.
  assert.deepEqual(await f.chat({ pcm: Buffer.alloc(1400).toString('base64'), final: true }), { text: pid + '/0' })
  assert.deepEqual(readdirSync(f.model), ['tokens.txt'])
  assert.equal(f.app.conversations.messages(f.id).length, 0)
  f.lock(true)
  f.lock(false)
  await f.chat(sample, 409)
  assert.deepEqual(await f.chat({ start: true }), { ready: true })
  f.app.media.chooseStt('mac')
  await f.chat(sample, 409)
  f.app.media.chooseStt('parakeet')
  await f.chat(sample, 409)
})

test('voice retries preserve local scope and reject stale conversations before starting either decoder', async t => {
  const { app, id, voice } = await fixture(t)
  const contexts: unknown[] = []
  app.media.speak = async (_text, scope) => {
    contexts.push(scope?.onDevice)
    return { data: Buffer.from('fixture'), mime: 'audio/wav' }
  }
  app.media.transcribe = async (_audio, _mime, _language, scope) => {
    contexts.push([scope?.onDevice, scope?.allowExplicitExternal])
    return 'synthetic'
  }
  const audio = Buffer.alloc(1500).toString('base64')
  assert.equal((await voice('speak', { text: 'private', conversationId: id })).status, 200)
  assert.equal((await voice('speak', { text: 'private', onDevice: true })).status, 200)
  assert.equal((await voice('transcribe', { audio, onDevice: true })).status, 200)
  assert.equal((await voice('transcribe', { audio, conversationId: id })).status, 200)
  for (const action of ['speak', 'transcribe'] as const) {
    for (const conversationId of ['missing', 123]) {
      const result = await voice(action, { conversationId, audio, text: 'dropped' })
      assert.ok(result.status >= 400 && result.status < 500)
    }
  }
  assert.deepEqual(contexts, [true, true, [true, false], [true, false]])
})

test('closing the client while a reading is prepared cancels that synthesis', { timeout: 5000 }, async t => {
  const { app, id, voice } = await fixture(t)
  const began = Promise.withResolvers<void>()
  const stopped = Promise.withResolvers<void>()
  app.media.speak = async (_text, scope) => {
    assert.ok(scope?.signal)
    scope.signal.addEventListener('abort', () => stopped.resolve(), { once: true })
    began.resolve()
    await stopped.promise
    scope.signal.throwIfAborted()
    throw new Error('synthesis should be cancelled')
  }
  const controller = new AbortController()
  const response = voice('speak', { text: 'cancel', conversationId: id }, controller.signal)
  await began.promise
  controller.abort()
  await assert.rejects(response, { name: 'AbortError' })
  await stopped.promise
})

test('foreground prepares an empty worker and successive paired takes never share a decoder', boxed, async t => {
  const f = await fixture(t)
  const model = localStt(f.app, undefined, 'parakeet')
  const state = model as unknown as { liveStandby?: { child: { pid: number; killed: boolean } }; priming?: Promise<void> }
  writeFileSync(f.weights, 'ok')
  const { token } = f.pair('phone')
  const phone = f.preview(token)
  await f.request('/api/presence', token)({ reason: 'foreground', at: new Date().toISOString() }, 200, false)
  await state.priming
  const first = state.liveStandby?.child
  assert.ok(first?.pid)
  await model.prepareLive()
  assert.equal(state.liveStandby?.child, first)
  const dictate = async () => {
    assert.deepEqual(await phone({ op: 'start', seq: 0 }), open)
    await phone({ op: 'pcm', seq: 1, pcm: pcm(6) })
    return (await phone({ op: 'finish', seq: 2 })).text
  }
  assert.equal(await dictate(), first.pid + '/3072')
  await state.priming
  const second = state.liveStandby?.child
  assert.ok(second?.pid && first.killed)
  assert.notEqual(second.pid, first.pid)
  assert.equal(await dictate(), second.pid + '/3072')
  await state.priming
  const unused = state.liveStandby?.child
  assert.ok(unused?.pid)
  model.releaseStandby()
  assert.ok(unused.killed)
})
