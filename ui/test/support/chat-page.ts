import type { TestContext } from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createElement } from 'react'
import type { Link } from '../../src/api/link.ts'
import { FakeElement, FakeEvent, FakeNode, FakeText, installDom, settle } from './dom.ts'
import { typeInto, valueOf, withFields } from './fields.ts'
import { withWindowAsks } from './window.ts'

/*
 * The chat as the app runs it (support/chat-view.ts: the real view over the real store), in a page, over a base the
 * test holds: conversations with what was said in them, given a page at a time as the server gives them
 * (server/src/api/http.ts). The thread has heights here (support/dom.ts lays nothing out), so where she is in it can be
 * measured: a row is as tall as its words are long, one under another, seen through a window VIEW pixels high, less what
 * stands over it (the way back, another conversation at work), LINE pixels each.
 */

export const AGENT = { id: 'agt_faro', name: 'Faro', role: 'main', glyph: 'lighthouse', color: '', tagline: '', persona: '', provider: 'local', model: 'synthetic', reasoning: 'auto', tools: [], notes: '' }
/** How much of the thread is seen at once. */
export const VIEW = 700
export const LINE = 44

export interface Said {
  id: string; seq: number; role: 'user' | 'assistant' | 'tool'; content: string; createdAt: string
  /** What Faro did: its call of a tool, and the row with what came of it; and something it showed her (a deck, a board). */
  toolCalls?: { id: string; name: string; arguments: string }[]
  toolCallId?: string; toolName?: string; visual?: unknown
  /** Hers, waiting for Faro to finish what it is doing. */
  queued?: boolean
  /** Where it came from, if not her Mac or Faro; and what the mark of a question carries: the question, and her answer. */
  source?: string; hidden?: boolean; askId?: string; asked?: string; answered?: string
}
export interface Talk { id: string; title: string; main?: boolean; incognito?: boolean; kind?: 'chat' | 'task'; updatedAt?: string; said: Said[] }

/** A long exchange, one of hers and one of Faro's by turns, `hours` apart, in the base's own numbers: up to now, or from `from` on. */
export function exchange(id: string, count: number, o: { seq?: number; hours?: number; from?: number; says?: Record<number, string> } = {}): Said[] {
  const { seq = 1, hours = 1, says = {} } = o
  const from = o.from ?? Date.now() - count * hours * 3_600_000
  return Array.from({ length: count }, (_, i) => ({
    id: `${id}_${i}`, seq: seq + i, role: i % 2 ? 'assistant' as const : 'user' as const,
    // Rows of many heights: what is measured does not depend on them being alike.
    content: says[i] ?? `${i % 2 ? 'Respuesta' : 'Pregunta'} ${i} ${'y algo más que contar '.repeat((i * 7) % 11)}`.trim(),
    createdAt: new Date(from + i * hours * 3_600_000).toISOString(),
  }))
}

const soon = () => ({ createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() })
/** A question of Faro's in one of them, open: of its `options` it would choose the first. */
export const question = (id: string, conversationId: string, asked: string, options: string[], more: object = {}) => ({
  id, agentId: AGENT.id, conversationId, question: asked, options: options.map((label, i) => ({ id: `o${i + 1}`, label, recommended: !i })),
  status: 'open', nivel: 'ahora', ...soon(), ...more,
})
/** Something it asks her permission for in one of them. */
export const permission = (id: string, conversationId: string, more: object = {}) => ({
  id, agentId: AGENT.id, conversationId, tool: 'mail_send', category: 'messages', tier: 2, title: 'Enviar correo a Inés',
  details: { Para: 'ines@correo.example', Asunto: 'Cena del viernes' }, action: {}, actionHash: 'a'.repeat(64), tainted: false, status: 'pending', ...soon(), ...more,
})

interface Moment { n: number; conversationId: string; messageId: string; stretch?: unknown }
interface ChatView {
  Faro: any
  AskCard: any
  LinkContext: any
  Notices: any
  TopSlotsContext: any
  WorkLine: any
  ApiError: new (message: string, status: number) => Error
  RELOAD_WAITS: number[]
  attachClient(c: unknown): void
  detachClient(): void
  flushDrafts(): void
  getState(): {
    messages: Record<string, { id: string; seq: number; content: string; createdAt: string; requestId?: string; pending?: boolean; failed?: boolean; plain?: boolean }[]>
    asks: { id: string; midTurn?: boolean }[]; moment: Moment | null; notes: unknown[]; versions: Record<string, number>
  }
  readDraft(conversationId: string): string
  requestConversation(agentId: string, conversationId: string, card?: string, moment?: string): void
}

// ── The page: a browser's, as far as the chat asks ──

/** It changes with what is in the page: the heights are worked out again then, and who watches them is told. */
let drawn = 0
const sizes = new Set<() => void>()
let telling: ReturnType<typeof setTimeout> | undefined
for (const change of ['insertBefore', 'removeChild'] as const) {
  const was = FakeNode.prototype[change] as (...a: any[]) => any
  ;(FakeNode.prototype as any)[change] = function (this: FakeNode, ...a: unknown[]) {
    drawn++
    telling ??= setTimeout(() => {
      telling = undefined
      for (const tell of [...sizes]) tell()
    }, 0)
    return was.apply(this, a)
  }
}
Object.assign(FakeNode, { DOCUMENT_POSITION_FOLLOWING: 4 })
;(FakeNode.prototype as any).compareDocumentPosition = function (this: FakeNode, other: FakeNode) {
  const all: FakeNode[] = []
  const walk = (n: FakeNode) => { all.push(n); n.childNodes.forEach(walk) }
  walk(this.ownerDocument)
  return all.indexOf(other) > all.indexOf(this) ? 4 : 2
}

const heightOf = (row: FakeElement) => (row.matches('.thread-day') ? 40 : 40 + 20 * Math.ceil(row.textContent.length / 50))
const tops = new WeakMap<FakeElement, { drawn: number; at: Map<FakeElement, number>; all: number }>()
/** Where each row of a thread is, from its first. */
function laid(thread: FakeElement) {
  const known = tops.get(thread)
  if (known?.drawn === drawn) return known
  const at = new Map<FakeElement, number>()
  let all = 0
  for (const row of thread.querySelectorAll('.row')) {
    at.set(row, all)
    all += heightOf(row)
  }
  const now = { drawn, at, all }
  tops.set(thread, now)
  return now
}
/** Where the thread begins, under what stands over it. */
const begins = (thread: FakeElement) => {
  const over = thread.parentElement?.previousSibling
  return over instanceof FakeElement && over.matches('.chat-top') ? LINE * over.children.length : 0
}
const own = new WeakMap<FakeElement, number>()
function asInABrowser(el: FakeElement) {
  /** Never past its end, also when what is in it gets shorter. */
  const most = () => Math.max(0, ((el as any).scrollHeight ?? 0) - ((el as any).clientHeight ?? 0))
  Object.defineProperties(el, {
    scrollTop: {
      configurable: true,
      get: () => Math.min(own.get(el) ?? 0, most()),
      set: (to: number) => {
        const next = Math.min(Math.max(0, to), most())
        if (next === (own.get(el) ?? 0)) return
        own.set(el, next)
        setTimeout(() => el.dispatchEvent(new FakeEvent('scroll', { bubbles: false, cancelable: false })), 0)
      },
    },
    offsetHeight: { configurable: true, get: () => (el.matches('.thread-in') ? laid(el.closest('.thread')!).all : 0) },
    offsetTop: { configurable: true, get: () => (el.matches('.thread .row') ? (laid(el.closest('.thread')!).at.get(el) ?? 0) : 0) },
    clientHeight: { configurable: true, get: () => (el.matches('.thread') ? VIEW - begins(el) : 0) },
    scrollHeight: { configurable: true, get: () => (el.matches('.thread') ? Math.max(VIEW - begins(el), laid(el).all + (parseFloat(el.querySelector('.thread-tail')?.style.height ?? '0') || 0)) : 0) },
  })
  return el
}
;(FakeElement.prototype as any).scrollTo = function (this: FakeElement, o: { top: number }) { this.scrollTop = o.top }
;(FakeElement.prototype as any).scrollIntoView = () => {}
/** What moved by itself, and from where. */
const glides: string[] = []
;(FakeElement.prototype as any).animate = (frames: { translate?: string[] }) => void (frames.translate && glides.push(frames.translate[0]!))
// The birds over the chat are not drawn: nothing here has a sky.
;(FakeElement.prototype as any).getClientRects = () => []
FakeElement.prototype.getBoundingClientRect = function (this: FakeElement) {
  const box = (top: number, height: number) => ({ left: 0, top, width: 600, height, x: 0, y: top, right: 600, bottom: top + height })
  const thread = this.closest('.thread')
  if (!thread) return box(this.box.top, this.box.height)
  const top = begins(thread)
  if (thread === this) return box(top, VIEW - top)
  if (this.matches('.thread-in')) return box(top - thread.scrollTop, laid(thread).all)
  const row = this.closest('.row')
  return row ? box(top + laid(thread).at.get(row)! - thread.scrollTop, heightOf(row)) : box(top - thread.scrollTop, 0)
}

/** What is watched for coming near (chat/Edge.tsx) or into view (chat/Live.tsx): the test says when it does. */
const watched = new Map<FakeElement, () => void>()
Object.assign(globalThis, {
  IntersectionObserver: class {
    private readonly mine: FakeElement[] = []
    private readonly seen: (entries: { isIntersecting: boolean; target: FakeElement }[]) => void
    constructor(seen: (entries: { isIntersecting: boolean; target: FakeElement }[]) => void) { this.seen = seen }
    observe(el: FakeElement) { this.mine.push(el); watched.set(el, () => this.seen([{ isIntersecting: true, target: el }])) }
    disconnect() { for (const el of this.mine) watched.delete(el) }
  },
  ResizeObserver: class {
    private readonly tell: () => void
    constructor(tell: () => void) { this.tell = tell }
    observe() { sizes.add(this.tell) }
    disconnect() { sizes.delete(this.tell) }
  },
  CSS: { highlights: new Map<string, { ranges: { text: string }[] }>() },
  Highlight: class { readonly ranges: unknown[]; constructor(...ranges: unknown[]) { this.ranges = ranges } },
  NodeFilter: { SHOW_TEXT: 4 },
  CustomEvent: FakeEvent,
})

const stored = new Map<string, string>()
const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, String(v)), removeItem: (k: string) => void stored.delete(k), clear: () => stored.clear(), key: (i: number) => [...stored.keys()][i] ?? null, get length() { return stored.size } }
for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, name, { value: storage, configurable: true, writable: true })

// The view first, while node has no page (its language stays Spanish), then the page, then react-dom.
const location = { search: '', hash: '', href: 'http://127.0.0.1/' }
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} }, location })
export const view = await (async (): Promise<ChatView> => {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('./chat-view.ts', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', logLevel: 'silent',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/server'],
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env': '{"DEV":false,"PROD":true}' },
    plugins: [{ name: 'no-css', setup: (b) => void b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' })) }],
  })
  const module = { exports: {} as ChatView }
  new Function('require', 'module', 'exports', out.outputFiles[0]!.text)(createRequire(new URL('../../package.json', import.meta.url)), module, module.exports)
  return module.exports
})()
/** How long until what could not be read is tried again (api/store.ts): a test makes it sooner. */
export const { RELOAD_WAITS } = view
export const dom = installDom()
withFields(dom)
withWindowAsks(dom)
const make = dom.document.createElement.bind(dom.document)
Object.assign(dom.document, {
  createElement: (name: string) => asInABrowser(make(name)),
  createTreeWalker: (root: FakeNode) => {
    const texts: FakeText[] = []
    const walk = (n: FakeNode) => { if (n instanceof FakeText) texts.push(n); else n.childNodes.forEach(walk) }
    walk(root)
    return { nextNode: () => texts.shift() ?? null }
  },
  createRange: () => {
    let at: { node: FakeText; from: number; to: number } = undefined!
    return {
      setStart(node: FakeText, from: number) { at = { node, from, to: from } },
      setEnd(_node: FakeText, to: number) { at.to = to },
      get text() { return at.node.data.slice(at.from, at.to) },
      getBoundingClientRect: () => ({ top: at.node.parentElement!.getBoundingClientRect().top + 20 * Math.floor(at.from / 50) }),
    }
  },
})
Object.assign(globalThis, { HTMLTextAreaElement: FakeElement, location })
Object.assign(dom.window, { location, innerWidth: 1280, innerHeight: 800, localStorage: storage, open() {}, CustomEvent: FakeEvent })

export const { createRoot } = await import('react-dom/client')
export const { flushSync } = await import('react-dom')

const words = (el: FakeElement | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()

/**
 * The chat open over a base that has these conversations, and these questions of Faro's in them. `answer`: what the
 * base says instead, when it is not what a working one would (a request that fails, one that waits).
 */
export async function openChat(t: TestContext, talks: Talk[], { answer, matters = [], asks = [] }: { answer?: (method: string, path: string, body: any) => unknown; matters?: unknown[]; asks?: ReturnType<typeof question>[] } = {}) {
  /** What it was asked for, and whether with her proof (Face ID, Touch ID). */
  const calls: { method: string; path: string; body: any; signed?: true }[] = []
  const notes: any[] = []
  const hears = new Set<(e: unknown) => void>()
  const links = new Set<(s: string) => void>()
  const hear = (e: unknown) => { for (const f of [...hears]) f(e) }
  /** The base can be reached. */
  let up = true
  /** Who works there, and what waits for her. */
  const running = new Set<string>()
  const permissions = new Map<string, unknown>()
  const questions = new Map<string, any>(asks.map((a) => [a.id, a]))
  const ready = () => ({ type: 'ready', running: [...running], drafts: {}, browser: false })
  /** How far she has seen each one, on whichever device: to begin with, all of it. */
  const seen = new Map(talks.map((c) => [c.id, c.said.at(-1)?.seq ?? 0]))
  const find = (id: string) => talks.find((c) => c.id === id)
  const gone = () => { throw new view.ApiError('Ya no está', 404) }
  const conversation = ({ said, ...c }: Talk) => ({ agentId: AGENT.id, kind: 'chat', incognito: false, createdAt: said[0]?.createdAt ?? new Date().toISOString(), updatedAt: said.at(-1)?.createdAt ?? new Date().toISOString(), ...(said.some((m) => m.role === 'assistant' && m.seq > (seen.get(c.id) ?? 0)) ? { news: true } : {}), ...c })
  const message = (c: Talk) => (m: Said) => ({ conversationId: c.id, reasoning: '', source: m.role === 'user' ? 'mac' : 'agent', hidden: false, ...m })
  /** Her words are kept, after everything said there. */
  const keeps = (c: Talk, content: string) => {
    const seq = 1 + Math.max(0, ...talks.flatMap((x) => x.said.map((m) => m.seq)))
    c.said.push({ id: `kept_${seq}`, seq, role: 'user', content, createdAt: new Date().toISOString() })
    return { runId: 'run_1', messageId: `kept_${seq}`, queued: false }
  }
  /** Her answer to a question: one of its options, or her own words. */
  const answered = (ask: any, { option, text }: { option?: string; text?: string }) => {
    const at = new Date().toISOString()
    const label = ask.options.find((o: { id: string }) => o.id === option)?.label ?? String(text).slice(0, 80)
    return Object.assign(ask, { status: 'answered', updatedAt: at, answer: { option: option ?? null, label, text: text ?? null, at } })
  }
  const page = (c: Talk, q: URLSearchParams) => {
    const n = (name: string) => Number(q.get(name) ?? 0)
    const limit = n('limit') || 200
    const around = q.get('around')
    if (around) {
      const i = c.said.findIndex((m) => m.id === around || `r${m.seq}` === around)
      return i < 0 ? gone() : c.said.slice(Math.max(0, i - limit + 1), i + limit + 1)
    }
    const rows = c.said.filter((m) => m.seq > n('after') && (!n('before') || m.seq < n('before')))
    return q.get('first') ? rows.slice(0, limit) : rows.slice(-limit)
  }
  const says = (method: string, path: string, body: any, signed?: true) => {
    const url = new URL(path, 'http://faro.invalid')
    const [, , kind, id, what] = url.pathname.split('/')
    // What comes signed is a login for the Cofre: nothing of it stays in the conversation.
    if (method === 'POST' && what === 'messages') return signed ? { vaultSaved: true, itemId: 'vlt_1' } : keeps(find(id!)!, body.text)
    if (method === 'POST' && what === 'answer') return answered(questions.get(id!), body)
    if (method === 'POST' && what === 'decide') permissions.delete(id!)
    if (method === 'POST' && what === 'seen') seen.set(id!, find(id!)?.said.at(-1)?.seq ?? 0)
    if (method !== 'GET') return {}
    if (kind === 'state') return { agents: [AGENT], providers: [], approvals: [...permissions.values()], running: [...running], toolGroups: [], categories: [] }
    if (kind === 'agents' && what === 'current') return conversation(find('cnv_faro') ?? talks[0]!)
    if (kind === 'agents' && what === 'conversations') {
      const q = url.searchParams.get('q')
      if (url.searchParams.get('like')) return []
      if (!q) return talks.map(conversation)
      return talks.flatMap((c) => {
        const hit = c.said.findLast((m) => m.content.toLowerCase().includes(q.toLowerCase()))
        return hit ? [{ ...conversation(c), match: hit.content, matchId: hit.id, matchAt: hit.createdAt }] : []
      })
    }
    if (kind === 'conversations' && !what) return find(id!) ? conversation(find(id!)!) : gone()
    if (kind === 'conversations' && what === 'messages') return find(id!) ? (page(find(id!)!, url.searchParams) as Said[]).map(message(find(id!)!)) : gone()
    if (kind === 'moments') {
      const at = talks.find((c) => c.said.some((m) => `r${m.seq}` === id))
      return at ? { agentId: AGENT.id, conversationId: at.id, messageId: at.said.find((m) => `r${m.seq}` === id)!.id } : gone()
    }
    if (kind === 'matters') return matters
    if (kind === 'computer') return { available: true, holder: 'agent' }
    if (kind === 'notifications') return { unseen: [], approvals: [], badge: 0 }
    if (kind === 'asks') return id ? questions.get(id) ?? gone() : [...questions.values()].filter((a) => a.status === 'open')
    return id === 'create-requests' ? [] : null
  }
  const ask = (method: string, signed?: true) => async (path: string, body?: unknown) => {
    if (!up) throw new TypeError('Load failed')
    calls.push({ method, path, body, ...(signed && { signed }) })
    const other = await answer?.(method, path, body)
    return other === undefined ? says(method, path, body, signed) : other
  }
  const get = ask('GET')
  const client = {
    get status() { return up ? 'online' : 'connecting' },
    get: (path: string) => get(path), post: ask('POST'), put: ask('PUT'), patch: ask('PATCH'), del: ask('DELETE'), signed: (method: string, path: string, body: unknown) => ask(method, true)(path, body),
    on: (f: (e: unknown) => void) => (hears.add(f), () => hears.delete(f)),
    onStatus: (f: (s: string) => void) => (links.add(f), f('online'), () => links.delete(f)),
    connect() {}, close() {}, send: (note: unknown) => up && !!notes.push(note), watch() {}, watchComputer() {}, wake() {}, holdMedia: async () => '', releaseMedia() {}, mediaBlob: () => undefined,
  }
  stored.clear()
  glides.length = 0
  view.detachClient()
  view.attachClient(client)
  hear(ready())
  await settle()

  const { document, window } = dom
  const header = document.body.appendChild(document.createElement('header'))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  /** The chat as App.tsx draws it, with the notes at the top, told how the link is (api/link.ts). */
  const draw = (link: Link) => flushSync(() => root.render(createElement(view.LinkContext.Provider, { value: { link } },
    createElement(view.TopSlotsContext.Provider, { value: { context: header, tools: null } }, createElement(view.Faro, { selected: true })),
    createElement(view.Notices))))
  draw('live')
  t.after(async () => {
    root.unmount()
    for (const el of [header, host]) el.parentNode?.removeChild(el)
    await settle(5)
  })
  await settle(40)

  const $$ = (selector: string) => document.querySelectorAll(selector)
  const $ = (selector: string) => {
    const el = $$(selector)[0]
    if (!el) throw new Error(`nothing on the page is ${selector}`)
    return el
  }
  const thread = () => $('.thread')
  const row = (id: string) => $$('[data-row]').find((r) => r.getAttribute('data-row') === id)
  const press = async (el: FakeElement) => {
    el.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
    await settle(40)
  }
  /** The base is out of reach. */
  const loses = async () => {
    up = false
    for (const f of [...links]) f('connecting')
    await settle(20)
  }
  /** It is there again: this screen hears that it is, and nothing of what it missed. */
  const returns = async () => {
    up = true
    for (const f of [...links]) f('online')
    hear(ready())
    await settle(60)
  }
  /** The app says how the link is (api/link.ts). */
  const link = async (now: Link) => {
    draw(now)
    await settle(20)
  }
  /** She writes in the field below, or in one of a card, and does not send it. */
  const draft = async (text: string, field = $('textarea')) => {
    typeInto(field, text)
    await settle()
  }
  return {
    $, $$, press, calls, words,
    /** What this screen told the base over its socket. */
    notes,
    state: view.getState,
    /** The name at the top, the way back beside it (none: ''), and what the thread says. */
    title: () => words(header.querySelector('b')),
    way: () => words($$('.way')[0]?.querySelector('button')),
    rows: () => $$('[data-row]').map((r) => r.getAttribute('data-row')!),
    /** The last thing in it. */
    last: () => words($$('.thread .row').at(-1)),
    says: (what: string) => words(thread()).includes(what),
    /** Where a message is: how far under the top of the thread, none when it is not drawn. And how high on the screen. */
    at: (id: string) => { const top = row(id)?.getBoundingClientRect().top; return top === undefined ? undefined : top - thread().getBoundingClientRect().top },
    high: (id: string) => row(id)!.getBoundingClientRect().top,
    glides,
    lit: () => $$('[data-moment]').map((r) => `${r.getAttribute('data-moment')} ${r.getAttribute('data-row')}`),
    marked: () => ((globalThis as any).CSS.highlights.get('faro-found')?.ranges ?? []).map((r: { text: string }) => r.text),
    atEnd: () => { const el = thread() as any; return el.scrollHeight - el.scrollTop - el.clientHeight },
    /** She moves the page herself. */
    scroll: async (by: number) => {
      thread().dispatchEvent(new FakeEvent('wheel', { bubbles: true, cancelable: true, deltaY: by }))
      thread().scrollTop += by
      await settle(20)
    },
    /** She comes near the first of what is read of the conversation, or the last. */
    near: async (edge: 'first' | 'last') => {
      const edges = $$('.thread-edge')
      const el = edge === 'first' ? edges.find((e) => !e.previousSibling) : edges.find((e) => !!e.previousSibling)
      if (!el) return false
      watched.get(el)?.()
      await settle(40)
      return true
    },
    /** Something of the thread is in view. */
    sees: async (el: FakeElement) => {
      watched.get(el)?.()
      await settle(20)
    },
    /** From her list: by its name, or found by what was said in it. */
    choose: async (name: string) => {
      await press(header.querySelector('.who')!)
      await press($$('.sheet-item').find((i) => words(i.querySelector('.sheet-name')) === name)!)
    },
    find: async (q: string, name: string) => {
      await press(header.querySelector('.who')!)
      typeInto($('.sheet-search'), q)
      await settle(160)
      await press($$('.sheet-item').find((i) => words(i.querySelector('.sheet-name')) === name)!)
    },
    /** A link of Faro's to something that was said, in the answer she has in front (the sanitizer needs a real page). */
    follow: async (id: string, ref: string) => {
      const link = document.createElement('a')
      link.setAttribute('href', `faro:${ref}`)
      row(id)!.querySelector('.prose')!.appendChild(link)
      await press(link)
      link.parentNode?.removeChild(link)
    },
    go: async (conversationId: string, moment?: string) => {
      view.requestConversation(AGENT.id, conversationId, undefined, moment)
      await settle(40)
    },
    draft,
    write: async (text: string) => {
      await draft(text)
      $('form.composer').dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
      await settle(40)
    },
    field: () => valueOf($('textarea')),
    /** She writes in a field of a card of the thread and sends it. */
    tell: async (field: FakeElement, text: string) => {
      typeInto(field, text)
      await settle()
      field.closest('form')!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
      await settle(40)
    },
    /** Something happens there, and this screen hears it. */
    hears: async (event: any) => {
      if (event.type === 'run.started') running.add(event.conversationId)
      if (event.type === 'run.finished') running.delete(event.conversationId)
      if (event.type === 'approval.created') permissions.set(event.approval.id, event.approval)
      if (event.type === 'approval.decided') permissions.delete(event.approval.id)
      if (event.type === 'ask.created') questions.set(event.ask.id, event.ask)
      hear(event)
      await settle(20)
    },
    /** Android's back button (mobile/): whether the chat had somewhere to go back to. */
    back: async () => {
      const e = new FakeEvent('faro:back', { cancelable: true })
      window.dispatchEvent(e)
      await settle(40)
      return e.defaultPrevented
    },
    /** Faro goes on writing in one of them. */
    writes: async (id: string, more: string) => {
      hear({ type: 'message.delta', conversationId: id, messageId: 'reply', agentId: AGENT.id, kind: 'text', delta: more })
      await settle(40)
    },
    /** Something is said in one of them now: in the base, and heard here. */
    arrives: async (id: string, m: Said) => {
      find(id)!.said.push(m)
      hear({ type: 'message.created', conversationId: id, message: message(find(id)!)(m) })
      await settle(20)
    },
    /** One of them gets another name, there or on another screen. */
    named: async (id: string, title: string) => {
      find(id)!.title = title
      hear({ type: 'conversation.updated', id })
      await settle(40)
    },
    /** The page is out of her sight, `meanwhile` happens, and she looks at it again. */
    unseen: async (meanwhile: () => unknown) => {
      const sight = async (hidden: boolean) => {
        Object.assign(document, { hidden })
        document.dispatchEvent(new FakeEvent('visibilitychange'))
        await settle(20)
      }
      await sight(true)
      await meanwhile()
      await sight(false)
    },
    loses, returns, link,
    /** The link goes, `meanwhile` happens (there, or here), and it comes back. */
    away: async (meanwhile: () => unknown) => {
      await loses()
      await link('slow')
      await meanwhile()
      await returns()
      await link('live')
    },
    /** What this device keeps in its storage, all of it. */
    kept: () => {
      view.flushDrafts()
      return JSON.stringify([...stored])
    },
  }
}
