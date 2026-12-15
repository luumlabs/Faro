import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Base, loadApp, net, until } from './support/fake-base.ts'
import { cameSince, newestStored, pictureOf } from '../src/api/held.ts'
import { STALL_MS } from '../src/api/link.ts'
import { patience, SEND_PATIENCE_MS } from '../src/api/send-patience.ts'

/*
 * Her message when the link is not what it seemed: the iPad back after a while, its screen as she left it, its tunnel
 * still waking. A try that does not get there is not the end of it (api/store.ts SendHow.patient): it waits for the
 * link as a held message does, a minute of the app in front (api/send-patience.ts), and goes again under the same key,
 * by a fresh local origin. Stored once, and its bubble never says «No se envió» for a link that came back; not sent
 * again if the Mac had it after all, nor if something she had not seen came meanwhile. One that did not go is told to
 * the Mac's log. With the real store and client (support/fake-base.ts). Invented data only.
 */

const { store, FaroClient, showingConversation } = await loadApp({ mobile: true })
const S = () => store.getState()
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}

/** The local ports the client asked for a replacement of (api/client.ts freshOrigin, wake). */
let replaced: number[] = []

/** Paired as the iPhone is: through its forwarder, whose port can be replaced. */
async function connect(b: Base) {
  net.base = b
  replaced = []
  let port = 4100
  const endpoint = async (o?: { replacePort?: number }) => {
    if (o?.replacePort) {
      replaced.push(o.replacePort)
      if (o.replacePort === port) port++
    }
    return { baseUrl: `http://127.0.0.1:${port}` }
  }
  const c = new FaroClient({ baseUrl: 'http://127.0.0.1:4100', token: 'tok', endpoint })
  store.attachClient(c, () => {})
  await until(() => S().ready && S().conn === 'online' && !S().syncing, 5000, 'ready')
  return c
}

/** How views/Faro.tsx sends her message (heldHow): patient, against what she saw as she pressed. */
function asPressed(cid: string, hold = false) {
  const shown = new Set([cid])
  const before = pictureOf(S(), shown, newestStored(S().messages[cid]))
  return { hold, patient: true, allowed: () => true, changed: () => cameSince(before, pictureOf(S(), shown, newestStored(S().messages[cid]))) }
}

const bubbleOf = (cid: string, requestId: string) => S().messages[cid]?.find((m: any) => m.requestId === requestId)

/** Her messages that reached the Mac's endpoint, as tries (a repeated key is a second try of the same message). */
function countPosts(b: Base) {
  const posts: string[] = []
  const http = b.http.bind(b)
  b.http = async (method, url, body) => {
    if (method === 'POST' && /\/messages$/.test(url.pathname) && b.httpUp) posts.push(body?.requestId)
    return http(method, url, body)
  }
  return posts
}

/** A page that says when it goes behind and comes back. */
function page() {
  const heard = new Set<() => void>()
  return {
    visibilityState: 'visible',
    addEventListener: (_: string, fn: () => void) => void heard.add(fn),
    removeEventListener: (_: string, fn: () => void) => void heard.delete(fn),
    turn(state: 'visible' | 'hidden') {
      this.visibilityState = state
      for (const fn of [...heard]) fn()
    },
    get listening() {
      return heard.size
    },
  }
}

test('a minute of the app in front, then it is over, once; and it lets go of the page', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = page()
  let clock = 0
  const wait = patience(SEND_PATIENCE_MS, p, () => clock)
  let rang = 0
  wait.onOver(() => rang++)
  clock += SEND_PATIENCE_MS - 1
  t.mock.timers.tick(SEND_PATIENCE_MS - 1)
  assert.equal(wait.over, false)
  clock += 1
  t.mock.timers.tick(1)
  assert.deepEqual([wait.over, rang, p.listening], [true, 1, 0])
  assert.ok(SEND_PATIENCE_MS > 3 * STALL_MS, 'well past the moment the screen says the link is slow')
})

test('time in the background does not count: back in front, it has its whole minute again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = page()
  let clock = 0
  const wait = patience(SEND_PATIENCE_MS, p, () => clock)
  const pass = (ms: number) => {
    clock += ms
    t.mock.timers.tick(ms)
  }
  pass(50_000)
  p.turn('hidden')
  pass(10 * 60_000)
  assert.equal(wait.over, false, 'ten minutes in the background')
  p.turn('visible')
  pass(SEND_PATIENCE_MS - 1)
  assert.equal(wait.over, false, 'its whole minute again once she is back')
  pass(1)
  assert.equal(wait.over, true)
})

test('a timer that rings long after its time rang in a frozen app: that time does not count either', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // No word from the page (a suspended iPhone may not get to say it): the clock says how late the timer is.
  let clock = 0
  const wait = patience(SEND_PATIENCE_MS, undefined, () => clock)
  clock += 5 * 60_000
  t.mock.timers.tick(SEND_PATIENCE_MS)
  assert.equal(wait.over, false, 'five minutes frozen')
  clock += SEND_PATIENCE_MS
  t.mock.timers.tick(SEND_PATIENCE_MS)
  assert.equal(wait.over, true, 'a minute in front once it runs again')
})

test('stopped, it never rings', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = page()
  const wait = patience(SEND_PATIENCE_MS, p, () => 0)
  let rang = 0
  wait.onOver(() => rang++)
  wait.stop()
  t.mock.timers.tick(10 * SEND_PATIENCE_MS)
  assert.deepEqual([wait.over, rang, p.listening], [false, 0, 0])
})

test('a try that does not get there waits for the link and goes once it is back: once, under the same key, by a fresh origin', async () => {
  const b = new Base('mac_paciente')
  b.add('cnv_p', { role: 'assistant', content: 'Dime qué necesitas.' })
  await connect(b)
  const hide = showingConversation('agt_faro', 'cnv_p')
  await store.loadMessages('cnv_p')
  const posts = countPosts(b)
  try {
    // The tunnel died in the iPad's sleep without a word: the socket still looks open, and nothing crosses it.
    b.mute = true
    b.httpUp = false
    b.wsUp = false
    const requestId = 'req_paciente_vuelve'
    const words = 'Llama al fontanero mañana a las 9'
    const sending = store.sendMessage('cnv_p', { text: words, images: [], requestId }, undefined, asPressed('cnv_p'))
    // Its try did not get there; the socket was asked to answer, did not, and the link is seen down.
    await until(() => S().conn !== 'online', 5000, 'the link is seen down')
    assert.deepEqual([bubbleOf('cnv_p', requestId)?.pending, !!bubbleOf('cnv_p', requestId)?.failed], [true, false], 'still «Enviando…»')
    b.mute = false
    b.restore()
    assert.equal(await sending, true)
    const stored = b.conv('cnv_p').filter((m) => m.content === words)
    assert.equal(stored.length, 1, 'stored once')
    assert.equal(stored[0]!.requestId, requestId, 'under the key of its first try')
    assert.deepEqual(posts, [requestId], 'one try reached the Mac: the one after the link was back')
    assert.ok(replaced.length > 0, 'what went after it went by a fresh local origin')
    assert.equal(S().messages.cnv_p.filter((m: any) => m.content === words && m.failed).length, 0, 'never «No se envió»')
    assert.deepEqual(b.unsent, [], 'nothing for the log: it went')
  } finally {
    hide()
    store.detachClient()
  }
})

test('one the Mac kept, its answer lost with the link: once back, its stored copy settles it, and it does not go twice', async () => {
  const b = new Base('mac_recibo')
  b.add('cnv_r', { role: 'assistant', content: '¿Algo más?' })
  await connect(b)
  const hide = showingConversation('agt_faro', 'cnv_r')
  await store.loadMessages('cnv_r')
  const posts = countPosts(b)
  try {
    b.loseReceipts = 1
    b.cutWithReceipt = true
    const requestId = 'req_paciente_recibo'
    const words = 'Reserva la mesa para las 9'
    const sending = store.sendMessage('cnv_r', { text: words, images: [], requestId }, undefined, asPressed('cnv_r'))
    await until(() => S().conn !== 'online', 5000, 'the link went with the answer')
    b.restore()
    assert.equal(await sending, true)
    assert.equal(b.conv('cnv_r').filter((m) => m.content === words).length, 1, 'stored once')
    assert.deepEqual(posts, [requestId], 'not posted again: the return read the conversation, and hers was in it')
    const mine = S().messages.cnv_r.filter((m: any) => m.content === words)
    assert.equal(mine.length, 1, 'one bubble')
    assert.equal(!!mine[0].failed, false)
  } finally {
    hide()
    store.detachClient()
  }
})

test('one whose try did not get there, when something she had not seen came meanwhile, does not go again', async () => {
  const b = new Base('mac_novedad')
  b.add('cnv_n', { role: 'assistant', content: 'Voy a mirar el vuelo.' })
  await connect(b)
  const hide = showingConversation('agt_faro', 'cnv_n')
  await store.loadMessages('cnv_n')
  const posts = countPosts(b)
  try {
    b.mute = true
    b.httpUp = false
    b.wsUp = false
    const requestId = 'req_paciente_novedad'
    const words = 'Y el hotel también'
    const sending = store.sendMessage('cnv_n', { text: words, images: [], requestId }, undefined, asPressed('cnv_n'))
    await until(() => S().conn !== 'online', 5000, 'the link is seen down')
    // Meanwhile Faro said something she has not seen.
    b.add('cnv_n', { role: 'assistant', content: 'El vuelo sale con retraso: a las 11.' })
    b.mute = false
    b.restore()
    assert.equal(await sending, false)
    const bubble = bubbleOf('cnv_n', requestId)
    assert.deepEqual([bubble?.failed, bubble?.outdated], [true, true], 'not sent: her words go back to her (views/Faro.tsx «Llegó algo»)')
    assert.deepEqual(posts, [], 'the Mac never got it')
    assert.deepEqual(b.unsent, [], 'not a lost message: she has it back')
  } finally {
    hide()
    store.detachClient()
  }
})

test('one whose link never comes back says so after its minute, and tells the Mac\'s log why', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const notes: any[] = []
  const listeners = new Set<(s: string) => void>()
  let posts = 0
  const client: any = {
    status: 'online',
    onStatus: (l: (s: string) => void) => {
      listeners.add(l)
      l(client.status)
      return () => listeners.delete(l)
    },
    on: () => () => {},
    connect() {},
    close() {},
    waitForReady: async () => client.status === 'online',
    recheck() {
      client.status = 'connecting'
      for (const l of [...listeners]) l('connecting')
    },
    noteUnsent: (n: unknown) => void notes.push(n),
    request: async () => {
      posts++
      throw new TypeError('Load failed')
    },
  }
  try {
    store.attachClient(client)
    store.setState({ syncing: false })
    store.setState({ asksRead: S().connectionEpoch })
    const requestId = 'req_paciente_nunca'
    const sending = store.sendMessage('cnv_z', { text: 'Recuérdame la reunión', images: [], requestId }, undefined, { patient: true, allowed: () => true, changed: () => false })
    await flush()
    assert.equal(posts, 1, 'its try went, and did not get there')
    t.mock.timers.tick(SEND_PATIENCE_MS - 1)
    await flush()
    assert.deepEqual([bubbleOf('cnv_z', requestId)?.pending, !!bubbleOf('cnv_z', requestId)?.failed], [true, false], 'still «Enviando…»')
    t.mock.timers.tick(1)
    await flush()
    assert.equal(await sending, false)
    assert.deepEqual([bubbleOf('cnv_z', requestId)?.pending, bubbleOf('cnv_z', requestId)?.failed], [false, true], '«No se envió», with «Reintentar»')
    assert.equal(posts, 1, 'no try without a link')
    assert.equal(notes.length, 1)
    assert.deepEqual([notes[0].tries, notes[0].why], [1, 'l'], 'one try, and the link did not come back')
  } finally {
    store.detachClient()
  }
})

test('the Mac\'s log hears of a message that did not go once the socket is ready; a few at most while it is down', async () => {
  const b = new Base('mac_bitacora')
  const c = await connect(b)
  try {
    b.wsUp = false
    b.drop()
    await until(() => S().conn !== 'online', 3000, 'down')
    for (let i = 0; i < 8; i++) c.noteUnsent({ ms: 60_000 + i, tries: 1, why: 'l' })
    assert.deepEqual(b.unsent, [], 'nothing crosses a link that is down')
    b.restore()
    await until(() => b.unsent.length > 0, 20_000, 'told once back')
    await flush()
    assert.equal(b.unsent.length, 5)
    assert.deepEqual(b.unsent[0], { type: 'unsent', ms: 60_000, tries: 1, why: 'l' })
  } finally {
    store.detachClient()
  }
})
