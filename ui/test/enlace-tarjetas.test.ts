import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createElement, type Context, type ReactElement, type ReactNode } from 'react'
import type { Link } from '../src/api/link.ts'
import { KEY_SENTENCE } from '../src/components/chat/proton-key.ts'
import { PROVIDER_KEY_SENTENCE, PROVIDER_OFFER_SENTENCE } from '../src/components/chat/provider-key.ts'
import { t as text } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { withFields } from './support/fields.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * Two kinds of card while the link to her base is not confirmed (api/link.ts), in a page, over the real store and a
 * Mac the test holds:
 *  - a permission whose card broke (ui/SafePermission.tsx) keeps its «Ahora no», greyed until the link is live, and
 *    nothing is decided meanwhile; live, it says no, once;
 *  - the private forms (chat/Private.tsx: an account, a provider's key, the card of a key Faro found, Proton's
 *    password) say «Sin conexión» in plain words where the link is `away` (there App.tsx says it to a screen reader,
 *    once), and as an alert where the link is always live and only the socket is down (the web, the Mac app: nothing
 *    else says it); what went wrong with what she sent is an alert, as before.
 * Invented people, keys and ids only.
 */

const NOT_LIVE: Link[] = ['settling', 'slow', 'away']
const AT = '2026-12-01T09:00:00.000Z'
const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e'
/** An hour from now: a request still open while the test runs. */
const later = () => new Date(Date.now() + 3_600_000).toISOString()

/** The Mac, as this page sees it: what it was asked, and how it answers. */
const mac = {
  calls: [] as { method: string; path: string; body: any }[],
  /** What her answer to a permission runs into, if a test says so. */
  refuses: undefined as Error | undefined,
  /** The open request for a provider's key, and for Proton's password (none, unless a test says so). */
  provider: undefined as unknown,
  proton: undefined as unknown,
  route(method: string, path: string, body: any) {
    mac.calls.push({ method, path, body })
    if (method === 'GET' && path === '/api/state') return { approvals: [], running: [] }
    if (method === 'GET' && path.startsWith('/api/provider-key')) return { request: mac.provider }
    if (method === 'GET' && path.startsWith('/api/connectors/proton/key-request')) return { request: mac.proton }
    if (method === 'POST' && /^\/api\/approvals\/[^/]+\/decide$/.test(path)) {
      if (mac.refuses) throw mac.refuses
      return { ok: true }
    }
    // The key Faro found does not work: the card says so.
    if (method === 'POST' && /^\/api\/provider-key\/[^/]+\/save$/.test(path)) return { saved: false, problem: 'rejected' }
    return method === 'GET' ? null : {}
  },
  posts: (re: RegExp) => mac.calls.filter((c) => c.method === 'POST' && re.test(c.path)),
}

/** The page's own storage. */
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
  LinkContext: Context<{ link: Link }>
  SafePermission: (p: { approvals: readonly unknown[]; keyed?: string }) => ReactElement
  ChatLogin: (p: object) => ReactElement
  ProviderKey: (p: { conversationId: string }) => ReactElement
  ProtonKey: (p: { conversationId: string }) => ReactElement
  attachClient: (c: unknown) => void
  setState: (p: unknown) => void
}

/** The cards as the app runs them, bundled whole with the link's context and the store: one copy of each. */
async function bundle(): Promise<View> {
  const out = await build({
    stdin: {
      contents:
        "export { LinkContext } from '../src/api/link.ts'; export { SafePermission } from '../src/ui/SafePermission.tsx'; export { ChatLogin, ProviderKey, ProtonKey } from '../src/chat/Private.tsx'; export { attachClient, setState } from '../src/api/store.ts'",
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

// The cards first, while node has no page (their language stays Spanish), then the page, then react-dom.
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} }, location: { search: '', hash: '', href: 'http://127.0.0.1/' } })
const view = await bundle()
const dom = installDom()
withFields(dom)
withWindowAsks(dom)
Object.assign(dom.window, { location: (globalThis as { location: unknown }).location, localStorage: storage })
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

/** The socket is up unless a test brings it down (`socket`): mostly, only the link changes. */
const hears: ((s: string) => void)[] = []
const socket = async (status: 'online' | 'offline') => {
  for (const hear of hears) hear(status)
  await settle(40)
}
const client = {
  onUnauthorized: undefined as unknown,
  get: async (path: string) => mac.route('GET', path, undefined),
  post: async (path: string, body: unknown = {}) => mac.route('POST', path, body),
  put: async (path: string, body: unknown) => mac.route('PUT', path, body),
  patch: async (path: string, body: unknown) => mac.route('PATCH', path, body),
  del: async (path: string) => mac.route('DELETE', path, undefined),
  signed: async (method: string, path: string, body: unknown) => mac.route(method, path, body),
  waitForReady: async () => true,
  on: () => () => {},
  onStatus: (listener: (s: string) => void) => {
    hears.push(listener)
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
view.attachClient(client)

const fire = (el: FakeElement, type: string) => el.dispatchEvent(new FakeEvent(type, { bubbles: true, cancelable: true }))
const words = (el: FakeElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()
const button = (where: FakeElement, label: string) => where.querySelectorAll('button').find((b) => words(b) === label)
const off = (b: FakeElement | undefined) => !!b && b.hasAttribute('disabled')

type Said = [string, string | null, string | null]
/** What a card says under its buttons, each line with what makes a screen reader say it (its role, its aria-live). */
const said = (where: FakeElement): Said[] => where.querySelectorAll('.ask-error').map((p) => [words(p), p.getAttribute('role'), p.getAttribute('aria-live')])
const OUT: Said = [text('chat.vivoSinConexion'), null, null]
const alert = (words: string): Said => [words, 'alert', null]

/** Something on screen under the link's context; `link()` changes it as App.tsx would. */
async function mount(t: TestContext, element: ReactNode, link: Link) {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  const draw = (l: Link) => flushSync(() => root.render(createElement(view.LinkContext.Provider, { value: { link: l } }, element)))
  draw(link)
  await settle(60)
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

// ── A permission whose card broke ─────────────────────────────────────────────────────────────────────────────────────

test('a permission whose card broke keeps its «Ahora no», greyed until the link is confirmed; live, it says no once', async (t) => {
  // React reports what an error boundary catches; here that is the point, not news.
  const report = console.error
  console.error = () => {}
  t.after(() => {
    console.error = report
  })
  mac.calls.length = 0
  const id = 'apr_tarjeta_1'
  // Details that are no object: the card cannot be drawn, and only its title and «Ahora no» are left (ui/Safe.tsx).
  const approval = { id, agentId: 'agt_faro', conversationId: null, tool: 'mail_send', category: 'messages', tier: 2, title: 'Enviar correo a Inés', details: null, action: {}, actionHash: 'a'.repeat(64), tainted: false, status: 'pending', expiresAt: later(), createdAt: AT }
  const c = await mount(t, createElement(view.SafePermission as never, { approvals: [approval], keyed: id }), 'settling')
  assert.equal(c.host.querySelector('article.ask.permit')?.getAttribute('aria-label'), 'Enviar correo a Inés', 'what is left of the card')
  const no = () => button(c.host, text('approvalCard.ahoraNo'))
  for (const link of NOT_LIVE) {
    await c.link(link)
    assert.ok(off(no()), `«Ahora no» waits (${link})`)
    fire(no()!, 'click')
    await settle()
    assert.equal(mac.posts(/\/decide$/).length, 0, `nothing decided while ${link}`)
  }
  await c.link('live')
  assert.ok(no() && !off(no()), 'live: it answers')
  mac.refuses = new TypeError('Load failed')
  fire(no()!, 'click')
  await settle()
  assert.deepEqual(said(c.host), [alert(text('chat.noPudeResponder'))], 'her no did not get there, and it says so')
  mac.refuses = undefined
  mac.calls.length = 0
  fire(no()!, 'click')
  await settle()
  assert.deepEqual(said(c.host), [])
  assert.deepEqual(mac.posts(/\/decide$/).map((p) => [p.path, p.body.decision]), [[`/api/approvals/${id}/decide`, 'deny']])
})

// ── The private forms ─────────────────────────────────────────────────────────────────────────────────────────────────

test('out of reach, the account form says so in plain words; what is missing from it is still an alert', async (t) => {
  const c = await mount(t, createElement(view.ChatLogin as never, { conversationId: 'cnv_tarjeta_cuenta', prefill: {}, onClose: () => {} }), 'away')
  assert.deepEqual(said(c.host), [OUT], 'away: the words, and nothing that interrupts')
  await c.link('live')
  assert.deepEqual(said(c.host), [], 'live: nothing to say')
  fire(c.host.querySelector('form.private')!, 'submit')
  await settle()
  const missing = alert(text('chat.cuentaFaltanDatos'))
  assert.deepEqual(said(c.host), [missing], 'what is missing is an alert, as before')
  await c.link('away')
  assert.deepEqual(said(c.host), [missing], 'and it stays the one thing said')
})

test('where the link is always live (the web, the Mac app) a socket that is down is still an alert: nothing else says it', async (t) => {
  t.after(() => socket('online'))
  const c = await mount(t, createElement(view.ChatLogin as never, { conversationId: 'cnv_tarjeta_web', prefill: {}, onClose: () => {} }), 'live')
  assert.deepEqual(said(c.host), [], 'online: nothing to say')
  await socket('offline')
  assert.deepEqual(said(c.host), [alert(text('chat.vivoSinConexion'))], 'the socket is down and the link stays live: said, and heard')
  await socket('online')
  assert.deepEqual(said(c.host), [], 'back: nothing to say')
  // The phone, out of reach with its socket down too: App.tsx has said it, the card only shows it.
  await socket('offline')
  await c.link('away')
  assert.deepEqual(said(c.host), [OUT], 'away: the words, and nothing that interrupts')
})

test('the same in the forms for a provider\'s key and for Proton\'s password, and on the card of a key Faro found', async (t) => {
  const open = { status: 'pending', token: TOKEN, createdAt: AT, updatedAt: AT, expiresAt: later() }

  // A provider's key, pasted in its field.
  mac.provider = { ...open, id: 'kyr_tarjeta_1', conversationId: 'cnv_tarjeta_llave', provider: 'groq', label: 'Groq' }
  const key = await mount(t, createElement(view.ProviderKey, { conversationId: 'cnv_tarjeta_llave' }), 'away')
  assert.deepEqual(said(key.host), [OUT], 'away: the words, and nothing that interrupts')
  await key.link('live')
  assert.deepEqual(said(key.host), [])
  fire(key.host.querySelector('form.private')!, 'submit')
  await settle()
  const empty = alert(text(PROVIDER_KEY_SENTENCE.missing, { name: 'Groq' }))
  assert.deepEqual(said(key.host), [empty], 'an empty field is an alert, as before')
  await key.link('away')
  assert.deepEqual(said(key.host), [empty])

  // A key Faro found: her yes, and the Mac says it does not work.
  mac.provider = { ...open, id: 'kyr_tarjeta_2', conversationId: 'cnv_tarjeta_oferta', provider: 'groq', label: 'Groq', offer: { fin: 'Q7w2', replaces: false } }
  const offer = await mount(t, createElement(view.ProviderKey, { conversationId: 'cnv_tarjeta_oferta' }), 'away')
  assert.deepEqual(said(offer.host), [OUT])
  await offer.link('live')
  assert.deepEqual(said(offer.host), [])
  fire(button(offer.host, text('chat.llaveOfertaConectar', { name: 'Groq' }))!, 'click')
  await settle()
  const refused = alert(text(PROVIDER_OFFER_SENTENCE.rejected, { name: 'Groq' }))
  assert.deepEqual(said(offer.host), [refused], 'what the Mac said of it is an alert, as before')
  await offer.link('away')
  assert.deepEqual(said(offer.host), [refused])

  // Proton's password.
  mac.proton = { ...open, id: 'pkr_tarjeta_1', conversationId: 'cnv_tarjeta_proton', email: 'lucia@correo.example' }
  const proton = await mount(t, createElement(view.ProtonKey, { conversationId: 'cnv_tarjeta_proton' }), 'away')
  assert.deepEqual(said(proton.host), [OUT])
  await proton.link('live')
  assert.deepEqual(said(proton.host), [])
  fire(proton.host.querySelector('form.private')!, 'submit')
  await settle()
  const none = alert(text(KEY_SENTENCE.missing))
  assert.deepEqual(said(proton.host), [none])
  await proton.link('away')
  assert.deepEqual(said(proton.host), [none])
})

test('on a Faro Server base the private forms name the base: out of reach, and where a provider\'s key goes; the Mac app keeps its words', async (t) => {
  const open = { status: 'pending', token: TOKEN, createdAt: AT, updatedAt: AT, expiresAt: later() }
  try {
    for (const host of ['app', 'server'] as const) {
      // Who runs the base, as /api/state says it (the store's host).
      view.setState({ host })
      const out: Said = [text(host === 'server' ? 'chat.sinConexionConTuBase' : 'chat.vivoSinConexion'), null, null]
      mac.provider = { ...open, id: `kyr_tarjeta_${host}`, conversationId: `cnv_tarjeta_${host}`, provider: 'groq', label: 'Groq' }
      const key = await mount(t, createElement(view.ProviderKey, { conversationId: `cnv_tarjeta_${host}` }), 'away')
      assert.deepEqual(said(key.host), [out], `${host}: out of reach`)
      const [note, not] = host === 'server' ? ['chat.vaDirectaATuBase', 'chat.llavePorque'] as const : ['chat.llavePorque', 'chat.vaDirectaATuBase'] as const
      assert.ok(words(key.host).includes(text(note, { name: 'Groq' })), `${host}: where the key goes`)
      assert.ok(!words(key.host).includes(text(not, { name: 'Groq' })), host)
      const login = await mount(t, createElement(view.ChatLogin as never, { conversationId: `cnv_tarjeta_cuenta_${host}`, prefill: {}, onClose: () => {} }), 'away')
      assert.deepEqual(said(login.host), [out], `${host}: the account form out of reach`)
    }
  } finally {
    view.setState({ host: 'app' })
    mac.provider = undefined
  }
})
