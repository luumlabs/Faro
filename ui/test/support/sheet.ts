import type { TestContext } from 'node:test'
import { createElement } from 'react'
import type { TaskProgress } from '../../../shared/task-progress.ts'
import type { Schedule } from '../../src/ajustes/concedido.ts'
import { FakeElement, FakeEvent, installDom, settle } from './dom.ts'
import { typeInto, valueOf, withFields } from './fields.ts'
import { load } from './render.ts'

/*
 * The sheet «Conversaciones» (chat/Sessions.tsx) as the app runs it, in a page (support/dom.ts), over a base and a
 * store the test holds: what it lists, what each conversation says of itself, and what she does in it.
 */

export interface Row {
  id: string
  title: string
  kind?: 'chat' | 'task'
  main?: boolean
  incognito?: boolean
  updatedAt?: string
  stands?: string
  match?: string
  matchId?: string
  matchAt?: string
  lastMessage?: string
  schedule?: Schedule
  taskProgress?: TaskProgress
  news?: boolean
}

/** What the app knows of who works and what waits for her. */
export interface Pulse {
  running?: Record<string, string>
  approvals?: { conversationId?: string | null; agentId?: string | null }[]
  taskProgress?: Record<string, TaskProgress>
  codes?: Record<string, unknown>
  messages?: Record<string, { id: string; failed?: boolean; pending?: boolean }[]>
}

export interface Base {
  get(path: string, signal?: AbortSignal): Promise<unknown>
  patch?(path: string, body: unknown): Promise<unknown>
  del?(path: string): Promise<unknown>
}

export const AGENT = { id: 'agt_1', name: 'Faro', role: 'main', glyph: 'lighthouse', tagline: '' }

/** A promise the test answers when it likes. */
export function later<T = unknown>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const said = globalThis as unknown as { __sheet: { state: any; client: Base; link: string; heard: Set<() => void> } }
said.__sheet = { state: {}, client: { get: async () => [] }, link: 'live', heard: new Set() }

let module: Promise<any> | undefined
let page: ReturnType<typeof installDom>
/** The component, bundled when the first test asks (one in English has set the language by then). */
const sheetModule = () => (module ??= load('src/chat/Sessions.tsx', {
  'api/store.ts': `
    import { useSyncExternalStore } from 'react'
    const s = globalThis.__sheet
    const hear = (f) => (s.heard.add(f), () => s.heard.delete(f))
    export const useStore = (pick) => useSyncExternalStore(hear, () => pick(s.state))
    export const getState = () => s.state
    export const api = () => s.client
  `,
  'api/link.ts': `
    import { useSyncExternalStore } from 'react'
    const s = globalThis.__sheet
    export const useLink = () => useSyncExternalStore((f) => (s.heard.add(f), () => s.heard.delete(f)), () => s.link)
  `,
}).then((m) => {
  page = installDom()
  withFields(page)
  Object.assign(page.window, { setTimeout, clearTimeout })
  return m
}))

/** The edge of the list as a browser would see it: `reach()` is her scrolling near it. */
const watched = new Set<() => void>()
Object.assign(globalThis, {
  IntersectionObserver: class {
    private readonly near: () => void
    constructor(seen: (entries: { isIntersecting: boolean }[]) => void) {
      this.near = () => seen([{ isIntersecting: true }])
    }
    observe() { watched.add(this.near) }
    disconnect() { watched.delete(this.near) }
  },
})

/** The base that answers with these conversations, whole, whatever is asked. */
export const listing = (rows: readonly Row[]): Base => ({ get: async () => rows.map(stored) })
export const stored = (r: Row) => ({ agentId: AGENT.id, updatedAt: new Date().toISOString(), ...r })

export async function openSheet(t: TestContext, base: Base, { pulse = {}, current, link = 'live' }: { pulse?: Pulse; current?: string; link?: string } = {}) {
  const { Sessions, sessionStatus, sheetShownLast } = await sheetModule()
  const { createRoot } = await import('react-dom/client')
  const { flushSync } = await import('react-dom')
  const s = said.__sheet
  s.client = base
  s.link = link
  s.state = { agents: [AGENT], clientEpoch: 1, versions: { conversation: 0 }, approvals: [], asks: [], handoffs: [], running: {}, taskProgress: {}, codes: {}, messages: {}, ...pulse }
  const opened: { id: string; found?: { moment: string; words: readonly string[] } }[] = []
  const heard: string[] = []
  const deleted: string[] = []
  const props = {
    agent: AGENT, current,
    onOpen: (c: Row, found?: any) => opened.push({ id: c.id, ...(found ? { found } : {}) }),
    onNew: () => heard.push('new'), onNewIncognito: () => heard.push('incognito'),
    onDeleted: (id: string) => deleted.push(id), onClose: () => heard.push('closed'),
  }
  const app = page.document.body.appendChild(page.document.createElement('div'))
  let root: any
  /** Opened, as she does: again if it was closed. What is on its first frame can be read at once. */
  const open = () => {
    root = createRoot(app as unknown as Element)
    flushSync(() => root.render(createElement(Sessions, props)))
  }
  const close = () => flushSync(() => root.unmount())
  open()
  t.after(() => {
    close()
    app.parentNode?.removeChild(app)
  })
  await settle()

  const $$ = (selector: string) => page.document.querySelectorAll(selector)
  const $ = (selector: string) => {
    const el = $$(selector)[0]
    if (!el) throw new Error(`nothing in the sheet is ${selector}`)
    return el
  }
  const words = (el: FakeElement | null) => el?.textContent ?? ''
  const rowOf = (name: string) => $$('.sheet-row').find((r) => words(r.querySelector('.sheet-name')) === name)
  return {
    $, $$, open, close, opened, heard, deleted, sheetShownLast,
    names: () => $$('.sheet-row').map((r) => words(r.querySelector('.sheet-name'))),
    /** Those whose name has the light of something she has not seen. */
    news: () => $$('.sheet-row').filter((r) => r.querySelector('.sheet-news')).map((r) => words(r.querySelector('.sheet-name'))),
    /** What a conversation says of itself: the line under its name, when it was, its state, and the mark before it. */
    row: (name: string) => {
      const r = rowOf(name)
      if (!r) throw new Error(`«${name}» is not in the sheet: ${$$('.sheet-name').map(words).join(', ')}`)
      const mark = r.querySelector('.sheet-mark')!
      return {
        line: words(r.querySelector('.sheet-sub')),
        when: words(r.querySelector('.sheet-when')),
        state: words(r.querySelector('.sheet-state')),
        marked: r.querySelectorAll('mark').map(words),
        mark: mark.querySelector('.sheet-dot') ? 'dot' : mark.querySelector('.lighthouse') ? 'faro' : mark.children.length ? 'clock' : '',
      }
    },
    in: (name: string, selector: string) => rowOf(name)!.querySelector(selector)!,
    alerts: () => $$('[role="alert"]').map(words),
    press: async (el: FakeElement) => {
      el.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
      await settle()
    },
    /** She writes in a field: what the sheet asks for a moment later is asked by the time this ends. */
    write: async (selector: string, text: string, wait = 150) => {
      typeInto($(selector), text)
      await settle(wait)
    },
    valueOf: (selector: string) => valueOf($(selector)),
    submit: async () => {
      $('form').dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
      await settle()
    },
    key: async (key: string, el: FakeElement = page.document.activeElement) => {
      el.dispatchEvent(new FakeEvent('keydown', { bubbles: true, cancelable: true, key }))
      await settle()
    },
    focused: () => page.document.activeElement,
    /** She comes near the end of what is listed. */
    reach: async () => {
      for (const near of [...watched]) near()
      await settle()
    },
    goesOn: () => $$('.thread-edge').length > 0,
    /** What the app knows changes. */
    now: async (change: Record<string, unknown>, nextLink?: string) => {
      s.state = { ...s.state, ...change }
      if (nextLink) s.link = nextLink
      for (const f of [...s.heard]) f()
      await settle()
    },
    changed: async (what = 'conversation') => {
      s.state = { ...s.state, versions: { ...s.state.versions, [what]: (s.state.versions[what] ?? 0) + 1 } }
      for (const f of [...s.heard]) f()
      await settle()
    },
    sessionStatus: (id: string) => sessionStatus(id, s.state),
  }
}
