import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createElement, type Context, type ReactElement, type ReactNode } from 'react'
import { t as text } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * What the screen lets her do while the link to her base is not confirmed (api/link.ts), in a page, over the real store,
 * drafts and questions (support/chat-view.ts) and a Mac the test holds:
 *  - a control whose effect is on the Mac (a permission's answers, a question's answers, Stop) is there to read, greyed
 *    until the link is live, and no key answers for it meanwhile; live, it answers, once;
 *  - her message is not held back: Send works, its bubble says «Enviando…» at once, its words wait in the field's draft,
 *    and it goes once, after the fresh picture is in; a password or a code neither goes nor waits anywhere.
 * Invented people, sites and keys only.
 */

type Link = 'live' | 'settling' | 'slow' | 'away'
const NOT_LIVE: Link[] = ['settling', 'slow', 'away']
const CNV = 'cnv_lucia'
/** Her draft is kept under the conversation she writes in. */
const SCOPE = CNV
const AGENT = { id: 'agt_faro', name: 'Faro', role: 'main', glyph: 'faro', color: '', tagline: '', persona: '', provider: 'local', model: 'synthetic', reasoning: 'auto', tools: [], notes: '' }
const AT = '2026-12-01T09:00:00.000Z'
const CONVERSATION = { id: CNV, agentId: AGENT.id, title: 'Cena', incognito: false, main: true, createdAt: AT, updatedAt: AT }
const said = (id: string, seq: number, role: 'user' | 'assistant', content: string) => ({ id, seq, conversationId: CNV, role, content, reasoning: '', source: role === 'user' ? 'mac' : 'agent', hidden: false, createdAt: AT })

/** The Mac, as this page sees it: what it was asked, and how it answers. */
const mac = {
  calls: [] as { method: string; path: string; body: any }[],
  /** How long the page of her conversation takes to come back (ms). */
  readDelay: 0,
  messages: [said('msg_1', 1, 'user', 'Hola'), said('msg_2', 2, 'assistant', 'Hola, Lucía.')] as ReturnType<typeof said>[],
  asks: new Map<string, any>(),
  route(method: string, path: string, body: any) {
    mac.calls.push({ method, path, body })
    if (method === 'GET' && path === `/api/agents/${AGENT.id}/current`) return CONVERSATION
    if (method === 'GET' && path === `/api/conversations/${CNV}`) return CONVERSATION
    if (method === 'GET' && path.startsWith(`/api/conversations/${CNV}/messages`)) return [...mac.messages]
    if (method === 'GET' && path.startsWith('/api/vault/create-requests')) return []
    if (method === 'GET' && path.startsWith('/api/provider-key')) return { request: undefined }
    if (method === 'GET' && path.startsWith('/api/asks/')) return mac.asks.get(decodeURIComponent(path.slice('/api/asks/'.length)))
    if (method === 'GET' && path.startsWith('/api/asks')) return [...mac.asks.values()]
    if (method === 'POST' && path === `/api/conversations/${CNV}/messages`) {
      const seq = Math.max(0, ...mac.messages.map((m) => m.seq)) + 1
      const stored = said(`msg_${seq}`, seq, 'user', body.text)
      mac.messages.push(stored)
      return { ok: true, messageId: stored.id, conversationId: CNV }
    }
    if (method === 'POST' && /^\/api\/asks\/[^/]+\/answer$/.test(path)) {
      const id = decodeURIComponent(path.split('/')[3]!)
      return { ...mac.asks.get(id), status: 'answered', answer: { option: body.option ?? null, label: 'x', text: body.text ?? null, at: AT } }
    }
    if (method === 'POST' && /^\/api\/approvals\/[^/]+\/decide$/.test(path)) return { ok: true }
    return method === 'GET' ? null : {}
  },
  /** What reached the Mac that acts there. */
  posts: (re: RegExp) => mac.calls.filter((c) => c.method === 'POST' && re.test(c.path)),
}

/** The page's own storage: whatever the interface writes there, a test can read. */
const stored = new Map<string, string>()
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
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true, writable: true })

interface View {
  TopSlotsContext: Context<{ context: HTMLElement | null; tools: HTMLElement | null }>
  LinkContext: Context<{ link: Link; retry?: () => void; leave?: () => void }>
  Faro: (p: object) => ReactElement
  AskCard: (p: { ask: unknown }) => ReactElement
  PermissionCard: (p: { approval: unknown; keys?: boolean }) => ReactElement
  attachClient: (c: unknown) => void
  getState: () => { connectionEpoch: number; messages: Record<string, { id: string; content: string; failed?: boolean; pending?: boolean; requestId?: string }[]> }
  useStore: <T>(pick: (s: { asks: { id: string }[] }) => T) => T
  setState: (p: object) => void
  upsertAsk: (a: unknown) => void
  readDraft: (id: string) => string
  flushDrafts: () => void
  loadMessages: (id: string) => Promise<void>
}

/** The view as the app runs it, bundled whole with the link's context and the permission card: one copy of each. */
async function bundle(): Promise<View> {
  const out = await build({
    stdin: {
      contents: "export * from './support/chat-view.ts'; export { LinkContext } from '../src/api/link.ts'; export { PermissionCard } from '../src/ui/PermissionCard.tsx'",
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
    plugins: [{ name: 'no-css', setup: (b) => void b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' })) }],
  })
  const module = { exports: {} as View }
  new Function('require', 'module', 'exports', out.outputFiles[0]!.text)(createRequire(new URL('../package.json', import.meta.url)), module, module.exports)
  return module.exports
}

// The view first, while node has no page (its language stays Spanish), then the page, then react-dom.
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} }, location: { search: '', hash: '', href: 'http://127.0.0.1/' } })
const view = await bundle()
const dom = installDom()
withFields(dom)
withWindowAsks(dom)
Object.assign(globalThis, { HTMLTextAreaElement: FakeElement, location: { search: '', hash: '', href: 'http://127.0.0.1/' } })
Object.assign(dom.window, { location: (globalThis as { location: unknown }).location, innerWidth: 1280, innerHeight: 800, localStorage: storage, open() {} })
;(FakeElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {}
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

/** The socket, as the store hears it: the test says when it is up. */
let status: 'online' | 'connecting' = 'online'
const heard = new Set<(s: string) => void>()
const client = {
  onUnauthorized: undefined as unknown,
  get: async (path: string) => {
    if (mac.readDelay && path.startsWith(`/api/conversations/${CNV}/messages`)) await new Promise((r) => setTimeout(r, mac.readDelay))
    return mac.route('GET', path, undefined)
  },
  post: async (path: string, body: unknown = {}) => mac.route('POST', path, body),
  put: async (path: string, body: unknown) => mac.route('PUT', path, body),
  patch: async (path: string, body: unknown) => mac.route('PATCH', path, body),
  del: async (path: string) => mac.route('DELETE', path, undefined),
  signed: async (method: string, path: string, body: unknown) => mac.route(method, path, body),
  waitForReady: async () => status === 'online',
  on: () => () => {},
  onStatus: (listener: (s: string) => void) => {
    heard.add(listener)
    listener(status)
    return () => heard.delete(listener)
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
view.setState({ agents: [AGENT] })
view.attachClient(client)

/** The link as the store sees it: the socket and the return's reads. */
function socket(now: 'online' | 'connecting') {
  status = now
  for (const l of [...heard]) l(now)
}
/**
 * The return's own reads are in: the picture (the state, and the conversation on screen read again, as store.ts does
 * on `ready` before its return is over), and her open questions (api/asks.ts loadAsks).
 */
async function pictureIn() {
  if (view.getState().messages[CNV]) await view.loadMessages(CNV)
  view.setState({ syncing: false })
  view.setState({ asksRead: view.getState().connectionEpoch })
}

const fire = (el: FakeElement, type: string) => el.dispatchEvent(new FakeEvent(type, { bubbles: true, cancelable: true }))
const words = (el: FakeElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()
const button = (where: FakeElement, label: string) => where.querySelectorAll('button').find((b) => words(b) === label || b.getAttribute('aria-label') === label)
const off = (b: FakeElement | undefined) => !!b && b.hasAttribute('disabled')
const kept = () => JSON.stringify([...stored.entries()])

/** Something on screen under the link's context; `link()` changes it as App.tsx would. */
async function mount(t: TestContext, element: ReactNode, link: Link) {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  const draw = (l: Link) => flushSync(() => root.render(createElement(view.LinkContext.Provider, { value: { link: l } }, element)))
  draw(link)
  await settle(80)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  return {
    host,
    link: async (l: Link) => {
      draw(l)
      await settle(40)
    },
  }
}

// ── A permission ────────────────────────────────────────────────────────────────────────────────────────────

const approval = (id: string) => ({
  id,
  agentId: AGENT.id,
  conversationId: null,
  tool: 'mail_send',
  category: 'messages',
  tier: 2,
  title: 'Enviar correo a Inés',
  details: { Para: 'ines@correo.example', Asunto: 'Cena del viernes', Mensaje: 'Reservado a las 21:00 para cuatro.' },
  action: {},
  actionHash: 'a'.repeat(64),
  tainted: false,
  status: 'pending',
  // An hour from now: as a permission waits (never weeks; a timer that long does not fit a browser's either).
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  createdAt: AT,
})

test('a permission is there to read while the link comes back, its answers greyed and its keys quiet; live, it answers once', async (t) => {
  mac.calls.length = 0
  const id = 'apr_enlace_1'
  const yes = text('approvalCard.siEnvialo')
  const no = text('approvalCard.ahoraNo')
  const c = await mount(t, createElement(view.PermissionCard as never, { approval: approval(id), keys: true }), 'settling')
  assert.match(words(c.host), /Cena del viernes/, 'what it asks is on screen')
  // The keys are armed only after it could be read (components/approval-model.ts KEYS_ARM_MS).
  await settle(450)
  for (const link of NOT_LIVE) {
    await c.link(link)
    assert.ok(off(button(c.host, yes)), `«${yes}» waits (${link})`)
    assert.ok(off(button(c.host, no)), `«${no}» waits (${link})`)
    fire(button(c.host, yes)!, 'click')
    fire(button(c.host, no)!, 'click')
    dom.window.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
    dom.window.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await settle(40)
    assert.equal(mac.posts(/\/decide$/).length, 0, `nothing decided while ${link}`)
  }
  await c.link('live')
  assert.ok(!off(button(c.host, yes)) && !off(button(c.host, no)), 'live: both answer')
  fire(button(c.host, no)!, 'click')
  await settle(60)
  assert.deepEqual(mac.posts(/\/decide$/).map((p) => [p.path, p.body.decision]), [[`/api/approvals/${id}/decide`, 'deny']])
})

test('live, the keys answer again: Esc says no, once', async (t) => {
  mac.calls.length = 0
  const id = 'apr_enlace_2'
  const c = await mount(t, createElement(view.PermissionCard as never, { approval: approval(id), keys: true }), 'slow')
  await settle(450)
  dom.window.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await settle(40)
  assert.equal(mac.posts(/\/decide$/).length, 0)
  await c.link('live')
  dom.window.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await settle(60)
  assert.deepEqual(mac.posts(/\/decide$/).map((p) => p.body.decision), ['deny'])
})

// ── A question ──────────────────────────────────────────────────────────────────────────────────────────────

const ask = (id: string) => ({
  id,
  agentId: AGENT.id,
  conversationId: CNV,
  question: '¿Reservo en el italiano de la plaza o en el de siempre?',
  why: '',
  options: [
    { id: 'o1', label: 'El de la plaza', then: 'Reserva en el de la plaza.', recommended: true },
    { id: 'o2', label: 'El de siempre', then: 'Reserva en el de siempre.', recommended: false },
  ],
  status: 'open',
  nivel: 'ahora',
  later: false,
  answer: null,
  routine: false,
  expiresAt: '2099-01-01T00:00:00.000Z',
  createdAt: AT,
  updatedAt: AT,
})

/** The card as the thread draws it: from the store's question. */
function StoredCard({ id }: { id: string }) {
  const a = view.useStore((s) => s.asks.find((x) => x.id === id))
  return a ? createElement(view.AskCard as never, { ask: a }) : null
}

test('a question waits for the link to be answered, but she can start writing her own answer', async (t) => {
  mac.calls.length = 0
  const id = 'ask_enlace_1'
  const a = ask(id)
  mac.asks.set(id, a)
  view.upsertAsk(a)
  const c = await mount(t, createElement(StoredCard, { id }), 'settling')
  for (const link of NOT_LIVE) {
    await c.link(link)
    for (const label of ['El de la plaza', 'El de siempre', text('ui.masTarde')]) assert.ok(off(button(c.host, label)), `«${label}» waits (${link})`)
    assert.ok(!off(button(c.host, text('ui.otraCosa'))), '«Otra cosa» only opens her field here')
    fire(button(c.host, 'El de la plaza')!, 'click')
    await settle(40)
    assert.equal(mac.posts(/\/answer$/).length, 0, `nothing answered while ${link}`)
  }
  // Her own words: the field opens and she writes; the answer itself waits for the link.
  fire(button(c.host, text('ui.otraCosa'))!, 'click')
  await settle()
  const field = c.host.querySelector('form.ask-write input')!
  // A field with no `type` attribute is a text field in a browser (its `type` reads «text»); so it is here.
  Object.defineProperty(field, 'type', { configurable: true, get: () => field.getAttribute('type') || 'text', set: (v: string) => field.setAttribute('type', v) })
  typeInto(field, 'En el de la plaza, a las nueve')
  await settle()
  assert.equal(valueOf(field), 'En el de la plaza, a las nueve')
  assert.ok(off(button(c.host, text('ui.responder'))))
  fire(c.host.querySelector('form.ask-write')!, 'submit')
  await settle(40)
  assert.equal(mac.posts(/\/answer$/).length, 0)
  await c.link('live')
  assert.ok(!off(button(c.host, text('ui.responder'))))
  fire(c.host.querySelector('form.ask-write')!, 'submit')
  await settle(60)
  assert.deepEqual(mac.posts(/\/answer$/).map((p) => [p.path, p.body.text]), [[`/api/asks/${id}/answer`, 'En el de la plaza, a las nueve']])
})

// ── Her message ─────────────────────────────────────────────────────────────────────────────────────────────

/** Her conversation on screen under the link's context. */
async function chat(t: TestContext, link: Link = 'live') {
  mac.calls.length = 0
  mac.messages = [said('msg_1', 1, 'user', 'Hola'), said('msg_2', 2, 'assistant', 'Hola, Lucía.')]
  view.setState({ messages: {}, running: {} })
  const header = dom.document.body.appendChild(dom.document.createElement('header'))
  t.after(() => header.parentNode?.removeChild(header))
  const c = await mount(t, createElement(view.TopSlotsContext.Provider, { value: { context: header as unknown as HTMLElement, tools: null } }, createElement(view.Faro as never, {})), link)
  const field = c.host.querySelector('textarea')
  assert.ok(field, 'the conversation opened, with its field')
  const write = async (words: string) => {
    typeInto(field, words)
    await settle()
    fire(c.host.querySelector('form.composer')!, 'submit')
    await settle(60)
  }
  const sent = () => mac.posts(/^\/api\/conversations\/[^/]+\/messages$/)
  t.after(async () => {
    socket('online')
    await pictureIn()
  })
  return { ...c, field, write, sent }
}

test('her message while the link comes back: «Enviando…» at once, its words kept, and it goes once, after the picture is in', async (t) => {
  const c = await chat(t)
  // The link goes (the iPhone back from the background): not confirmed for the store, not live on screen.
  socket('connecting')
  view.setState({ syncing: true })
  await c.link('settling')
  const send = () => c.host.querySelector('.composer-go button[type="submit"]')
  const order = 'Reserva mesa para cuatro a las nueve'
  typeInto(c.field, order)
  await settle()
  assert.ok(send() && !off(send()!), 'Send works while the link comes back')
  fire(c.host.querySelector('form.composer')!, 'submit')
  await settle(60)
  const bubble = c.host.querySelector('.row.hers.held')
  assert.ok(bubble, 'her bubble is there at once, waiting')
  assert.match(words(bubble), new RegExp(text('chat.enviando')))
  assert.match(words(bubble), new RegExp(order))
  assert.equal(c.sent().length, 0, 'nothing goes while the link is not confirmed')
  assert.equal(valueOf(c.field), '', 'the field is hers for what comes next')
  assert.equal(view.readDraft(SCOPE), order, 'its words wait in the draft, in case the app is closed meanwhile')
  // Slow, and then out of reach for a moment: still waiting.
  await c.link('slow')
  await c.link('away')
  assert.equal(c.sent().length, 0)
  assert.match(words(c.host.querySelector('.row.hers.held')!), new RegExp(text('chat.enviando')))
  // The socket is back, but the picture is not read yet: still waiting.
  socket('online')
  await settle(60)
  assert.equal(c.sent().length, 0, 'not before the return has read the picture again')
  // The picture and her questions are in, and nothing new came: it goes, once, under the key its bubble had, to the
  // conversation she wrote it in.
  await pictureIn()
  await settle(300)
  assert.equal(c.sent().length, 1)
  const body = c.sent()[0]!.body
  assert.equal(body.text, order)
  assert.equal(c.sent()[0]!.path, `/api/conversations/${CNV}/messages`)
  const mine = view.getState().messages[CNV]!.find((m) => m.content === order)
  assert.equal(body.requestId, mine?.requestId)
  await c.link('live')
  await settle(60)
  assert.equal(c.sent().length, 1, 'once')
  assert.equal(mac.messages.filter((m) => m.content === order).length, 1)
  assert.equal(view.readDraft(SCOPE), '', 'gone, its words leave the draft')
})

test('held, it meets something she had not seen: it does not go, and her words come back to the field with one line', async (t) => {
  const c = await chat(t)
  socket('connecting')
  view.setState({ syncing: true })
  await c.link('settling')
  const yes = 'Sí, la de las nueve'
  await c.write(yes)
  assert.ok(c.host.querySelector('.row.hers.held'))
  // While she was away, Faro asked something else on the Mac: her «sí» was not written under it. The page of her
  // conversation is slow to come back: the message waits for it too, and only then compares.
  mac.messages.push(said('msg_3', 3, 'assistant', '¿Pido la mesa de la terraza o la de dentro?'))
  mac.readDelay = 250
  t.after(() => void (mac.readDelay = 0))
  socket('online')
  await settle(60)
  await pictureIn()
  await settle(700)
  assert.equal(c.sent().length, 0, 'it never went')
  assert.equal(c.host.querySelector('.row.hers.held'), null, 'its bubble left')
  assert.equal(valueOf(c.field), yes, 'her words are back in the field')
  assert.match(words(c.host), new RegExp(text('chat.llegoAlgo')))
  assert.equal(view.readDraft(SCOPE), yes, 'and in the draft, should the app close now')
  // She reads it and sends again, with it before her.
  await c.link('live')
  fire(c.host.querySelector('form.composer')!, 'submit')
  await settle(80)
  assert.deepEqual(c.sent().map((x) => x.body.text), [yes])
})

test('held, her own words that reached the Mac meanwhile are no news: it goes', async (t) => {
  const c = await chat(t)
  socket('connecting')
  view.setState({ syncing: true })
  await c.link('settling')
  const more = 'Y que sea en la terraza'
  await c.write(more)
  assert.ok(c.host.querySelector('.row.hers.held'))
  // Meanwhile she wrote on the Mac too: hers, nothing for her to read first (api/held.ts newestStored).
  mac.messages.push(said('msg_3', 3, 'user', 'Pide también una botella de vino'))
  socket('online')
  await settle(60)
  await pictureIn()
  await settle(400)
  assert.equal(c.sent().length, 1, 'it went, once')
  assert.equal(c.sent()[0]!.body.text, more)
  assert.doesNotMatch(words(c.host), new RegExp(text('chat.llegoAlgo')))
})

/** While she is away, Faro asks something else on the Mac; she comes back. */
async function newsMeanwhile() {
  mac.messages.push(said('msg_3', 3, 'assistant', '¿Pido la mesa de la terraza o la de dentro?'))
  socket('online')
  await settle(60)
  await pictureIn()
  await settle(700)
}

test('held, it meets something new while she writes on: it stays «No se envió» with its words, and her new words stay hers', async (t) => {
  const c = await chat(t)
  socket('connecting')
  view.setState({ syncing: true })
  await c.link('settling')
  const yes = 'Sí, la de las nueve'
  await c.write(yes)
  // She goes on writing the next one while the first waits.
  const next = 'Y avisa a Marta'
  typeInto(c.field, next)
  await settle()
  await newsMeanwhile()
  assert.equal(c.sent().length, 0, 'it never went')
  assert.equal(valueOf(c.field), next, 'what she is writing stays as it is')
  const kept = c.host.querySelector('.row.hers.failed')
  assert.ok(kept, 'its bubble stays, with her words')
  assert.match(words(kept), new RegExp(`${yes}.*${text('chat.noSeEnvio')}`))
  assert.match(words(c.host), new RegExp(text('chat.llegoAlgo')))
  // Live, «Reintentar» sends it, once.
  await c.link('live')
  fire(button(kept, text('ui.reintentar'))!, 'click')
  await settle(80)
  assert.deepEqual(c.sent().map((s) => s.body.text), [yes])
  typeInto(c.field, '')
  await settle()
})

test('two held meet something new: the first comes back to the field, the second stays «No se envió»; nothing is lost', async (t) => {
  const c = await chat(t)
  socket('connecting')
  view.setState({ syncing: true })
  await c.link('settling')
  const first = 'Sí'
  const second = 'A las nueve, si puede ser'
  await c.write(first)
  await c.write(second)
  assert.equal(c.host.querySelectorAll('.row.hers.held').length, 2)
  await newsMeanwhile()
  assert.equal(c.sent().length, 0, 'neither went')
  assert.equal(valueOf(c.field), first, 'the first, in the order she sent them, is back in the field')
  const kept = c.host.querySelectorAll('.row.hers.failed')
  assert.equal(kept.length, 1)
  assert.match(words(kept[0]!), new RegExp(`${second}.*${text('chat.noSeEnvio')}`), 'the second stays on screen')
  typeInto(c.field, '')
  await settle()
})

test('a password or a code written while the link comes back does not go and is not held: Send waits, nothing is kept', async (t) => {
  const c = await chat(t)
  socket('connecting')
  view.setState({ syncing: true })
  await c.link('slow')
  const send = () => c.host.querySelector('.composer-go button[type="submit"]')
  for (const secret of ['mi contraseña de Cuadernia es Gato2024', 'el código de verificación es 482913']) {
    typeInto(c.field, secret)
    await settle()
    assert.ok(off(send() ?? undefined), `Send waits for the link: ${secret}`)
    fire(c.host.querySelector('form.composer')!, 'submit')
    await settle(60)
    assert.equal(valueOf(c.field), secret, 'it stays in the field')
    assert.equal(c.sent().length, 0)
    assert.equal(mac.calls.filter((x) => x.method === 'POST').length, 0, 'nothing went anywhere')
    assert.equal((view.getState().messages[CNV] ?? []).filter((m) => m.id.startsWith('local:')).length, 0, 'no bubble with it')
    view.flushDrafts()
    assert.doesNotMatch(kept(), /Gato2024|482913/, 'and nothing of it is kept in the page')
  }
  typeInto(c.field, '')
  await settle()
})

test('Stop waits for the link: it acts on the Mac', async (t) => {
  const c = await chat(t)
  view.setState({ running: { [CNV]: AGENT.id } })
  await settle(40)
  const stop = () => button(c.host, text('chat.detener'))
  assert.ok(stop() && !off(stop()), 'live: Stop is there')
  for (const link of NOT_LIVE) {
    await c.link(link)
    assert.ok(off(stop()), `Stop waits (${link})`)
  }
  await c.link('live')
  assert.ok(!off(stop()))
  view.setState({ running: {} })
})
