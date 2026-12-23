import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Base, loadApp, net, until, wait } from './support/fake-base.ts'
import { cameSince, newestStored, pictureOf } from '../src/api/held.ts'
import { STALL_MS } from '../src/api/link.ts'
import { SEND_PATIENCE_MS } from '../src/api/send-patience.ts'

/*
 * The iPhone back from the background, with the real store and client (support/fake-base.ts), after the audit of the
 * return (reconexion.md §4, §5):
 *  - what ends the return is read first (the state, the chat on screen), her questions right after the state, and
 *    everything else once the return is done;
 *  - a message she sent meanwhile was held (store.ts heldToSend): it goes once, after those reads, with what she saw
 *    as she pressed; not at all if something she had not seen is in front by then (api/held.ts); two held leave in
 *    the order she sent them, and one she sends once the link is confirmed goes behind those still waiting; and it
 *    waits for the link a minute of the app in front (api/send-patience.ts), past the moment the screen says it is
 *    slow (api/link.ts STALL_MS): then it did not go, and its bubble says so;
 *  - it goes to the conversation it was written in, whichever one she is in by then, once that one is read again;
 *  - a password or a code is never held, and neither are words she sent as she wrote them («Enviar tal cual»).
 * Invented data only.
 */

const { store, FaroClient, showingConversation } = await loadApp({ mobile: true })
const S = () => store.getState()
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}

/** Every request the page makes, as it makes it and as its answer comes back, with whether the return was on. */
const log: string[] = []
const bodies = new Map<string, any[]>()
/** Messages kept on their way to the Mac until the test lets them go, by their key. */
const onTheWay = new Map<string, Promise<void>>()
/** Conversations the Mac no longer has: what is sent to one is refused as the Mac does (404). */
const gone = new Set<string>()
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string, init: { method?: string; body?: string } = {}) => {
  const url = new URL(input)
  const what = `${init.method ?? 'GET'} ${url.pathname}${url.search}`
  log.push(`→ ${what}${S().syncing ? ' (syncing)' : ''}`)
  const body = init.body ? JSON.parse(init.body) : undefined
  if (body) bodies.set(what, [...(bodies.get(what) ?? []), body])
  if (body?.requestId && onTheWay.has(body.requestId)) await onTheWay.get(body.requestId)
  if (init.method === 'POST' && gone.has(url.pathname.split('/')[3] ?? '')) {
    log.push(`← ${what}`)
    return new Response(JSON.stringify({ error: 'No existe' }), { status: 404, headers: { 'content-type': 'application/json' } })
  }
  const res = await realFetch(input as never, init as never)
  log.push(`← ${what}`)
  return res
}) as typeof fetch
const at = (entry: string | RegExp) => log.findIndex((l) => (typeof entry === 'string' ? l === entry || l === `${entry} (syncing)` : entry.test(l)))
const asked = (re: RegExp) => log.filter((l) => l.startsWith('→ ') && re.test(l))

async function connect(b: Base) {
  net.base = b
  store.attachClient(new FaroClient({ baseUrl: 'http://base.test', token: 'tok' }), () => {})
  await until(() => S().ready && S().conn === 'online' && !S().syncing, 5000, 'ready')
}

/** The link drops (out of coverage, the app in the background): no socket until `b.restore()`. */
async function drop(b: Base) {
  b.wsUp = false
  b.drop()
  await until(() => S().conn !== 'online', 3000, 'offline')
}

const CHAT = /\/api\/conversations\/cnv_v\/messages\?/
/** What can wait until the return is done. */
const LATER = /^→ (POST \/api\/presence|GET \/api\/rhythm|GET \/api\/notifications\/summary|PUT \/api\/push\/state|PUT \/api\/notifications\/device|POST \/api\/push\/confirm|GET \/api\/push\/delivered)/

test('a return reads the state and the chat on screen first, her questions right after the state, and the rest once it is done', async () => {
  const b = new Base('mac_lectura')
  b.add('cnv_v', { role: 'user', content: 'Mira el tiempo del sábado' })
  b.add('cnv_v', { role: 'assistant', content: 'Sol por la mañana.' })
  log.length = 0
  await connect(b)
  // The first connection: the state first, then her questions, and what can wait once it is in.
  await until(() => asked(/notifications\/summary/).length > 0 && asked(/\/api\/rhythm/).length > 0, 5000, 'the rest after the first one')
  assert.equal(at(/^→ /), at('→ GET /api/state'), 'the state is the first thing asked')
  assert.ok(at(/^→ GET \/api\/asks\?status=open/) > at('← GET /api/state'), 'her questions after the state is in')
  for (const later of log.filter((l) => LATER.test(l))) assert.doesNotMatch(later, /\(syncing\)/, later)
  const hide = showingConversation('agt_faro', 'cnv_v')
  await store.loadMessages('cnv_v')
  await wait(1000)

  // A return, with the chat on screen; on the Mac, meanwhile, an answer.
  await drop(b)
  b.add('cnv_v', { role: 'assistant', content: 'Y lluvia por la tarde.' })
  log.length = 0
  b.restore()
  await until(() => S().conn === 'online' && !S().syncing, 20_000, 'back')
  await until(() => asked(/notifications\/summary/).length > 0, 5000, 'the notices caught up')
  const first = log.filter((l) => l.startsWith('→ ')).slice(0, 2)
  assert.deepEqual(first.map((l) => (l.includes('/api/state') ? 'state' : CHAT.test(l) ? 'chat' : l)).sort(), ['chat', 'state'], 'the two reads that end the return go first, together')
  assert.ok(first.every((l) => l.endsWith('(syncing)')))
  const sync = log.filter((l) => l.startsWith('→ ') && l.endsWith('(syncing)'))
  for (const l of sync) assert.match(l, /GET \/api\/state|GET \/api\/conversations\/cnv_v\/messages\?|GET \/api\/asks\?status=open/, `nothing else while the return is on: ${l}`)
  assert.ok(at(/^→ GET \/api\/asks\?status=open/) > at('← GET /api/state'), 'her questions right after the state')
  for (const later of log.filter((l) => LATER.test(l))) {
    assert.doesNotMatch(later, /\(syncing\)/, later)
    assert.ok(log.indexOf(later) > at('← GET /api/state') && log.indexOf(later) > at(/^← GET \/api\/conversations\/cnv_v\/messages\?/), later)
  }
  assert.ok(S().messages.cnv_v.some((m: any) => m.content === 'Y lluvia por la tarde.'), 'the chat on screen has what came meanwhile')
  hide()
  store.detachClient()
})

/** Her conversation on screen, read, and then the link drops. */
async function onScreenThenGap(name: string) {
  const b = new Base(name)
  b.add('cnv_t', { role: 'user', content: 'Busca un hotel en Oporto' })
  b.add('cnv_t', { role: 'assistant', content: 'Te propongo tres, junto al río.' })
  await connect(b)
  const hide = showingConversation('agt_faro', 'cnv_t')
  await store.loadMessages('cnv_t')
  await drop(b)
  log.length = 0
  bodies.clear()
  return { b, hide }
}

/** What a view in front of `shown` says of a message held for the link, as views/Faro.tsx heldHow does. */
function heldFor(conversationId: string, calls: string[]) {
  const shown = new Set([conversationId])
  const before = pictureOf(S(), shown, newestStored(S().messages[conversationId]))
  return {
    hold: true,
    allowed: () => (calls.push('allowed'), true),
    changed: () => (calls.push('changed'), cameSince(before, pictureOf(S(), shown, newestStored(S().messages[conversationId])))),
  }
}
const SENT = 'POST /api/conversations/cnv_t/messages'
const POSTS = /POST \/api\/conversations\/cnv_t\/messages/

/** A send's outcome, or a failure if it never ends (one stuck in the line must not hang the file). */
async function bounded<T = any>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)))])
  } finally {
    clearTimeout(timer)
  }
}

test('held through a return: once, after the state, the chat and her questions are in, with what she saw as she pressed', async () => {
  const { b, hide } = await onScreenThenGap('mac_vuelta')
  const calls: string[] = []
  const words = 'La del río, por favor'
  const sending = store.sendMessage('cnv_t', { text: words, images: [], requestId: 'req_fixture_vuelta' }, undefined, heldFor('cnv_t', calls))
  const bubble = () => S().messages.cnv_t.find((m: any) => m.requestId === 'req_fixture_vuelta')
  assert.equal(bubble()?.pending, true, 'her bubble, at once')
  await wait(400)
  assert.equal(asked(POSTS).length, 0, 'nothing goes while the link is down')
  b.restore()
  const r = await bounded(sending, 20_000, 'the held one')
  assert.equal(r, true)
  assert.equal(asked(POSTS).length, 1, 'once, to the conversation she wrote in')
  const body = bodies.get(SENT)![0]
  assert.deepEqual([body.requestId, body.text], ['req_fixture_vuelta', words])
  assert.deepEqual(Object.keys(body).filter((k) => /trunk|seen|branch/i.test(k)), [], 'no route: it goes where she wrote it')
  // After the reads that end the return and her questions, never during them.
  const posted = at(`→ ${SENT}`)
  for (const read of ['← GET /api/state', /^← GET \/api\/conversations\/cnv_t\/messages\?/, /^← GET \/api\/asks\?status=open/]) assert.ok(at(read) >= 0 && at(read) < posted, String(read))
  assert.doesNotMatch(log[posted]!, /\(syncing\)/)
  // Asked once the wait was over, in that order: the buttons-only question, anything new.
  assert.deepEqual(calls.slice(-2), ['allowed', 'changed'])
  assert.equal(calls.filter((c) => c === 'changed').length, 1)
  assert.equal(b.conv('cnv_t').filter((m) => m.content === words).length, 1, 'on the Mac, once')
  hide()
  store.detachClient()
})

test('held through a return, it meets an answer she had not seen: it does not go at all, and its bubble says why', async () => {
  const { b, hide } = await onScreenThenGap('mac_novedad')
  const calls: string[] = []
  const sending = store.sendMessage('cnv_t', { text: 'Sí', images: [], requestId: 'req_fixture_novedad' }, undefined, heldFor('cnv_t', calls))
  // While she was away, Faro asked something else: her «Sí» was not written under it.
  b.add('cnv_t', { role: 'assistant', content: '¿Reservo dos noches o tres?' })
  b.restore()
  const r = await bounded(sending, 20_000, 'the held one')
  assert.equal(r, false)
  assert.equal(asked(/POST \/api\/conversations\/[^/]+\/messages/).length, 0, 'no request at all')
  assert.equal(b.conv('cnv_t').filter((m) => m.content === 'Sí').length, 0)
  const bubble = S().messages.cnv_t.find((m: any) => m.requestId === 'req_fixture_novedad')
  assert.deepEqual([bubble?.pending, bubble?.failed, bubble?.outdated, bubble?.refused], [false, true, true, undefined], 'its own flag, not the Mac\'s refusal')
  assert.ok(calls.includes('changed'))
  hide()
  store.detachClient()
})

test('she is in another conversation when the link is back: it goes all the same, once the one it was written in is read again', async () => {
  for (const news of [false, true]) {
    const { b, hide } = await onScreenThenGap(`mac_otra_${news}`)
    b.add('cnv_o', { role: 'assistant', content: 'La lista de la compra, hecha.' })
    const calls: string[] = []
    const sending = store.sendMessage('cnv_t', { text: 'Sí', images: [], requestId: `req_fixture_otra_${news}` }, undefined, heldFor('cnv_t', calls))
    hide()
    const elsewhere = showingConversation('agt_faro', 'cnv_o')
    // Faro asked something there while she was away: her «Sí» was not written under it, and nothing on screen shows it.
    if (news) b.add('cnv_t', { role: 'assistant', content: '¿Reservo dos noches o tres?' })
    // Its page takes a moment more than everything else the return reads.
    b.slow.set('/api/conversations/cnv_t/messages', 300)
    b.restore()
    assert.equal(await bounded(sending, 20_000, 'the held one'), !news)
    assert.ok(at(/^← GET \/api\/conversations\/cnv_t\/messages\?/) >= 0, 'read again first')
    assert.equal(asked(POSTS).length, news ? 0 : 1)
    if (!news) assert.ok(at(/^← GET \/api\/conversations\/cnv_t\/messages\?/) < at(`→ ${SENT}`))
    elsewhere()
    store.detachClient()
  }
})

test('that conversation cannot be read again: her words are not kept waiting for it', async () => {
  const { b, hide } = await onScreenThenGap('mac_sin_pagina')
  const sending = store.sendMessage('cnv_t', { text: 'La del río', images: [], requestId: 'req_fixture_sin_pagina' }, undefined, heldFor('cnv_t', []))
  hide()
  const http = b.http.bind(b)
  b.http = async (method, url, body) => (method === 'GET' && url.pathname === '/api/conversations/cnv_t/messages' ? { status: 503, json: { error: 'busy' } } : http(method, url, body))
  b.restore()
  assert.equal(await bounded(sending, 5000, 'the held one'), true)
  store.detachClient()
})

test('held, a question that takes only its buttons came meanwhile: not sent, the Mac\'s own refusal said here', async () => {
  const { b, hide } = await onScreenThenGap('mac_botones')
  const sending = store.sendMessage('cnv_t', { text: 'La de dentro', images: [], requestId: 'req_fixture_botones' }, undefined, { hold: true, allowed: () => false, changed: () => false })
  b.restore()
  assert.equal(await bounded(sending, 20_000, 'the held one'), false)
  assert.equal(asked(POSTS).length, 0)
  const bubble = S().messages.cnv_t.find((m: any) => m.requestId === 'req_fixture_botones')
  assert.deepEqual([bubble?.failed, bubble?.refused, bubble?.outdated], [true, true, undefined])
  hide()
  store.detachClient()
})

test('two held for the same return reach the Mac in the order she sent them, and her first is no news to the second', async () => {
  const { b, hide } = await onScreenThenGap('mac_orden')
  // The first is slow on its way (a photo, a poor signal): the second, ready at the same moment, waits for it.
  let letFirstGo!: () => void
  onTheWay.set('req_fixture_primero', new Promise<void>((resolve) => (letFirstGo = resolve)))
  const first = store.sendMessage('cnv_t', { text: 'Reserva la del río', images: [], requestId: 'req_fixture_primero' }, undefined, heldFor('cnv_t', []))
  const second = store.sendMessage('cnv_t', { text: 'Dos noches, desde el viernes', images: [], requestId: 'req_fixture_segundo' }, undefined, heldFor('cnv_t', []))
  try {
    b.restore()
    await until(() => asked(POSTS).length > 0, 20_000, 'the first on its way')
    await wait(300)
    assert.equal(asked(POSTS).length, 1, 'the second waits until the first is done')
    letFirstGo()
    const [one, two] = await bounded(Promise.all([first, second]), 8000, 'both done')
    // Her first, stored meanwhile, is hers: not something new in front of the second (api/held.ts newestStored).
    assert.deepEqual([one, two], [true, true])
    assert.deepEqual(b.conv('cnv_t').filter((m) => m.role === 'user').slice(-2).map((m) => m.content), ['Reserva la del río', 'Dos noches, desde el viernes'], 'on the Mac, in her order')
    assert.ok(log.indexOf(`← ${SENT}`) < log.lastIndexOf(`→ ${SENT}`), 'the second left once the first had its answer')
  } finally {
    letFirstGo()
    onTheWay.clear()
    hide()
    store.detachClient()
  }
})

test('one sent with the link confirmed while a held one is still on its way goes behind it, not ahead', async () => {
  const { b, hide } = await onScreenThenGap('mac_detras')
  // The first was written during the gap, and is slow on its way once the link is back (a photo, a poor signal).
  let letFirstGo!: () => void
  onTheWay.set('req_fixture_antes', new Promise<void>((resolve) => (letFirstGo = resolve)))
  const first = store.sendMessage('cnv_t', { text: 'Reserva la del río', images: [], requestId: 'req_fixture_antes' }, undefined, heldFor('cnv_t', []))
  try {
    b.restore()
    await until(() => asked(POSTS).length > 0, 20_000, 'the first on its way')
    // The second, written with the link up: it is not held (no `how`), and still it does not pass the first.
    const second = store.sendMessage('cnv_t', { text: 'Dos noches, desde el viernes', images: [], requestId: 'req_fixture_despues' })
    await wait(400)
    assert.equal(asked(POSTS).length, 1, 'the second waits while the first is on its way')
    letFirstGo()
    const [one, two] = await bounded(Promise.all([first, second]), 8000, 'both done')
    assert.deepEqual([one, two], [true, true])
    assert.deepEqual(bodies.get(SENT)?.map((x) => x.requestId), ['req_fixture_antes', 'req_fixture_despues'])
    assert.deepEqual(b.conv('cnv_t').filter((m) => m.role === 'user').slice(-2).map((m) => m.content), ['Reserva la del río', 'Dos noches, desde el viernes'], 'on the Mac, in her order')
    // The line is empty again: what she sends next waits for nobody, as it always did.
    let letThirdGo!: () => void
    onTheWay.set('req_fixture_tercero', new Promise<void>((resolve) => (letThirdGo = resolve)))
    const third = store.sendMessage('cnv_t', { text: 'Con desayuno', images: [], requestId: 'req_fixture_tercero' })
    const fourth = store.sendMessage('cnv_t', { text: 'Y vistas al río', images: [], requestId: 'req_fixture_cuarto' })
    assert.equal(await bounded(fourth, 5000, 'the one after it'), true, 'not behind one that is still on its way')
    letThirdGo()
    assert.equal(await bounded(third, 5000, 'the slow one'), true)
  } finally {
    letFirstGo()
    onTheWay.clear()
    hide()
    store.detachClient()
  }
})

test('one held that does not go gives way to the next', async () => {
  const { b, hide } = await onScreenThenGap('mac_paso')
  // A question that takes only its buttons stops the first (it is refused here); the second is not stuck behind it.
  const first = store.sendMessage('cnv_t', { text: 'La de dentro', images: [], requestId: 'req_fixture_parado' }, undefined, { hold: true, allowed: () => false, changed: () => false })
  const second = store.sendMessage('cnv_t', { text: 'Apunta también el museo', images: [], requestId: 'req_fixture_detras' }, undefined, heldFor('cnv_t', []))
  try {
    b.restore()
    const [one, two] = await bounded(Promise.all([first, second]), 20_000, 'both done')
    assert.deepEqual([one, two], [false, true])
    assert.deepEqual(bodies.get(SENT)?.map((x) => x.requestId), ['req_fixture_detras'], 'only the next one went')
  } finally {
    hide()
    store.detachClient()
  }
})

/** A client the test holds: the socket is up or not as it says, and every request is counted. */
function heldClient(up: boolean) {
  const requests: unknown[][] = []
  const listeners = new Set<(s: string) => void>()
  const client = {
    status: up ? 'online' : 'connecting',
    onStatus: (l: (s: string) => void) => {
      listeners.add(l)
      l(client.status)
      return () => listeners.delete(l)
    },
    on: () => () => {},
    connect() {},
    close() {},
    waitForReady: async () => client.status === 'online',
    post: async (...a: unknown[]) => void requests.push(a),
    request: async (...a: unknown[]) => {
      requests.push(a)
      return { ok: true, messageId: 'msg_fixture', conversationId: 'cnv_h' }
    },
    signed: async (...a: unknown[]) => {
      requests.push(a)
      throw new TypeError('Load failed')
    },
  }
  return { client, requests }
}

test('held past its minute, it did not go: its bubble says so, and nothing was sent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // The socket never comes back.
  {
    const { client, requests } = heldClient(false)
    try {
      store.attachClient(client)
      store.setState({ syncing: false })
      store.setState({ asksRead: S().connectionEpoch })
      const requestId = 'req_fixture_limite'
      const sending = store.sendMessage('cnv_h', { text: 'Apunta la cita del dentista', images: [], requestId }, undefined, { hold: true, changed: () => false })
      const bubble = () => S().messages.cnv_h?.find((m: any) => m.requestId === requestId)
      await flush()
      // The screen says the link is slow at STALL_MS: the message does not give up with it.
      t.mock.timers.tick(STALL_MS)
      await flush()
      assert.deepEqual([bubble()?.pending, !!bubble()?.failed], [true, false], 'still «Enviando…» once the screen says the link is slow')
      t.mock.timers.tick(SEND_PATIENCE_MS - STALL_MS - 1)
      await flush()
      assert.deepEqual([bubble()?.pending, !!bubble()?.failed], [true, false], 'still «Enviando…» just before its minute')
      t.mock.timers.tick(1)
      await flush()
      assert.deepEqual([bubble()?.pending, bubble()?.failed, bubble()?.outdated], [false, true, undefined], '«No se envió», with «Reintentar»')
      assert.equal(await sending, false)
      assert.equal(requests.length, 0, 'nothing went')
    } finally {
      store.detachClient()
    }
  }
})

test('a password or a code is never held: no bubble, and no wait for the link', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { client, requests } = heldClient(false)
  try {
    store.attachClient(client)
    for (const secret of ['mi contraseña de Cuadernia es Gato2024', 'el código de verificación es 482913']) {
      const before = requests.length
      const sending = store.sendMessage('cnv_s', { text: secret, images: [] }, undefined, { hold: true, changed: () => false })
      // Over without any time passing: it was never in the wait that holds a message (the link was not up: it failed).
      const outcome = await Promise.race([sending.then(() => 'went', () => 'failed'), flush().then(() => 'still held')])
      assert.equal(outcome, 'failed', secret)
      assert.equal(requests.length, before + 1, 'it tried the link it had, once, by the private way')
      assert.equal((S().messages.cnv_s ?? []).length, 0, 'no bubble with it')
    }
  } finally {
    store.detachClient()
  }
})

test('words she sent as she wrote them are never held: a retry on a link that is not confirmed does not go, and does not wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { client, requests } = heldClient(true)
  let fail = true
  client.request = async (...a: unknown[]) => {
    requests.push(a)
    if (fail) throw new TypeError('Load failed')
    return { ok: true, messageId: 'msg_fixture_plano', conversationId: 'cnv_p' }
  }
  try {
    store.attachClient(client)
    store.setState({ syncing: false })
    store.setState({ asksRead: S().connectionEpoch })
    // «Enviar tal cual»: words that read as a password, sent as a message at her word. It did not go.
    const words = 'mi contraseña de Cuadernia es Gato2024'
    assert.equal(await store.sendMessage('cnv_p', { text: words, images: [], plain: true }), false)
    const bubble = () => S().messages.cnv_p?.find((m: any) => m.plain)
    assert.deepEqual([bubble()?.failed, bubble()?.pending], [true, false])
    fail = false
    const before = requests.length
    // «Reintentar» while the link is not confirmed (how a view would hold any other message): over at once, nothing
    // sent, whether the try says `plain` again or only the bubble does.
    const held = { hold: true, changed: () => false }
    const tries = [
      () => store.sendMessage('cnv_p', { text: words, images: [], plain: true }, bubble().id, held),
      () => store.sendMessage('cnv_p', { text: words, images: [] }, bubble().id, held),
    ]
    for (const [i, again] of tries.entries()) {
      const outcome = await Promise.race([again().then((ok: boolean) => (ok ? 'went' : 'did not go')), flush().then(() => 'still held')])
      assert.equal(outcome, 'did not go', `try ${i}`)
      assert.equal(requests.length, before, `try ${i}: nothing was sent`)
      assert.deepEqual([bubble()?.failed, bubble()?.pending], [true, false], `try ${i}: still «No se envió»`)
    }
    // On a confirmed link it goes, as she wrote it.
    assert.equal(await store.sendMessage('cnv_p', { text: words, images: [], plain: true }, bubble().id), true)
    assert.equal(requests.length, before + 1)
    assert.equal((requests.at(-1)![2] as any).plain, true)
  } finally {
    store.detachClient()
  }
  // And the screen never asks for it: «Reintentar» on such a bubble waits for the link, and so does its button.
  const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
  assert.match(src('views/Faro.tsx'), /if \(!bubble\?\.failed\) return\n(?:\s+\/\/[^\n]*\n)+\s+if \(bubble\.plain && !liveNow\.current\) return/)
  assert.match(src('chat/Thread.tsx'), /<button type="button" className="link" disabled=\{!!m\.plain && !live\} onClick=\{\(\) => void onRetry\(conversationId, m\.id\)\}>/)
})

test('held for a conversation the Mac deleted meanwhile: it does not go, and the screen lets go of the conversation for good', async () => {
  const b = new Base('mac_borrada')
  b.add('cnv_x', { role: 'user', content: 'Apunta la cena del jueves' })
  b.add('cnv_x', { role: 'assistant', content: 'Apuntada.' })
  await connect(b)
  const hide = showingConversation('agt_faro', 'cnv_x')
  await store.loadMessages('cnv_x')
  await drop(b)
  log.length = 0
  try {
    const shown = new Set(['cnv_x'])
    const before = pictureOf(S(), shown, newestStored(S().messages.cnv_x))
    const sending = store.sendMessage('cnv_x', { text: 'Y la comida del viernes', images: [], requestId: 'req_fixture_borrada' }, undefined, {
      hold: true,
      changed: () => cameSince(before, pictureOf(S(), shown, newestStored(S().messages.cnv_x))),
    })
    // Deleted from another device while the phone was away.
    b.convs.delete('cnv_x')
    gone.add('cnv_x')
    b.restore()
    assert.equal(await bounded(sending, 20_000, 'the held one'), false)
    assert.equal(b.convs.has('cnv_x'), false, 'nothing was stored')
    // The read that ends the return found it gone, and the send that failed after it gives it no list back: a
    // conversation with a list is one this screen takes for loaded.
    assert.equal('cnv_x' in S().messages, false)
  } finally {
    gone.clear()
    hide()
    store.detachClient()
  }
  // No bubble is left to say it did not go: the view gives her words back to the field she wrote them in.
  const view = readFileSync(new URL('../src/views/Faro.tsx', import.meta.url), 'utf8')
  assert.match(view, /\} else if \(\(how\.hold \|\| how\.patient\) && !getState\(\)\.messages\[id\]\?\.some\(\(m\) => m\.requestId === requestId\)\) \{\n(?:\s+\/\/[^\n]*\n)+\s+if \(scopeNow\.current === id && composer\.current\?\.free\(\)\) \{\n\s+composer\.current\.say\(t\('chat\.noSeEnvio'\)\)\n\s+return false/)
})
