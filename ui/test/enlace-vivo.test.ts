import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import * as browser from '../src/api/browser-control.ts'
import type { Link } from '../src/api/link.ts'
import * as preview from '../src/api/live-preview.ts'
import * as live from '../src/components/chat/live.ts'

/*
 * «Tomar el control» and «Devolver el control» under the turn that is running (chat/Live.tsx: LiveActs, in BrowserLive
 * and MacLive) wait for a confirmed link to her base (api/link.ts), as the hold's bar in «Te toca» does: drawn but not
 * pressable, and a press that reaches them anyway sends nothing. The real handlers and the real NativeSession; React's
 * rendering, the transport and the screen are synthetic, as in mac-handoff-ux. Invented ids only.
 */

const NOT_LIVE: Link[] = ['settling', 'slow', 'away']
const CID = 'cnv_vivo'

function hooks() {
  let at = 0
  const slots: any[] = []
  const effects: (() => void)[] = []
  const changed = (before: any[] | undefined, after: any[]) => !before || before.length !== after.length || after.some((v, i) => !Object.is(v, before[i]))
  const effect = (fn: () => any, deps: any[]) => {
    const n = at++
    if (changed(slots[n]?.deps, deps)) effects.push(() => { slots[n]?.cleanup?.(); slots[n] = { deps, cleanup: fn() } })
  }
  const react = {
    memo: (f: any) => f,
    useRef: (current: any) => (slots[at++] ??= { current }),
    useState: (initial: any) => {
      const n = at++
      slots[n] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slots[n].value, (next: any) => { slots[n].value = typeof next === 'function' ? next(slots[n].value) : next }]
    },
    useMemo: (fn: () => any, deps: any[]) => {
      const n = at++
      if (changed(slots[n]?.deps, deps)) slots[n] = { deps, value: fn() }
      return slots[n].value
    },
    useCallback: (fn: any, deps: any[]) => react.useMemo(() => fn, deps),
    useEffect: effect,
    useLayoutEffect: effect,
    useSyncExternalStore: (_subscribe: any, snapshot: () => any) => snapshot(),
  }
  return { react, draw: (fn: () => any) => { at = 0; const tree = fn(); for (const f of effects.splice(0)) f(); return tree }, unmount: () => slots.forEach((s) => s?.cleanup?.()) }
}

function nodes(tree: any): any[] {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return [tree, ...nodes(tree.props?.children), ...nodes(tree.props?.act)]
}
const button = (tree: any, key: string) => nodes(tree).find((n) => n.type === 'button' && n.props.children === key)
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

/** One conversation's live view on a synthetic phone: the store it reads, the Mac it asks, the link as App.tsx shows it. */
function rig() {
  const h = hooks()
  const shown = { link: 'live' as Link }
  const state = { clientEpoch: 0, conn: 'online', browser: { connected: true }, browserStreams: {}, control: {} as Record<string, unknown> }
  const requests: { method: string; path: string; body: any; resolve: (value: any) => void; reject: (reason: any) => void }[] = []
  let id = 0
  const client = {
    status: 'online',
    get: (path: string) => new Promise((resolve, reject) => requests.push({ method: 'GET', path, body: undefined, resolve, reject })),
    post: (path: string, body?: any) => new Promise((resolve, reject) => requests.push({ method: 'POST', path, body, resolve, reject })),
    watch() {},
    watchComputer() {},
    on: () => () => {},
    onStatus: () => () => {},
  }
  const timers = new Set<() => void>()
  const globals = { crypto: { randomUUID: () => 'synthetic-' + ++id }, window: { setTimeout: (fn: () => void) => { timers.add(fn); return fn }, clearTimeout: (fn: () => void) => timers.delete(fn), setInterval: (fn: () => void) => { timers.add(fn); return fn }, clearInterval: (fn: () => void) => timers.delete(fn) } }
  const dependencies: Record<string, unknown> = {
    react: h.react,
    '../api/front.ts': { unseen: () => false, listenSeen: () => {}, unlistenSeen: () => {} },
    '../api/store.ts': { api: () => client, getState: () => state, useStore: (pick: (s: typeof state) => unknown) => pick(state) },
    '../api/platform.ts': { platform: 'mobile', mobileLayout: false, haptic: async () => {} },
    '../api/link.ts': { useLink: () => shown.link },
    '../api/browser-control.ts': browser,
    '../api/live-preview.ts': preview,
    '../components/chat/live.ts': live,
    '../components/approval-words.ts': { visible: (s: string) => s },
    '../i18n/index.ts': { t: (k: string) => k },
  }
  // The view's own parts, reached as live-expanded-browser reaches its hook.
  const source = readFileSync(new URL('../src/chat/Live.tsx', import.meta.url), 'utf8')
  const code = transformSync(source + '\nexport { LiveActs, BrowserLive, MacLive }', { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code
  const module = { exports: {} as any }
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  runInNewContext(code, { module, exports: module.exports, Date, require: (name: string) => (name === 'react/jsx-runtime' ? { jsx, jsxs: jsx } : dependencies[name] ?? {}), ...globals })
  const screen = module.exports
  /** The view drawn again under `link`, in sight in the turn's box on screen, and what can be done to it. */
  const draw = (view: 'BrowserLive' | 'MacLive', link: Link) => {
    shown.link = link
    const tree = h.draw(() => screen[view]({ conversationId: CID, seen: true, shown: true, onPicture: () => {}, onTells: () => {} }))
    const acts = nodes(tree).find((n) => n.type === screen.LiveActs)
    return { tree, acts: acts ? screen.LiveActs(acts.props) : null }
  }
  return { draw, unmount: h.unmount, screen, state, requests, posts: () => requests.filter((r) => r.method === 'POST') }
}

test('under Faro\'s browser, taking the window and giving it back wait for a confirmed link, and send nothing until then', async () => {
  const r = rig()
  try {
    for (const link of NOT_LIVE) {
      const { acts } = r.draw('BrowserLive', link)
      const take = button(acts, 'chat.tomarElControl')
      assert.equal(take?.props.disabled, true, `«Tomar el control» waits (${link})`)
      take.props.onClick()
      await settle()
      assert.deepEqual(r.posts(), [], `nothing taken while ${link}`)
    }
    let { acts } = r.draw('BrowserLive', 'live')
    assert.equal(button(acts, 'chat.tomarElControl').props.disabled, false, 'live: it takes, as before')
    button(acts, 'chat.tomarElControl').props.onClick()
    assert.deepEqual(r.posts().map((p) => p.path), [`/api/browser/${CID}/take`])
    r.posts()[0]!.resolve({})
    await settle()

    // She holds it now.
    r.state.control = { [CID]: { controlId: 'ctl_vivo_1', reason: 'person' } }
    for (const link of NOT_LIVE) {
      const { acts } = r.draw('BrowserLive', link)
      const back = button(acts, 'chat.devolverElControl')
      assert.equal(back?.props.disabled, true, `«Devolver el control» waits (${link})`)
      back.props.onClick()
      await settle()
      assert.equal(r.posts().length, 1, `nothing given back while ${link}`)
    }
    ;({ acts } = r.draw('BrowserLive', 'live'))
    assert.equal(button(acts, 'chat.devolverElControl').props.disabled, false)
    button(acts, 'chat.devolverElControl').props.onClick()
    assert.deepEqual(r.posts().slice(1).map((p) => [p.path, p.body]), [[`/api/browser/${CID}/return`, { controlId: 'ctl_vivo_1' }]])
  } finally {
    r.unmount()
  }
})

test('under the Mac, the same: and past the button, its session refuses while the link on screen is not confirmed', async () => {
  const r = rig()
  try {
    r.draw('MacLive', 'live')
    // On screen: the session starts and asks for the Mac's status.
    r.draw('MacLive', 'live')
    const status = r.requests.find((q) => q.method === 'GET')
    assert.equal(status?.path, `/api/computer/${CID}`)
    status!.resolve({ available: true, holder: 'agent' })
    await settle()

    for (const link of NOT_LIVE) {
      const { tree, acts } = r.draw('MacLive', link)
      const take = button(acts, 'chat.tomarElControl')
      assert.equal(take?.props.disabled, true, `«Tomar el control» waits (${link})`)
      take.props.onClick()
      const session = nodes(tree).find((n) => n.type === r.screen.MacStage).props.session
      assert.equal(await session.action('take'), false, `the session reads the same link (${link})`)
      assert.deepEqual(r.posts(), [], `nothing taken while ${link}`)
    }
    let { acts } = r.draw('MacLive', 'live')
    assert.equal(button(acts, 'chat.tomarElControl').props.disabled, false, 'live: it takes, as before')
    button(acts, 'chat.tomarElControl').props.onClick()
    await settle()
    assert.deepEqual(r.posts().map((p) => p.path), [`/api/computer/${CID}/take`])
    r.posts()[0]!.resolve({ available: true, holder: 'person', canReturn: true, canInput: true })
    await settle()

    for (const link of NOT_LIVE) {
      const { acts } = r.draw('MacLive', link)
      const back = button(acts, 'chat.devolverElControl')
      assert.equal(back?.props.disabled, true, `«Devolver el control» waits (${link})`)
      back.props.onClick()
      await settle()
      assert.equal(r.posts().length, 1, `nothing given back while ${link}`)
    }
    ;({ acts } = r.draw('MacLive', 'live'))
    assert.equal(button(acts, 'chat.devolverElControl').props.disabled, false)
    button(acts, 'chat.devolverElControl').props.onClick()
    await settle()
    assert.deepEqual(r.posts().slice(1).map((p) => p.path), [`/api/computer/${CID}/return`])
  } finally {
    r.unmount()
  }
})
