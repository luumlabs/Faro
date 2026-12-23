import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { frames } from './support/window.ts'
import { build, type Plugin } from 'esbuild'
import { destinationOf, onScreen, readTap, readTarget, targetOf, type BookSpot, type Destination, type Known, type Tap } from '../src/api/notices/rules.ts'

/*
 * A tap leads to its place (her words: «me llega una notificación y yo quiero entrar, pero no me salta a ese chat»,
 * and inside the app «le hace falta algo… pero cuando toco no me deja ir a ese lugar»). Every way in (a notification
 * on the iPhone or the Mac, the quiet line on top, «Te toca» over the field, a row of the Bitácora, the strip of a held
 * browser) goes through one rule (rules.ts destinationOf) and one way of getting there (notifications.ts goTo):
 *  - a permission or a question is where its card is: the conversation where Faro asked, when the chat can open it;
 *    otherwise «Por revisar», with that card in view;
 *  - a tap that opened Faro waits for the state however long the link takes (it used to be dropped after 30 s), and
 *    is dropped once it would only move her from what she is doing now;
 *  - choosing a place herself drops a tap still waiting; the last tap wins.
 * Invented agents, conversations and ids only.
 */

const PASS = 'cnv_pasada'
const today = { kind: 'today' } as const
const know = (over: Partial<Known> = {}): Known => ({ approvals: [], asks: [], agents: [{ id: 'faro' }, { id: 'ana' }], background: (c) => c === PASS, ...over })
const book = (card?: string): Destination => ({ kind: 'book', spot: { panel: 'attention', ...(card ? { card } : {}) } })

// ── The way there, as the app runs it ────────────────────────────────────────────────────────────────────

/** The page's own storage: Faro's own pass is known on this device, as asks.ts remembers it. */
const stored = new Map<string, string>([['faro.background', JSON.stringify([PASS])]])
const storage = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, String(v)),
  removeItem: (k: string) => void stored.delete(k),
  clear: () => stored.clear(),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() {
    return stored.size
  },
}
const page = new EventTarget()
const location = { search: '', hash: '', href: 'http://127.0.0.1/' }
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true, writable: true })
Object.assign(page, { location, localStorage: storage }, frames)
Object.assign(globalThis, { window: page, location }, frames)

/** The clock, which a test moves ahead. */
const realNow = Date.now
let ahead = 0
Date.now = () => realNow() + ahead

interface Way {
  goTo(tap: Tap): void
  goToCard(tap: Tap, card: string): void
  forgetTap(): void
  setOpener(fn: ((place: string) => void) | undefined): void
  attachClient(c: unknown): void
  detachClient(): void
  refreshState(): Promise<void>
  loadRhythm(): Promise<unknown>
  flushOutbox(): Promise<void>
  takeRequest(): { agentId: string; conversationId: string } | undefined
  takeBook(): BookSpot | undefined
  requestConversation(agentId: string, conversationId: string, card?: string): void
  wantedCard(): { conversationId: string; card: string } | undefined
  requestBook(spot: BookSpot): void
  forgetRequests(): void
  setState(patch: Record<string, unknown>): void
}

/** The modules as the app runs them; `phone`: as on the iPhone (api/platform.ts says «mobile»), nothing else changed. */
async function bundle(phone = false): Promise<Way> {
  const platformFile = fileURLToPath(new URL('../src/api/platform.ts', import.meta.url))
  const asPhone: Plugin = {
    name: 'as-phone',
    setup: (b) =>
      void b.onLoad({ filter: /src[\\/]api[\\/]platform\.ts$/ }, () => {
        const source = readFileSync(platformFile, 'utf8')
        const contents = source.replace(/export const platform: PlatformKind = [^\n]+/, "export const platform: PlatformKind = 'mobile'")
        assert.notEqual(contents, source, 'the platform line is where this test expects it')
        return { contents, loader: 'ts' }
      }),
  }
  const out = await build({
    stdin: {
      contents:
        "export { flushOutbox, loadRhythm } from '../src/api/asks.ts'; export { goTo, goToCard, forgetTap, setOpener } from '../src/api/notifications.ts'; export { attachClient, detachClient, refreshState, takeRequest, takeBook, requestConversation, requestBook, forgetRequests, wantedCard, setState } from '../src/api/store.ts'",
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    logLevel: 'silent',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/server'],
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env': '{"DEV":false,"PROD":true}' },
    plugins: [{ name: 'no-css', setup: (b) => void b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' })) }, ...(phone ? [asPhone] : [])],
  })
  const module = { exports: {} as Way }
  new Function('require', 'module', 'exports', out.outputFiles[0]!.text)(createRequire(new URL('../package.json', import.meta.url)), module, module.exports)
  return module.exports
}
const way = await bundle()
const phone = await bundle(true)

const AT = '2026-12-08T09:00:00.000Z'
const approval = (id: string, agentId: string, conversationId: string | null) => ({
  id,
  agentId,
  conversationId,
  tool: 'browser_click',
  category: 'payment',
  tier: 2,
  title: 'Pagar 12 € en la librería',
  details: {},
  action: { amountCents: 1200, currency: 'EUR', merchant: 'Librería del Puerto' },
  actionHash: `hash_${id}`,
  tainted: false,
  status: 'pending',
  expiresAt: '2026-12-08T10:00:00.000Z',
  createdAt: AT,
})

/** The Mac, as the page sees it: her agents and what waits for her. */
const mac = {
  state: {
    agents: [{ id: 'faro', name: 'Faro', role: 'main' }, { id: 'ana', name: 'Ana', role: 'agent' }],
    approvals: [approval('apr_viaje', 'ana', 'cnv_viaje'), approval('apr_pasada', 'faro', PASS)],
    running: [] as string[],
  },
}
const client = {
  onUnauthorized: undefined as unknown,
  get: async (path: string) => (path === '/api/state' ? mac.state : path === '/api/rhythm' ? { vigia: { conversationId: PASS } } : null),
  post: async () => ({}),
  put: async () => ({}),
  patch: async () => ({}),
  del: async () => ({}),
  signed: async () => ({}),
  waitForReady: async () => true,
  on: () => () => {},
  onStatus: (listener: (s: string) => void) => {
    listener('online')
    return () => {}
  },
  connect() {},
  close() {},
  send() {},
  watch() {},
  watchComputer() {},
  wake() {},
  holdMedia: async () => '',
  releaseMedia() {},
  mediaBlob: () => undefined,
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Where she was taken (the places), and which conversation or spot of the Bitácora was asked for. */
function watch(w: Way = way) {
  const places: string[] = []
  const events: string[] = []
  const levels: (string | undefined)[] = []
  const hear = (e: Event) => {
    events.push(e.type)
    if (e.type === 'faro:open-settings') levels.push((e as CustomEvent<{ level?: string }>).detail.level)
  }
  w.setOpener((p) => void places.push(p))
  page.addEventListener('faro:open-conversation', hear)
  page.addEventListener('faro:open-book', hear)
  page.addEventListener('faro:open-settings', hear)
  return {
    places,
    events,
    levels,
    stop() {
      w.setOpener(undefined)
      page.removeEventListener('faro:open-conversation', hear)
      page.removeEventListener('faro:open-book', hear)
      page.removeEventListener('faro:open-settings', hear)
    },
  }
}

/** The link comes up: the state is read. */
async function linkUp(w: Way = way) {
  w.attachClient(client)
  // Detaching forgets the previous Mac's background conversation IDs.
  await w.loadRhythm()
  await w.refreshState()
  await settle()
}

/** Each test starts with Faro just opened: nothing read, nothing asked for, the clock where it is. */
function fresh(w: Way = way) {
  w.forgetTap()
  w.detachClient()
  w.forgetRequests()
  ahead = 0
}

// ── The rule ─────────────────────────────────────────────────────────────────────────────────────────────

test('a permission leads to the conversation where Faro asked; one the chat cannot open, to «Por revisar» with its card', () => {
  const k = know({
    approvals: [
      { id: 'apr_viaje', agentId: 'ana', conversationId: 'cnv_viaje' },
      { id: 'apr_pasada', agentId: 'faro', conversationId: PASS },
      { id: 'apr_suelto', agentId: 'faro', conversationId: null },
      // An agent this device does not show (put away while Faro works alone): its conversation does not open here.
      { id: 'apr_marta', agentId: 'marta', conversationId: 'cnv_marta' },
    ],
  })
  const tap = (approvalId: string): Tap => ({ noticeId: 'ntf_1', approvalId, target: today })
  // With the card it came for: the conversation opens at its end, and that card may be above the last one.
  assert.deepEqual(destinationOf(tap('apr_viaje'), k), { kind: 'conversation', agentId: 'ana', conversationId: 'cnv_viaje', card: 'apr:apr_viaje' })
  assert.deepEqual(destinationOf(tap('apr_pasada'), k), book('apr:apr_pasada'))
  assert.deepEqual(destinationOf(tap('apr_suelto'), k), book('apr:apr_suelto'))
  assert.deepEqual(destinationOf(tap('apr_marta'), k), book('apr:apr_marta'))
  // Decided meanwhile: where its notice pointed, never the phone's index of sections.
  assert.deepEqual(destinationOf(tap('apr_decidido'), k), book())
})

test('a question leads to where it was asked; one asked out of sight, to «Por revisar» with its card', () => {
  const k = know({
    asks: [
      { id: 'ask_viaje', agentId: 'ana', conversationId: 'cnv_viaje' },
      { id: 'ask_suelta', agentId: 'faro', conversationId: null },
      { id: 'ask_pasada', agentId: 'faro', conversationId: PASS },
    ],
  })
  const tap = (askId: string, agentId: string, conversationId?: string): Tap => ({ askId, target: { kind: 'conversation', agentId, ...(conversationId ? { conversationId } : {}) } })
  assert.deepEqual(destinationOf(tap('ask_viaje', 'ana', 'cnv_viaje'), k), { kind: 'conversation', agentId: 'ana', conversationId: 'cnv_viaje', card: 'ask:ask_viaje' })
  assert.deepEqual(destinationOf(tap('ask_suelta', 'faro'), k), book('ask:ask_suelta'))
  assert.deepEqual(destinationOf(tap('ask_pasada', 'faro', PASS), k), book('ask:ask_pasada'))
  // Answered meanwhile (its card is no longer drawn): where its notice pointed; out of sight, still «Por revisar».
  assert.deepEqual(destinationOf(tap('ask_contestada', 'ana', 'cnv_viaje'), know()), { kind: 'conversation', agentId: 'ana', conversationId: 'cnv_viaje' })
  assert.deepEqual(destinationOf(tap('ask_contestada', 'faro', PASS), know()), book())
  assert.deepEqual(destinationOf(tap('ask_contestada', 'faro'), know()), book())
})

test('a notice leads to its conversation, one from a pass to the agent’s chat, the Bitácora’s to «Por revisar», Ajustes’ to its page', () => {
  const k = know()
  assert.deepEqual(destinationOf({ noticeId: 'ntf_1', target: { kind: 'conversation', agentId: 'ana', conversationId: 'cnv_viaje', live: true } }, k), { kind: 'conversation', agentId: 'ana', conversationId: 'cnv_viaje' })
  assert.deepEqual(destinationOf({ noticeId: 'ntf_2', target: { kind: 'conversation', agentId: 'faro', conversationId: PASS } }, k), { kind: 'conversation', agentId: 'faro' })
  assert.deepEqual(destinationOf({ noticeId: 'ntf_3', target: today }, k), book())
  assert.deepEqual(destinationOf({ noticeId: 'ntf_4', target: { kind: 'settings', level: 'conexiones' } }, k), { kind: 'settings', level: 'conexiones' })
  assert.deepEqual(destinationOf({ noticeId: 'ntf_5', target: { kind: 'settings' } }, k), { kind: 'settings' })
  assert.deepEqual(destinationOf({ target: { kind: 'conversation', agentId: 'ana' } }, k), { kind: 'conversation', agentId: 'ana' })
})

test('a notice of what Faro found out by itself opens its notebook, in «Entre manos»', async () => {
  const target = targetOf({ kind: 'reminder', agentId: 'faro', conversationId: PASS, folder: 'fol_1' })
  assert.deepEqual(target, { kind: 'folder', folder: 'fol_1' })
  assert.deepEqual(readTarget(target), target)
  assert.deepEqual(readTarget({ kind: 'folder', folder: '../otra' }), today, 'only a name that could be one')
  assert.deepEqual(destinationOf({ noticeId: 'ntf_6', target }, know()), { kind: 'book', spot: { panel: 'live', folder: 'fol_1' } })
  // Looking at the Bitácora is not having read that notebook: the notice still says it.
  assert.equal(onScreen(target, { place: 'bitacora', covered: false, chat: null }), false)
  fresh()
  await linkUp()
  const seen = watch()
  try {
    way.goTo(readTap({ noticeId: 'ntf_6', target }))
    assert.deepEqual([seen.places, way.takeBook()], [['bitacora'], { panel: 'live', folder: 'fol_1' }])
  } finally {
    seen.stop()
  }
})

test('what a notification carries is read as data: an unknown place, level or id is no way in', () => {
  assert.deepEqual(readTarget({ kind: 'settings', level: '__proto__' }), { kind: 'settings' })
  assert.deepEqual(readTarget({ kind: 'settings', level: 'toString' }), { kind: 'settings' })
  assert.deepEqual(readTarget({ kind: 'settings', section: 'connections' }), { kind: 'settings' })
  assert.deepEqual(readTarget({ kind: 'calendar' }), today)
  assert.deepEqual(readTap({ approvalId: 42, askId: '', noticeId: null, target: { kind: 'conversation' } }), { target: today })
})

// ── Getting there ───────────────────────────────────────────────────────────────────────────────────────

test('a tap that opened Faro waits for the state, however long the link takes, then lands where the card is', async () => {
  fresh()
  const seen = watch()
  try {
    way.goTo(readTap({ noticeId: 'ntf_1', approvalId: 'apr_viaje', target: { kind: 'today' } }))
    await settle()
    assert.deepEqual(seen.places, [], 'nothing read yet: it does not guess')
    // Much longer than the 30 s a request used to last.
    ahead = 5 * 60_000
    await linkUp()
    assert.deepEqual(seen.places, ['faro'])
    assert.deepEqual(way.takeRequest(), { agentId: 'ana', conversationId: 'cnv_viaje' })
    assert.equal(way.takeRequest(), undefined, 'taken once')
    assert.deepEqual(way.wantedCard(), { conversationId: 'cnv_viaje', card: 'apr:apr_viaje' }, 'and that card, to bring into view there')
  } finally {
    seen.stop()
  }
})

test('a permission in one of Faro’s own passes opens «Por revisar» with its card in view', async () => {
  fresh()
  await linkUp()
  const seen = watch()
  try {
    way.goTo(readTap({ noticeId: 'ntf_2', approvalId: 'apr_pasada', target: { kind: 'today' } }))
    assert.deepEqual(seen.places, ['bitacora'], 'the state is known: at once')
    assert.deepEqual(seen.events, ['faro:open-book'])
    assert.deepEqual(way.takeBook(), { panel: 'attention', card: 'apr:apr_pasada' })
    assert.equal(way.takeBook(), undefined, 'taken once')
    assert.equal(way.takeRequest(), undefined, 'no conversation asked for')
    // One this Mac does not know was decided meanwhile (its link is always live): where its notice pointed, at once.
    way.goTo(readTap({ noticeId: 'ntf_3', approvalId: 'apr_decidida', target: { kind: 'today' } }))
    assert.deepEqual(seen.places, ['bitacora', 'bitacora'])
    assert.deepEqual(way.takeBook(), { panel: 'attention' })
  } finally {
    seen.stop()
  }
})

test('the last tap wins; choosing a place herself drops a tap still waiting; a tap too old is dropped', async () => {
  fresh()
  const seen = watch()
  try {
    way.goTo(readTap({ approvalId: 'apr_pasada', target: { kind: 'today' } }))
    way.goTo(readTap({ approvalId: 'apr_viaje', target: { kind: 'today' } }))
    await linkUp()
    assert.deepEqual(seen.places, ['faro'])
    assert.equal(way.takeBook(), undefined)
    assert.deepEqual(way.takeRequest(), { agentId: 'ana', conversationId: 'cnv_viaje' })

    fresh()
    seen.places.length = 0
    way.goTo(readTap({ approvalId: 'apr_viaje', target: { kind: 'today' } }))
    // She tapped «Bitácora» herself (App.tsx choosePlace).
    way.forgetTap()
    way.forgetRequests()
    await linkUp()
    assert.deepEqual(seen.places, [], 'her own choice stands')
    assert.equal(way.takeRequest(), undefined)

    fresh()
    way.goTo(readTap({ approvalId: 'apr_viaje', target: { kind: 'today' } }))
    ahead = 11 * 60_000
    await linkUp()
    assert.deepEqual(seen.places, [], 'that late, it would only move her from what she is doing now')
  } finally {
    seen.stop()
  }
})

test('a connection to sign in to again and a new device lead to their own pages of Ajustes', async () => {
  const connection = { kind: 'connector', agentId: null, conversationId: null, thread: null }
  const device = { ...connection, thread: 'device:dev_nuevo' }
  for (const [w, page] of [[way, 'iphone'], [phone, undefined]] as const) {
    fresh(w)
    await linkUp(w)
    const seen = watch(w)
    try {
      w.goTo(readTap({ target: targetOf(connection) }))
      w.goTo(readTap({ target: targetOf(device) }))
      // The page a phone has of that name is its own connection, with nothing about the others.
      assert.deepEqual(seen.levels, ['conexiones', page])
    } finally {
      seen.stop()
    }
  }
})

test('«Te toca» goes to the conversation that holds the card, or to «Por revisar» with that card', async () => {
  fresh()
  await linkUp()
  const seen = watch()
  try {
    way.goToCard({ approvalId: 'apr_viaje', target: { kind: 'conversation', agentId: 'ana', conversationId: 'cnv_viaje' } }, 'apr:apr_viaje')
    assert.deepEqual(seen.places, ['faro'])
    assert.deepEqual(way.takeRequest(), { agentId: 'ana', conversationId: 'cnv_viaje' })
    assert.deepEqual(way.wantedCard(), { conversationId: 'cnv_viaje', card: 'apr:apr_viaje' })
    way.goToCard({ approvalId: 'apr_pasada', target: { kind: 'today' } }, 'apr:apr_pasada')
    assert.deepEqual(seen.places, ['faro', 'bitacora'])
    assert.deepEqual(way.takeBook(), { panel: 'attention', card: 'apr:apr_pasada' })
    assert.equal(way.wantedCard(), undefined, 'going to the Bitácora, no card is looked for in a chat')
    // Its card in no conversation the chat opens (a pass the notice named): never the agent’s chat, where it is not.
    way.goToCard({ askId: 'ask_pasada', target: { kind: 'conversation', agentId: 'faro', conversationId: PASS } }, 'ask:ask_pasada')
    assert.deepEqual(seen.places, ['faro', 'bitacora', 'bitacora'])
    assert.deepEqual(way.takeBook(), { panel: 'attention' })
  } finally {
    seen.stop()
  }
})

test('on the iPhone, a permission asked while Faro was in the background is waited for, briefly, then leads to its conversation', async () => {
  fresh(phone)
  await linkUp(phone)
  const seen = watch(phone)
  mock.timers.enable({ apis: ['setTimeout'] })
  const before = mac.state.approvals
  try {
    // Known: at once, as anywhere.
    phone.goTo(readTap({ approvalId: 'apr_viaje', target: { kind: 'today' } }))
    assert.deepEqual(seen.places, ['faro'])
    assert.deepEqual(phone.takeRequest(), { agentId: 'ana', conversationId: 'cnv_viaje' })

    // Asked while Faro was in the background: the tap brought it back, and the permission comes with the state.
    phone.goTo(readTap({ noticeId: 'ntf_4', approvalId: 'apr_nueva', target: { kind: 'today' } }))
    assert.deepEqual(seen.places, ['faro'], 'not known yet: it waits instead of guessing')
    mac.state = { ...mac.state, approvals: [...before, approval('apr_nueva', 'ana', 'cnv_nueva')] }
    await phone.refreshState()
    await settle()
    assert.deepEqual(seen.places, ['faro', 'faro'])
    assert.deepEqual(phone.takeRequest(), { agentId: 'ana', conversationId: 'cnv_nueva' })
    assert.deepEqual(phone.wantedCard(), { conversationId: 'cnv_nueva', card: 'apr:apr_nueva' })

    // Decided meanwhile: once the state has been read again, where its notice pointed («Por revisar»).
    phone.goTo(readTap({ approvalId: 'apr_decidida', target: { kind: 'today' } }))
    phone.setState({ syncing: true })
    assert.deepEqual(seen.places, ['faro', 'faro'], 'the return is still reading the state')
    phone.setState({ syncing: false })
    assert.deepEqual(seen.places, ['faro', 'faro', 'bitacora'])
    assert.deepEqual(phone.takeBook(), { panel: 'attention' })

    // No return under way: a few seconds at most.
    phone.goTo(readTap({ approvalId: 'apr_decidida', target: { kind: 'today' } }))
    mock.timers.tick(3_999)
    assert.deepEqual(seen.places, ['faro', 'faro', 'bitacora'])
    mock.timers.tick(1)
    assert.deepEqual(seen.places, ['faro', 'faro', 'bitacora', 'bitacora'])

    // She chose a place herself meanwhile: nothing follows.
    phone.goTo(readTap({ approvalId: 'apr_decidida', target: { kind: 'today' } }))
    phone.forgetTap()
    mock.timers.tick(10_000)
    phone.setState({ syncing: true })
    phone.setState({ syncing: false })
    assert.deepEqual(seen.places, ['faro', 'faro', 'bitacora', 'bitacora'])
  } finally {
    mac.state = { ...mac.state, approvals: before }
    mock.timers.reset()
    seen.stop()
  }
})

test('a request lasts while the place draws (well past 30 s), is taken once, and one replaces the other', () => {
  fresh()
  way.requestConversation('ana', 'cnv_viaje')
  ahead = 31_000
  assert.deepEqual(way.takeRequest(), { agentId: 'ana', conversationId: 'cnv_viaje' })
  assert.equal(way.takeRequest(), undefined)

  ahead = 0
  way.requestConversation('ana', 'cnv_viaje')
  ahead = 11 * 60_000
  assert.equal(way.takeRequest(), undefined, 'too old: not followed')

  ahead = 0
  way.requestConversation('ana', 'cnv_viaje')
  way.requestBook({ panel: 'attention', card: 'ask:ask_1' })
  assert.equal(way.takeRequest(), undefined, 'the later one stands')
  assert.deepEqual(way.takeBook(), { panel: 'attention', card: 'ask:ask_1' })

  way.requestBook({ panel: 'attention' })
  way.requestConversation('ana', 'cnv_viaje')
  assert.equal(way.takeBook(), undefined)
  way.forgetRequests()
  assert.equal(way.takeRequest(), undefined, 'her own choice forgets it')

  // The card a tap came for is looked for while the conversation opens, not long after; her own choice forgets it.
  way.requestConversation('ana', 'cnv_viaje', 'apr:apr_viaje')
  assert.deepEqual(way.wantedCard(), { conversationId: 'cnv_viaje', card: 'apr:apr_viaje' })
  ahead = 3 * 60_000
  assert.equal(way.wantedCard(), undefined)
  ahead = 0
  way.requestConversation('ana', 'cnv_viaje', 'apr:apr_viaje')
  way.forgetRequests()
  assert.equal(way.wantedCard(), undefined)
  way.requestConversation('ana', 'cnv_viaje', 'apr:apr_viaje')
  way.requestConversation('ana', 'cnv_otra')
  assert.equal(way.wantedCard(), undefined, 'a later tap without a card asks for none')
  Date.now = realNow
})

test('a replacement client reads its own rhythm while the old client is still responding', async t => {
  fresh()
  t.after(() => way.detachClient())
  let releaseOld!: (r: unknown) => void
  let releaseNext!: (r: unknown) => void
  let requests = 0
  way.attachClient({ ...client, get: () => new Promise(resolve => { releaseOld = resolve }) })
  const old = way.loadRhythm()
  way.attachClient({ ...client, get: () => { requests++; return new Promise(resolve => { releaseNext = resolve }) } })
  const next = way.loadRhythm()
  assert.equal(requests, 1)
  releaseOld({ vigia: { conversationId: 'old' } })
  assert.equal(await old, null)
  assert.equal(way.loadRhythm(), next)
  releaseNext({ vigia: { conversationId: 'new' } })
  assert.equal((await next as any).vigia.conversationId, 'new')
  const again = way.loadRhythm()
  assert.equal(requests, 2)
  releaseNext({ vigia: { conversationId: 'fresh' } })
  assert.equal((await again as any).vigia.conversationId, 'fresh')
})

test('a reconnect during a notification answer keeps unconfirmed choices and protects newer ones', async t => {
  fresh()
  t.after(() => way.detachClient())
  const key = 'faro.asks.outbox'
  const now = Date.now()
  const first = { id: 'ask_one', at: now, c: { option: 'yes' } }
  const second = { id: 'ask_two', at: now, c: { option: 'no' } }
  const replacement = { ...second, at: now + 1, c: { option: 'yes' } }
  let release!: (r: unknown) => void
  const calls: string[] = []
  way.attachClient({ ...client, get: () => new Promise(resolve => { release = resolve }) })
  storage.setItem(key, JSON.stringify([first, second]))
  const earlier = way.flushOutbox()
  way.attachClient({ ...client, get: async (url: string) => {
    calls.push(url)
    if (calls.length === 1) storage.setItem(key, JSON.stringify([first, replacement]))
    return null
  } })
  await way.flushOutbox()
  release(null)
  await earlier
  assert.deepEqual(calls, ['/api/asks/ask_one'])
  assert.deepEqual(JSON.parse(storage.getItem(key) ?? '[]'), [replacement])
  await way.flushOutbox()
  assert.deepEqual(calls, ['/api/asks/ask_one', '/api/asks/ask_two'])
  assert.equal(storage.getItem(key), null)
})

test('a failed delivery remains queued for the next connection, but unpairing clears it', async () => {
  fresh()
  const key = 'faro.asks.outbox'
  way.attachClient({ ...client, get: async () => { throw new Error('disconnected') } })
  const queued = [{ id: 'ask_retry', at: Date.now(), c: { option: 'yes' } }]
  storage.setItem(key, JSON.stringify(queued))
  await way.flushOutbox()
  assert.deepEqual(JSON.parse(storage.getItem(key) ?? '[]'), queued)
  way.detachClient()
  assert.equal(storage.getItem(key), null)
})
