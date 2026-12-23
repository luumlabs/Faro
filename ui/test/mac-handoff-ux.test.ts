import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './support/isolated.ts'
import * as live from '../src/components/chat/live.ts'
import * as camera from '../src/components/chat/live-camera.ts'
import * as browser from '../src/api/browser-control.ts'
import { readTarget, targetOf } from '../src/api/notices/rules.ts'
import { targetOf as pushTarget } from '../../server/src/services/push.ts'
import { targetOf as desktopTarget } from '../../desktop/src/notifications-core.ts'

// Real TSX handlers + real useMacSession/NativeSession. Only React's rendering, the transport and the screen are
// synthetic. No native app, network, personal data or password is involved.
function hooks() {
  let at = 0
  const slots: any[] = []
  const effects: (() => void)[] = []
  const changed = (before: any[] | undefined, after: any[]) => !before || before.length !== after.length || after.some((v, i) => !Object.is(v, before[i]))
  const react = {
    memo: (f: any) => f,
    useContext: () => undefined,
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
    useCallback: (fn: any, deps: any[]) => {
      const n = at++
      if (changed(slots[n]?.deps, deps)) slots[n] = { deps, value: fn }
      return slots[n].value
    },
    useEffect: (fn: () => any, deps: any[]) => {
      const n = at++
      if (changed(slots[n]?.deps, deps)) effects.push(() => { slots[n]?.cleanup?.(); slots[n] = { deps, cleanup: fn() } })
    },
    useSyncExternalStore: (_subscribe: any, snapshot: () => any) => snapshot(),
  }
  // Without a screen there is no layout to wait for: a layout effect runs where an effect does.
  Object.assign(react, { useLayoutEffect: react.useEffect })
  return { react, draw: (fn: () => any) => { at = 0; const tree = fn(); for (const f of effects.splice(0)) f(); return tree }, unmount: () => slots.forEach((s) => s?.cleanup?.()) }
}

function nodes(tree: any): any[] {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return [tree, ...nodes(tree.props?.children)]
}
const button = (tree: any, key: string) => nodes(tree).find((n) => n.type === 'button' && n.props.children === key)
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

function fixture(platform = 'mobile', link: () => string = () => 'live') {
  const h = hooks()
  const listeners = new Set<(e: any) => void>()
  const visibility = new Set<() => void>()
  const timers = new Set<() => void>()
  const requests: { method: string; path: string; body: any; resolve: (value: any) => void; reject: (reason: any) => void }[] = []
  let id = 0
  const client = {
    status: 'online',
    get: (path: string) => new Promise((resolve, reject) => requests.push({ method: 'GET', path, body: undefined, resolve, reject })),
    post: (path: string, body: any) => new Promise((resolve, reject) => requests.push({ method: 'POST', path, body, resolve, reject })),
    watchComputer() {},
    on: (fn: (e: any) => void) => { listeners.add(fn); return () => listeners.delete(fn) },
    onStatus: () => () => {},
  }
  const globals = { crypto: { randomUUID: () => 'synthetic-' + ++id }, window: { setTimeout: (fn: () => void) => { timers.add(fn); return fn }, clearTimeout: (fn: () => void) => timers.delete(fn), setInterval: (fn: () => void) => { timers.add(fn); return fn }, clearInterval: (fn: () => void) => timers.delete(fn) } }
  const dependencies = {
    react: h.react,
    '../api/front.ts': { unseen: () => false, listenSeen: (f: () => void) => visibility.add(f), unlistenSeen: (f: () => void) => visibility.delete(f) },
    '../api/store.ts': { api: () => client, useStore: (f: any) => f({ running: {}, macHeld: null, control: {} }) },
    '../api/platform.ts': { platform, mobileLayout: platform !== 'desktop', haptic: async () => {} },
    '../components/approval-words.ts': { visible: (s: string) => s },
    '../components/chat/live.ts': live,
    '../components/chat/steps.ts': { pendingHandoff: () => ({ where: 'mac', reason: 'Synthetic task' }) },
    '../api/browser-control.ts': browser,
    '../api/link.ts': { useLink: () => link() },
    '../i18n/index.ts': { t: (k: string) => k },
  }
  const screen = load('chat/Live.tsx', dependencies, globals)
  const handoff = load('chat/Handoff.tsx', { ...dependencies, './Live.tsx': screen }, globals)
  const draw = (conversationId = 'chat') => {
    const card = handoff.Handoff({ conversationId })
    return h.draw(() => card.type(card.props))
  }
  return { ...h, draw, screen, requests, timers, listeners, visibility, emit: (e: any) => { for (const f of [...listeners]) f({ type: 'computer.frame', sessionKey: 'chat', ...e }) } }
}

test('the phone handoff opens and requests control with one explicit action; a watch alone never does', async () => {
  const f = fixture()
  try {
    let tree = f.draw()
    assert.equal(f.requests.length, 0)
    const use = button(tree, 'chat.usarMacDesdeAqui')
    assert.ok(use, 'a handoff offers one explicit action to open and take control')
    use.props.onClick()
    tree = f.draw()
    assert.equal(f.requests[0]?.method, 'GET')
    f.requests[0]!.resolve({ available: true, holder: 'agent', app: 'Synthetic fixture' })
    await settle(); f.draw()
    assert.deepEqual(f.requests.filter((r) => r.method === 'POST').map((r) => r.path), ['/api/computer/chat/take'])
    f.requests[1]!.resolve({ available: true, holder: 'person', canReturn: true, canInput: true })
    await settle(); tree = f.draw()
    const stage = nodes(tree).find((n) => n.type === f.screen.MacStage)
    assert.equal(stage.props.view.drive, false)
    f.emit({ available: true, holder: 'person', canReturn: true, canInput: true, frameId: 'fresh', data: 'SYNTHETIC', width: 100, height: 100 })
    tree = f.draw()
    assert.equal(nodes(tree).find((n) => n.type === f.screen.MacStage).props.view.drive, true)
    assert.equal(f.requests.length, 2, 'no click, text or keyboard event is automatic')
  } finally { f.unmount() }
  assert.equal(f.timers.size, 0)
  assert.equal(f.listeners.size, 0)
  assert.equal(f.visibility.size, 0)

  const local = fixture('desktop')
  try {
    const tree = local.draw()
    assert.equal(button(tree, 'chat.usarMacDesdeAqui'), undefined)
    assert.ok(button(tree, 'chat.listoSigue'))
    assert.equal(local.requests.length, 0, 'the person at the Mac keeps local control')
  } finally { local.unmount() }
})

test('from the phone, opening the Mac here waits for a confirmed link: opening it is what takes it', async () => {
  let link = 'settling'
  const f = fixture('mobile', () => link)
  try {
    for (link of ['settling', 'slow', 'away']) {
      const use = button(f.draw(), 'chat.usarMacDesdeAqui')
      assert.ok(use, `the way in is still on the card (${link})`)
      assert.equal(use.props.disabled, true, `and it waits (${link})`)
    }
    assert.equal(f.requests.length, 0, 'nothing was asked of the Mac meanwhile')
    link = 'live'
    const use = button(f.draw(), 'chat.usarMacDesdeAqui')
    assert.equal(use.props.disabled, false, 'live: it answers')
    use.props.onClick()
    f.draw()
    assert.equal(f.requests[0]?.method, 'GET')
    f.requests[0]!.resolve({ available: true, holder: 'agent', app: 'Synthetic fixture' })
    await settle(); f.draw()
    assert.deepEqual(f.requests.filter((r) => r.method === 'POST').map((r) => r.path), ['/api/computer/chat/take'], 'and the take it asks for goes')
  } finally { f.unmount() }
})

test('closing or leaving the handoff before status arrives cancels the requested take', async () => {
  for (const how of ['close', 'unmount', 'conversation'] as const) {
    const f = fixture()
    try {
      const initial = f.draw()
      button(initial, 'chat.usarMacDesdeAqui').props.onClick()
      const tree = f.draw()
      if (how === 'close') { button(tree, 'chat.cerrarLaVista').props.onClick(); f.draw() }
      else if (how === 'unmount') f.unmount()
      else { f.unmount(); const next = fixture(); next.draw('other'); next.unmount() }
      f.requests[0]!.resolve({ available: true, holder: 'agent' })
      await settle()
      assert.equal(f.requests.some((r) => r.method === 'POST'), false, how)
    } finally { f.unmount() }
  }
})

test('finishing while the handoff view opens cannot take control again after giving it back', async () => {
  const f = fixture()
  try {
    const initial = f.draw()
    button(initial, 'chat.usarMacDesdeAqui').props.onClick()
    const tree = f.draw()
    button(tree, 'chat.listoSigue').props.onClick()
    assert.equal(f.requests.length, 2)
    f.requests[1]!.resolve({ available: true, holder: 'person', canReturn: true, canInput: true })
    await settle()
    assert.equal(f.requests[2]?.path, '/api/computer/chat/return')
    f.requests[2]!.resolve({ available: true, holder: 'agent' })
    await settle()
    f.requests[0]!.resolve({ available: true, holder: 'agent' })
    await settle()
    assert.equal(f.requests.some((r) => r.path.endsWith('/take')), false)
  } finally { f.unmount() }
})

function macStage() {
  const stage = hooks()
  const mod = load('chat/Live.tsx', { react: stage.react, '../i18n/index.ts': { t: (k: string) => k }, '../components/approval-words.ts': { visible: (x: string) => x }, '../components/chat/live.ts': live, '../components/chat/live-camera.ts': camera, '../components/explore/motion.ts': { stillNow: () => false }, '../api/browser-control.ts': browser, './hooks.ts': { useLasting: (on: boolean) => on } }, {})
  return { ...stage, render: (props: any) => stage.draw(() => mod.MacStage(props)) }
}

test('under the turn, the Mac has words to say only when no picture is coming; and tools for her hands once it is hers', () => {
  const stage = macStage()
  const status = { available: true, holder: 'agent' as const }
  const blank: live.NativeView = { status, frame: null, error: '', privateView: false, online: true, waiting: false, fresh: false, held: false, elsewhere: false, drive: false, busy: false }
  let tells: boolean | undefined
  const onTells = (now: boolean) => { tells = now }
  const draw = (view: Partial<live.NativeView> = {}, turn = true) => nodes(stage.render({ session: {}, view: { ...blank, ...view }, turn, onTells }))
  const tools = (tree: any[]) => tree.some((n) => n.props?.className === 'live-tools')
  const words = (tree: any[]) => tree.find((n) => n.props?.className === 'live-stage-wait')?.props.children
  try {
    assert.equal(tools(draw()), false)
    assert.equal(tells, false, 'its first picture is on its way: the window stays shut until it comes')
    for (const [view, says] of [
      [{ waiting: true }, 'chat.vivoTarda'],
      [{ status: { ...status, available: false } }, 'chat.macSinVentana'],
      [{ status: { ...status, locked: true } }, 'chat.macBloqueada'],
      [{ privateView: true }, 'chat.vivoPrivada'],
      [{ online: false }, 'chat.vivoSinConexion'],
    ] as const) {
      const tree = draw(view)
      assert.equal(words(tree), says)
      assert.equal(tells, true, says)
    }
    const frame = { ...status, frameId: 'frame', data: 'SYNTHETIC', mime: 'image/jpeg', width: 1600, height: 1000, points: 1000, received: 1 }
    const pictured = draw({ frame, fresh: true })
    assert.ok(pictured.some((n) => n.type === 'img'))
    assert.equal(tells, false, 'what there is to see is the picture')
    assert.equal(tools(pictured), false)
    assert.equal(tools(draw({ frame, fresh: true, held: true })), true)
    assert.equal(tools(draw({}, false)), true, 'on her own card, the keyboard is in sight before she takes it')
  } finally { stage.unmount() }
})

test('the keyboard remains discoverable and only a direct press focuses it after confirmed control and a fresh frame', () => {
  const f = fixture()
  try {
    const sent: any[] = []
    const session = { send: (...events: any[]) => sent.push(...events) }
    const view = { online: true, busy: false, held: false, fresh: false, drive: false, error: '', frame: null, status: { available: true, holder: 'agent' } }
    const stage = macStage()
    // A fresh module shares exactly this stage's hooks, while the real NativeSession tests enforce its drive flag.
    const draw = () => stage.render({ session, view })
    let tree = draw()
    assert.equal(button(tree, 'chat.vivoTeclado')?.props.disabled, true, 'visible before taking control')
    view.held = true
    tree = draw()
    assert.equal(button(tree, 'chat.vivoTeclado')?.props.disabled, true, 'ack without a frame is not enough')
    view.drive = true; view.fresh = true
    tree = draw()
    const key = button(tree, 'chat.vivoTeclado')
    assert.equal(key.props.disabled, false)
    let focused = 0
    nodes(tree).find((n) => n.type === 'input').props.ref.current = { focus: () => focused++, blur() {} }
    assert.equal(focused, 0)
    key.props.onClick()
    assert.equal(focused, 1, 'focus stays inside the real keyboard button gesture, not a late promise')
    assert.deepEqual(sent, [])
    view.drive = false; view.fresh = false
    tree = draw()
    assert.equal(button(tree, 'chat.vivoTeclado').props.disabled, true)
    assert.equal(nodes(tree).find((n) => n.type === 'input').props.disabled, true)
    stage.unmount()
  } finally { f.unmount() }
})

test('Mac handoff notices open their conversation/card on every device, never the browser control surface', () => {
  const n = { kind: 'notice', agentId: 'agent', conversationId: 'chat', thread: 'computer:chat' }
  const target = { kind: 'conversation', agentId: 'agent', conversationId: 'chat' }
  assert.deepEqual(targetOf(n as any), target)
  assert.deepEqual(pushTarget(n as any), target)
  assert.deepEqual(desktopTarget(n as any), target)
  assert.deepEqual(readTarget(pushTarget(n as any)), target)
  assert.equal(targetOf({ ...n, thread: 'browser:chat' } as any).kind, 'conversation')
  assert.equal((targetOf({ ...n, thread: 'browser:chat' } as any) as any).live, true, 'browser notices keep their existing route')
})
