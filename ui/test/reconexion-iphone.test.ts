import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { performance } from 'node:perf_hooks'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import WebSocketClient, { WebSocketServer } from 'ws'
import { build } from 'esbuild'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * Returning to Faro on the iPhone after using another app, or across a network cut or switch:
 *  - if the socket is still alive on a stable network, it is confirmed in milliseconds with zero reconnect and zero
 *    unnecessary «Volviendo a conectar…» wait screen, and sending works right away;
 *  - whenever the connection or post-wake chat sync is not confirmed (suspended wake, network cut, interface switch,
 *    or a silently dropped upstream), the cached screen stays hers as it was: nothing is laid over it, nothing of it is
 *    inert, and inside the quiet grace nothing on it changes or is said (api/link.ts `settling`); only what acts on the
 *    Mac waits for the link to be confirmed. A message she sends meanwhile says «Enviando…» at once and goes once,
 *    after the fresh picture is in (store.ts heldToSend). It never double-reconnects (`away 0 s`), reconnects fast,
 *    returns to the exact same conversation without losing her unsent draft, and never duplicates messages.
 * Only invented fixtures are used.
 */

class FakeCustomEvent extends FakeEvent {
  declare detail: any
  constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean; detail?: unknown } = {}) {
    super(type, { bubbles: init.bubbles, cancelable: init.cancelable })
    this.detail = init.detail
  }
}

class BrowserWebSocket extends (WebSocketClient as unknown as typeof WebSocket) {
  constructor(url: string) {
    super(url)
    ;(this as unknown as { on(ev: string, cb: () => void): void }).on('error', () => {})
  }
}

async function startMacServer() {
  const received: { conversationId: string; text: string; requestId?: string }[] = []
  const lostReplies: string[] = []
  const acceptedByRequestId = new Map<string, string>()
  let pingDelay = 0
  let blackholePings = false
  let dropNextPost = false
  let failedSnapshots = 0
  let delayMessagesMs = 0
  let removedChat = false
  let asks: unknown[] = []
  let waitingAsks: Promise<void> | undefined
  let failedAsks = 0
  let askFailures = 0
  const resumedReports: { away: number; ms: number; tries: number; tr?: [string, number, number, string][] }[] = []
  // What the Mac was asked, in the order it was asked.
  const log: string[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      log.push(`${req.method} ${u.pathname}`)
      if (req.method === 'GET' && u.pathname === '/api/state') {
        if (failedSnapshots > 0) {
          failedSnapshots--
          res.statusCode = 503
          return res.end('{}')
        }
        return res.end(
          JSON.stringify({
            me: { kind: 'device', deviceId: 'dev_synthetic' },
            agents: [{ id: 'agt_faro', name: 'Faro', role: 'main', glyph: 'faro', color: '', tagline: '', persona: '', provider: 'local', model: 'synthetic', reasoning: 'auto', tools: [], notes: '' }],
            providers: [{ id: 'local', label: 'Local', description: '', cacheStrategy: 'none', auth: 'none', experimental: false, enabled: true, configured: true, baseUrl: '', defaultBaseUrl: '' }],
            approvals: [],
            running: [],
            handoffs: [],
            taskProgress: {},
            browser: { connected: false, control: {} },
            computer: { held: null },
            codes: {},
            network: null,
            settings: { onboarding: 'done', lang: 'es', locale: 'es-ES' },
            memory: {},
            unread: 0,
            toolGroups: [],
            categories: [],
          }),
        )
      }
      if (req.method === 'GET' && u.pathname === '/api/agents/agt_faro/current') {
        if (removedChat) return res.end(JSON.stringify({ id: 'cnv_actual', agentId: 'agt_faro', title: 'Actual', incognito: false }))
        return res.end(JSON.stringify({ id: 'cnv_cuaderno', agentId: 'agt_faro', title: 'Cuaderno', incognito: false, createdAt: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T10:00:00.000Z' }))
      }
      if (removedChat && req.method === 'GET') {
        if (u.pathname === '/api/conversations/cnv_cuaderno' || u.pathname === '/api/conversations/cnv_cuaderno/messages') {
          res.statusCode = 404
          if (u.pathname === '/api/conversations/cnv_cuaderno') return void setTimeout(() => res.end('{}'), 450)
          return res.end('{}')
        }
        if (u.pathname === '/api/conversations/cnv_actual/messages') return res.end('[]')
        if (u.pathname === '/api/conversations/cnv_actual') return res.end(JSON.stringify({ id: 'cnv_actual', agentId: 'agt_faro', title: 'Actual', incognito: false }))
      }
      if (removedChat && req.method === 'POST' && u.pathname === '/api/conversations/cnv_actual/messages') {
        const { requestId, text } = JSON.parse(body)
        // Stored once under its key, however many times its answer is lost on the way back.
        if (!received.some(m => m.conversationId === 'cnv_actual' && m.requestId === requestId)) {
          received.push({ conversationId: 'cnv_actual', requestId, text })
        }
        lostReplies.push(requestId)
        if (lostReplies.length <= 2) return req.socket.destroy()
        return res.end(JSON.stringify({ ok: true, messageId: 'msg_clay', conversationId: 'cnv_actual' }))
      }
      if (req.method === 'GET' && u.pathname === '/api/conversations/cnv_cuaderno') {
        return res.end(JSON.stringify({ id: 'cnv_cuaderno', agentId: 'agt_faro', title: 'Cuaderno', incognito: false, createdAt: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T10:00:00.000Z' }))
      }
      if (req.method === 'GET' && u.pathname === '/api/conversations/cnv_cuaderno/messages') {
        const answer = () =>
          res.end(JSON.stringify([{ id: 'msg_1', seq: 1, conversationId: 'cnv_cuaderno', role: 'assistant', content: 'Lista.', reasoning: '', source: 'agent', hidden: false, createdAt: '2026-11-24T10:00:00.000Z' }]))
        return delayMessagesMs > 0 ? void setTimeout(answer, delayMessagesMs) : answer()
      }
      if (req.method === 'POST' && u.pathname === '/api/conversations/cnv_cuaderno/messages') {
        const parsed = body ? JSON.parse(body) : {}
        const reqId = typeof parsed.requestId === 'string' ? parsed.requestId : ''
        if (reqId && acceptedByRequestId.has(reqId)) {
          return res.end(JSON.stringify({ ok: true, conversationId: 'cnv_cuaderno', messageId: acceptedByRequestId.get(reqId), duplicate: true }))
        }
        const messageId = `msg_${received.length + 2}`
        if (reqId) acceptedByRequestId.set(reqId, messageId)
        received.push({ conversationId: 'cnv_cuaderno', text: String(parsed.text ?? ''), requestId: reqId || undefined })
        if (dropNextPost) {
          dropNextPost = false
          req.socket.destroy()
          return
        }
        return res.end(JSON.stringify({ ok: true, conversationId: 'cnv_cuaderno', messageId }))
      }
      if (req.method === 'GET' && u.pathname.startsWith('/api/asks')) {
        const reply = () => {
          if (failedAsks > 0) {
            failedAsks--
            askFailures++
            res.statusCode = 503
            return res.end('{}')
          }
          return res.end(JSON.stringify(asks))
        }
        return waitingAsks ? void waitingAsks.then(reply) : reply()
      }
      if (req.method === 'GET' && u.pathname === '/api/providers/local/models') return res.end('[]')
      if (req.method === 'GET' && u.pathname === '/api/today') return res.end(JSON.stringify({ agenda: [], done: [], running: [] }))
      if (req.method === 'GET' && u.pathname === '/api/today/coming') return res.end(JSON.stringify({ days: [] }))
      if (req.method === 'GET' && u.pathname === '/api/notifications/summary') return res.end(JSON.stringify({ unseen: [], approvals: [], badge: 0 }))
      if (req.method === 'GET' && u.pathname === '/api/push/delivered') return res.end(JSON.stringify({ settled: [], waiting: [] }))
      if (req.method === 'GET' && u.pathname.startsWith('/api/ledger')) return res.end(JSON.stringify({ items: [] }))
      res.end('{}')
    })
  })
  const wss = new WebSocketServer({ noServer: true })
  let wsConnections = 0
  let stalledHandshakes = 0
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wsConnections++
      ws.once('message', (raw) => {
        const m = JSON.parse(String(raw))
        if (m.type !== 'auth') return ws.close(4400)
        if (stalledHandshakes > 0) {
          stalledHandshakes--
          return
        }
        ws.send(JSON.stringify({ type: 'ready', running: [], drafts: {}, taskProgress: {}, browser: false }))
        ws.on('message', (d) => {
          const msg = JSON.parse(String(d))
          if (msg.type === 'ping' && !blackholePings) setTimeout(() => {
            if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'pong' }))
          }, pingDelay)
          if (msg.type === 'resumed') resumedReports.push({ away: msg.away, ms: msg.ms, tries: msg.tries, tr: msg.tr })
        })
      })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as net.AddressInfo).port
  return {
    port,
    received,
    log,
    lostReplies,
    resumedReports,
    setAsks(next: unknown[]) { asks = next },
    holdAsks() {
      let release!: () => void
      waitingAsks = new Promise<void>(resolve => { release = resolve })
      return () => { waitingAsks = undefined; release() }
    },
    failNextAskReads(count: number) { failedAsks = count },
    get askFailures() { return askFailures },
    removeOpenChat() { removedChat = true },
    get wsConnections() {
      return wsConnections
    },
    stallHandshakes(count: number) { stalledHandshakes = count },
    failNextSnapshots(count: number) { failedSnapshots = count },
    setPingDelay(ms: number) { pingDelay = ms },
    setBlackholePings(v: boolean) {
      blackholePings = v
    },
    setDropNextPost(v: boolean) {
      dropNextPost = v
    },
    setDelayMessagesMs(ms: number) {
      delayMessagesMs = ms
    },
    close: () =>
      new Promise<void>((r) => {
        wss.close()
        server.close(() => r())
      }),
  }
}

async function startForwarder(targetPort: number) {
  let mode: 'healthy' | 'stallFirstDial' | 'refuse' = 'healthy'
  const sockets = new Set<net.Socket>()
  const upstreams = new Set<net.Socket>()
  const srv = net.createServer((client) => {
    sockets.add(client)
    client.on('close', () => sockets.delete(client))
    client.on('error', () => {})
    if (mode === 'refuse') {
      client.destroy()
      return
    }
    if (mode === 'stallFirstDial') {
      mode = 'healthy'
      return
    }
    const up = net.connect(targetPort, '127.0.0.1')
    upstreams.add(up)
    up.on('close', () => upstreams.delete(up))
    up.on('error', () => client.destroy())
    client.pipe(up)
    up.pipe(client)
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const port = (srv.address() as net.AddressInfo).port
  return {
    port,
    setMode(m: typeof mode) {
      mode = m
    },
    severUpstreamsSilently() {
      for (const u of upstreams) {
        u.unpipe()
        u.destroy()
      }
      upstreams.clear()
    },
    closeAll() {
      for (const s of sockets) s.destroy()
      for (const u of upstreams) u.destroy()
    },
    stop: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy()
        for (const u of upstreams) u.destroy()
        srv.close(() => r())
      }),
  }
}

;(globalThis as { WebSocket?: unknown }).WebSocket = BrowserWebSocket

const appStateListeners: ((s: { isActive: boolean }) => void)[] = []
const tailscaleListeners = new Map<string, ((s: any) => void)[]>()
let currentForwarderPort = 0
let onResetForwarder: (() => void) | undefined
let nativeTunnelChecks = 0
let onReplacePort: ((port: number) => Promise<void>) | undefined

const stored = new Map<string, string>()
stored.set('faro.pairing', JSON.stringify({ mode: 'tailscale', host: '100.64.0.1', port: 47820, name: 'Mac' }))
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
Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true, language: 'es-ES', userAgent: 'iPhone' },
  configurable: true,
  writable: true,
})

;(globalThis as Record<string, unknown>).__addAppListener = (cb: (s: { isActive: boolean }) => void) => {
  appStateListeners.push(cb)
  return {
    remove: async () => {
      const i = appStateListeners.indexOf(cb)
      if (i >= 0) appStateListeners.splice(i, 1)
    },
  }
}
const keychain = new Map([['deviceToken', 'tok_synthetic'], ['pairing', stored.get('faro.pairing')!]])
;(globalThis as Record<string, unknown>).__capPlugins = {
  FaroSecure: {
    getItem: async ({ key }: { key: string }) => ({ value: keychain.get(key) ?? null }),
    setItem: async ({ key, value }: { key: string; value: string }) => { keychain.set(key, value) },
    removeItem: async ({ key }: { key: string }) => { keychain.delete(key) },
    commitKey: async () => ({ committed: true }),
    deviceName: async () => ({ name: 'iPhone' }),
  },
  FaroTailscale: {
    start: async () => ({ state: 'running', ips: ['100.64.0.2'] }),
    connect: async (opts?: { reset?: boolean; replacePort?: number; checkTunnel?: boolean }) => {
      if (opts?.checkTunnel) nativeTunnelChecks++
      if (opts?.reset) onResetForwarder?.()
      if (opts?.replacePort) await onReplacePort?.(opts.replacePort)
      return { localPort: currentForwarderPort, secret: 'sec_synthetic' }
    },
    status: async () => ({ state: 'running', ips: ['100.64.0.2'] }),
    addListener: async (ev: string, cb: (s: any) => void) => {
      const list = tailscaleListeners.get(ev) ?? []
      list.push(cb)
      tailscaleListeners.set(ev, list)
      return {
        remove: async () => {
          const idx = list.indexOf(cb)
          if (idx >= 0) list.splice(idx, 1)
        },
      }
    },
  },
  FaroNotices: {
    status: async () => ({ configured: false, pushAvailable: false, environment: 'development', topic: 'com.faro.mobile' }),
    addListener: async () => ({ remove: async () => {} }),
    listening: async () => {},
    shown: async () => ({ ids: [] }),
    handled: async () => {},
  },
  FaroBadge: { set: async () => {} },
}

const out = await build({
  stdin: {
    contents: `
      export { App } from './App.tsx'
      export { getState, detachClient, api } from './api/store.ts'
      export { FaroClient } from './api/client.ts'
      export { readDraft } from './api/drafts.ts'
      export { tailnetEndpoint, resetTailnetPort } from './api/platform.ts'
    `,
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    loader: 'ts',
  },
  bundle: true,
  loader: { '.png': 'dataurl' },
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  logLevel: 'silent',
  external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
  define: { 'import.meta.env.DEV': 'false', 'import.meta.env': '{"DEV":false,"PROD":true}' },
  plugins: [
    { name: 'no-css', setup: (b) => void b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' })) },
    {
      name: 'cap-mocks',
      setup(b) {
        b.onResolve({ filter: /^@capacitor\/(core|app|status-bar|keyboard|local-notifications|haptics|browser)$/ }, (args) => ({
          path: args.path,
          namespace: 'cap-mock',
        }))
        b.onLoad({ filter: /.*/, namespace: 'cap-mock' }, (args) => {
          if (args.path === '@capacitor/core') {
            return {
              loader: 'js',
              contents: `
                export const Capacitor = { isNativePlatform: () => true, isPluginAvailable: () => false };
                export const registerPlugin = (name) => globalThis.__capPlugins[name];
              `,
            }
          }
          if (args.path === '@capacitor/app') {
            return { loader: 'js', contents: `export const App = { addListener: async (_ev, cb) => globalThis.__addAppListener(cb) };` }
          }
          return {
            loader: 'js',
            contents: `
              export const StatusBar = { setStyle: async () => {} };
              export const Style = { Dark: 'DARK', Light: 'LIGHT' };
              export const Keyboard = { addListener: async () => ({ remove: async () => {} }) };
              export const LocalNotifications = {
                checkPermissions: async () => ({ display: 'denied' }),
                addListener: async () => ({ remove: async () => {} }),
                getPending: async () => ({ notifications: [] }),
                removeAllDeliveredNotifications: async () => {},
              };
              export const Haptics = { impact: async () => {}, notification: async () => {}, selectionStart: async () => {}, selectionChanged: async () => {}, selectionEnd: async () => {} };
              export const ImpactStyle = {};
              export const NotificationType = {};
              export const Browser = { open: async () => {} };
            `,
          }
        })
      },
    },
  ],
})

Object.assign(globalThis, {
  window: { addEventListener() {}, removeEventListener() {} },
  location: { search: '?mobile', pathname: '/', hash: '', href: 'capacitor://localhost/?mobile', origin: 'capacitor://localhost' },
})

const req = createRequire(fileURLToPath(new URL('../package.json', import.meta.url)))
function freshWebView() {
  const mod = { exports: {} as { App: any; api: typeof import('../src/api/store.ts').api; FaroClient: typeof import('../src/api/client.ts').FaroClient; getState: () => any; detachClient: () => void; readDraft: (id: string) => string; tailnetEndpoint: typeof import('../src/api/platform.ts').tailnetEndpoint; resetTailnetPort: () => void } }
  new Function('require', 'module', 'exports', out.outputFiles[0]!.text)(req, mod, mod.exports)
  return mod
}
const mod = freshWebView()
const { App, getState, detachClient, readDraft } = mod.exports

const dom = installDom()
withFields(dom)
withWindowAsks(dom)
Object.assign(globalThis, {
  Event: FakeEvent,
  CustomEvent: FakeCustomEvent,
  HTMLTextAreaElement: FakeElement,
  location: { search: '?mobile', pathname: '/', hash: '', href: 'capacitor://localhost/?mobile', origin: 'capacitor://localhost' },
})
const unreffedInterval = ((fn: (...args: any[]) => void, ms?: number) => {
  const timer = globalThis.setInterval(fn, ms)
  timer.unref()
  return timer
}) as typeof setInterval
Object.assign(dom.window, {
  Event: FakeEvent,
  CustomEvent: FakeCustomEvent,
  location: (globalThis as { location: unknown }).location,
  navigator: (globalThis as { navigator: unknown }).navigator,
  innerWidth: 393,
  innerHeight: 852,
  localStorage: storage,
  setInterval: unreffedInterval,
  clearInterval: globalThis.clearInterval.bind(globalThis),
  open() {},
})
;(FakeElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {}

const { createElement } = req('react')
const { createRoot } = req('react-dom/client')
const { flushSync } = req('react-dom')

async function waitUntil(pred: () => boolean, timeoutMs = 8000): Promise<number> {
  const start = performance.now()
  while (!pred()) {
    if (performance.now() - start > timeoutMs) throw new Error(`Timed out after ${timeoutMs} ms`)
    await new Promise((r) => setTimeout(r, 10))
  }
  return performance.now() - start
}

test('iPhone foreground resume: stable link skips unnecessary wait; dead/switched/cut link keeps the cached chat with nothing over it, holds a message sent meanwhile and posts it once after the sync, never double-reconnects, keeps chat and draft, and never duplicates messages', async (t) => {
  const mac = await startMacServer()
  let fwd = await startForwarder(mac.port)
  const forwarders = [fwd]
  onReplacePort = async port => {
    if (fwd.port !== port) return
    fwd = await startForwarder(mac.port)
    forwarders.push(fwd)
    currentForwarderPort = fwd.port
  }
  currentForwarderPort = fwd.port
  onResetForwarder = () => fwd.closeAll()
  const realNow = Date.now
  let clockOffset = 0
  Date.now = () => realNow() + clockOffset

  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  t.after(async () => {
    Date.now = realNow
    root.unmount()
    host.parentNode?.removeChild(host)
    detachClient()
    onReplacePort = undefined
    onResetForwarder = undefined
    await Promise.all(forwarders.map(f => f.stop()))
    await mac.close()
  })

  flushSync(() => root.render(createElement(App)))
  await waitUntil(() => getState().ready && getState().conn === 'online')
  await settle(60)
  // The link as the screen shows it (api/link.ts), and what a screen reader has been told of it.
  const linkNow = () => dom.document.documentElement.getAttribute('data-link')
  const heard = () => host.querySelectorAll('p').find((p) => p.getAttribute('class') === 'sr' && p.getAttribute('role') === 'status')?.textContent ?? null
  assert.equal(linkNow(), 'live')
  assert.equal(heard(), '', 'the live region is in the page from the start, empty')

  assert.equal(host.querySelector('.base-link')?.textContent, 'En línea')
  assert.equal(mac.log.filter((l) => l === 'GET /api/asks').length, 1, 'opening asks for her open questions once')
  const faroTab = host.querySelectorAll('button.place').find((b) => (b.textContent ?? '').includes('Faro'))!
  faroTab.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
  await waitUntil(() => !!host.querySelector('textarea'))
  await settle(40)

  const field = host.querySelector('textarea')!
  typeInto(field, 'Primer mensaje tras volver con red estable')

  // 1. Brief switch to another app on a stable network (process stayed running): keep socket, show no connecting wait, send immediately.
  mac.setPingDelay(360)
  const wsBeforeStable = mac.wsConnections
  ;(dom.document as unknown as { visibilityState: string; hidden: boolean }).visibilityState = 'hidden'
  ;(dom.document as unknown as { hidden: boolean }).hidden = true
  dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  // Leaving flushed the pending draft synchronously even before the 300 ms debounce expired.
  assert.equal(readDraft('cnv_cuaderno'), 'Primer mensaje tras volver con red estable')

  clockOffset += 5000
  ;(dom.document as unknown as { visibilityState: string; hidden: boolean }).visibilityState = 'visible'
  ;(dom.document as unknown as { hidden: boolean }).hidden = false
  dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
  for (const cb of [...appStateListeners]) cb({ isActive: true })
  for (let i = 0; i < 6; i++) {
    await settle(20)
    assert.equal((host.textContent ?? '').includes('Volviendo a conectar'), false, 'must not show unnecessary connecting screen when link is still active')
    assert.equal(linkNow(), 'live', 'a return on a live socket never leaves `live`')
  }
  assert.equal(mac.wsConnections, wsBeforeStable, 'live socket must not be needlessly closed')
  assert.equal(valueOf(host.querySelector('textarea')!), 'Primer mensaje tras volver con red estable')

  host.querySelector('form.composer')!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
  await waitUntil(() => mac.received.length === 1)
  assert.equal(mac.received[0]!.text, 'Primer mensaje tras volver con red estable')
  assert.equal(mac.wsConnections, wsBeforeStable, 'a cellular round trip keeps the authenticated socket')
  mac.setPingDelay(0)

  // Write a new draft that must survive every reconnection below.
  typeInto(host.querySelector('textarea')!, 'Borrador conservado tras reconectar')
  await settle(20)

  // WebKit can miss departure and return entirely. A short UIKit cycle still
  // confirms the current socket before a send, even below SUSPENDED_MS.
  clockOffset += 3500
  mac.setPingDelay(140)
  for (const cb of tailscaleListeners.get('foreground') ?? []) cb({ suspended: false, online: true, awayMs: 800, returnedAt: Date.now() })
  const probe = mod.exports.api().waitForReady()
  assert.equal(await Promise.race([probe.then(() => 'early'), settle(30).then(() => 'waiting')]), 'waiting')
  assert.equal(await probe, true)
  assert.equal(mac.wsConnections, wsBeforeStable)
  mac.setPingDelay(0)

  // 2. A silent upstream misses the probe. Keep the draft readable until the replacement finishes syncing.
  // Keep several HTTP connections warm, as the WebView does while the chat and its sidebar are visible.
  // Some must still be idle when the replacement socket asks for the state and visible conversation.
  await Promise.all(Array.from({ length: 32 }, async () => {
    const response = await fetch(`http://127.0.0.1:${fwd.port}/api/health`)
    await response.text()
  }))
  fwd.severUpstreamsSilently()
  mac.setBlackholePings(true)
  ;(dom.document as unknown as { visibilityState: string; hidden: boolean }).visibilityState = 'hidden'
  ;(dom.document as unknown as { hidden: boolean }).hidden = true
  dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  clockOffset += 2000
  mac.setBlackholePings(false)
  mac.setDelayMessagesMs(120)
  const wsBeforeSilent = mac.wsConnections
  const silentStart = performance.now()
  ;(dom.document as unknown as { visibilityState: string; hidden: boolean }).visibilityState = 'visible'
  ;(dom.document as unknown as { hidden: boolean }).hidden = false
  dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
  for (const cb of [...appStateListeners]) cb({ isActive: true })
  await waitUntil(() => linkNow() !== 'live')
  const cached = host.querySelector('.app')!
  // Nothing is laid over the chat and nothing of it is inert: only what acts on the Mac waits for `live` (it used to
  // be covered by «Volviendo a conectar…», with the thread inert under it).
  assert.equal(linkNow(), 'settling')
  assert.equal((host.textContent ?? '').includes('Volviendo a conectar'), false, 'no notice is laid over the chat')
  assert.equal(host.querySelector('.reconnect-status'), null)
  assert.equal(host.querySelector('.thread-wrap')?.hasAttribute('inert'), false, 'the chat stays hers to read and scroll')
  assert.equal(host.querySelector('.stage')?.hasAttribute('inert'), false, 'the cached chat draft stays reachable')
  assert.equal(cached.hasAttribute('inert'), false, 'navigation stays available')
  assert.equal(cached.hasAttribute('data-reconnecting'), true, 'the cached screen is marked to stay visible')
  assert.equal(host.querySelector('.view[data-view-state="active"]')?.hasAttribute('inert'), false, 'the active view is not a hidden tab')
  await waitUntil(() => mac.wsConnections > wsBeforeSilent && getState().conn === 'online' && !getState().syncing)
  assert.ok(performance.now() - silentStart < 1600, 'a silent route is replaced promptly, including HTTP sync')
  await waitUntil(() => linkNow() === 'live')
  // Back inside the quiet grace: nothing was shown and nothing was said, not even that it is back.
  assert.equal(heard(), '', 'a return inside the grace is never announced')
  assert.equal(host.querySelector('.composer-away'), null)
  assert.equal(forwarders.length, 2, 'one short wake moves only the stale HTTP pool to a new port')
  mac.setDelayMessagesMs(0)

  // 3. Staggered native foreground + appStateChange + post-wake HTTP sync: zero `away 0 s` double reconnect, and «Volviendo a conectar…» stays until chat sync completes.
  await settle(40)
  const wsBeforeStaggered = mac.wsConnections
  const reportsBeforeStaggered = mac.resumedReports.length
  mac.setDelayMessagesMs(750)
  ;(dom.document as unknown as { visibilityState: string; hidden: boolean }).visibilityState = 'hidden'
  ;(dom.document as unknown as { hidden: boolean }).hidden = true
  dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  clockOffset += 55_000
  ;(dom.document as unknown as { visibilityState: string; hidden: boolean }).visibilityState = 'visible'
  ;(dom.document as unknown as { hidden: boolean }).hidden = false
  flushSync(() => {
    for (const cb of [...appStateListeners]) cb({ isActive: true })
  })
  // At 0 ms the screen is as she left it: marked as not confirmed, with nothing over it and nothing said.
  assert.equal(host.querySelector('.app')?.hasAttribute('data-reconnecting'), true, 'not confirmed from 0 ms')
  assert.equal((host.textContent ?? '').includes('Volviendo a conectar'), false, 'nothing is laid over the chat at 0 ms')
  assert.equal(host.querySelector('.thread-wrap')?.hasAttribute('inert'), false)
  assert.equal(host.querySelector('.composer-away'), null)
  assert.equal(heard(), '')
  await waitUntil(() => getState().conn === 'online')
  // Even after WS `ready`, while `/messages` sync is still in flight, the link is not confirmed: the chat is never
  // fake-ready for what acts on the Mac.
  assert.equal(getState().syncing, true)
  assert.equal(linkNow(), 'settling', 'not confirmed while active thread hydration finishes')
  await settle(410)
  assert.equal(getState().syncing, true, 'a slow chat is still loading beyond the former 350 ms cutoff')
  assert.equal(linkNow(), 'settling')
  // Native `foreground` arriving 60 ms after `appStateChange` must NOT tear down the newly connected socket (`away 0 s` bug).
  for (const cb of tailscaleListeners.get('foreground') ?? []) cb({ suspended: true, online: true })
  await waitUntil(() => !getState().syncing)
  mac.setDelayMessagesMs(0)
  await settle(40)
  assert.equal(mac.wsConnections - wsBeforeStaggered, 1, 'exactly 1 reconnect — zero duplicate `away 0 s` teardown')
  assert.equal(mac.resumedReports.length - reportsBeforeStaggered, 1)
  assert.ok(mac.resumedReports.at(-1)!.away >= 55_000, 'preserves true away duration across staggered wake callbacks')
  // What its one try did goes with the report: asked plainly, ready.
  assert.deepEqual(mac.resumedReports.at(-1)!.tr!.map((s) => [s[0], s[3]]), [['p', 'k']])
  await waitUntil(() => linkNow() === 'live')
  assert.equal(heard(), '', 'confirmed inside the grace: nothing said')

  // 4. Suspended return where first dial stalls: the cached chat stays as it was, and it retries via FIRST_CONNECT_MS
  //    (1.5 s). A message she sends meanwhile is held: «Enviando…» at once, posted once after the new picture is read.
  fwd.setMode('stallFirstDial')
  const checksBeforeStall = nativeTunnelChecks
  ;(dom.document as unknown as { visibilityState: string; hidden: boolean }).visibilityState = 'hidden'
  ;(dom.document as unknown as { hidden: boolean }).hidden = true
  dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  clockOffset += 180_000
  const stallStart = performance.now()
  ;(dom.document as unknown as { visibilityState: string; hidden: boolean }).visibilityState = 'visible'
  ;(dom.document as unknown as { hidden: boolean }).hidden = false
  flushSync(() => {
    dom.window.dispatchEvent(new FakeCustomEvent('faro:scene', { detail: { foreground: true } }))
    dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
    for (const cb of [...appStateListeners]) cb({ isActive: true })
  })
  assert.equal((host.textContent ?? '').includes('Volviendo a conectar'), false, 'nothing is laid over the chat on a suspended wake')
  assert.equal(host.querySelector('.thread-wrap')?.hasAttribute('inert'), false)
  assert.equal(host.querySelector('textarea')?.hasAttribute('disabled'), false, 'the retained draft is editable while the route recovers')
  // Sending no longer waits for the link: the message is held (it used to be greyed until confirmed).
  assert.equal(host.querySelector('button.send')?.hasAttribute('disabled'), false, 'Send is there while the link comes back')
  const held = 'Mensaje escrito mientras vuelve el enlace'
  const postsBeforeHeld = mac.received.length
  const logBeforeHeld = mac.log.length
  typeInto(host.querySelector('textarea')!, held)
  host.querySelector('form.composer')!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
  await waitUntil(() => (getState().messages.cnv_cuaderno ?? []).some((m: any) => m.pending && m.content === held))
  assert.ok((host.textContent ?? '').includes('Enviando…'), 'her bubble says «Enviando…» at once')
  assert.equal(mac.received.length, postsBeforeHeld, 'nothing is posted before the link is confirmed')
  assert.equal(readDraft('cnv_cuaderno'), held, 'the held words wait in the field’s draft meanwhile')
  // She goes on writing while it waits: that draft is hers, and stays.
  typeInto(host.querySelector('textarea')!, 'Borrador conservado tras reconectar y editado sin red')
  await waitUntil(() => readDraft('cnv_cuaderno') === 'Borrador conservado tras reconectar y editado sin red')
  await waitUntil(() => getState().conn === 'online' && !getState().syncing)
  assert.ok(performance.now() - stallStart < 2300, 'stalled first dial recovers via 1.5 s FIRST_CONNECT_MS (was > 7.6 s)')
  assert.equal(nativeTunnelChecks - checksBeforeStall, 1, 'a timed-out long-wake dial requests native route verification on the second attempt')
  // The Mac's log gets what each try did: the first asked plainly and its dial ran out of time (1.5 s), the second
  // checked the tunnel and was ready. Where a slow return lost its time can be read there afterwards.
  const stalled = mac.resumedReports.at(-1)!
  assert.equal(stalled.tries, 2)
  assert.deepEqual(stalled.tr!.map((s) => [s[0], s[3]]), [['p', 't'], ['c', 'k']])
  assert.ok(stalled.tr![0][2] >= 1400 && stalled.tr![0][2] < 2000, `the dial that stalled is timed (${stalled.tr![0][2]} ms)`)
  assert.ok(stalled.tr!.every((s) => s[1] >= 0 && s[1] < 1000 && s[2] >= 0), 'each lookup and each dial is timed')
  await waitUntil(() => mac.received.length === postsBeforeHeld + 1)
  // The Mac took it (its receipt names the stored message), under the one key it was born with.
  await waitUntil(() => (getState().messages.cnv_cuaderno ?? []).some((m: any) => m.content === held && !!m.storedId && !m.failed))
  assert.equal(new Set(mac.received.slice(postsBeforeHeld).map((m) => m.requestId)).size, 1)
  await settle(60)
  assert.equal(mac.received.length, postsBeforeHeld + 1, 'the held message is posted exactly once')
  assert.equal(mac.received.at(-1)!.text, held)
  // Posted after this connection's own reads: the state, its questions and the chat on screen.
  const asked = mac.log.slice(logBeforeHeld)
  const posted = asked.findIndex((l) => l.startsWith('POST ') && l.endsWith('/messages'))
  assert.equal(asked.filter((l) => l.startsWith('POST ') && l.endsWith('/messages')).length, 1)
  for (const read of ['GET /api/state', 'GET /api/asks', 'GET /api/conversations/cnv_cuaderno/messages']) {
    const at = asked.indexOf(read)
    assert.ok(at >= 0 && at < posted, `${read} before the held message (${asked.join(', ')})`)
  }
  assert.equal(readDraft('cnv_cuaderno'), 'Borrador conservado tras reconectar y editado sin red', 'what she wrote after it stays')

  // Two stranded dials when the phone returns must leave room for a fresh route as the base starts.
  const beforeStalledPair = mac.wsConnections
  mac.stallHandshakes(2)
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  clockOffset += 80_000
  for (const cb of [...appStateListeners]) cb({ isActive: true })
  await waitUntil(() => getState().conn !== 'online')
  await waitUntil(() => mac.wsConnections >= beforeStalledPair + 3 && getState().conn === 'online' && !getState().syncing, 6500)

  // 5. Network cut + interface switch recovery + mid-flight POST drop deduplication: same chat & draft preserved, zero duplicate messages.
  fwd.setMode('refuse')
  fwd.closeAll()
  ;(globalThis.navigator as { onLine: boolean }).onLine = false
  dom.window.dispatchEvent(new FakeEvent('offline'))
  await settle(30)
  // The phone itself is offline: no use waiting out the grace. One line under the field says so, with the ways out,
  // and a screen reader hears it once; the chat stays as it was.
  assert.equal(linkNow(), 'away', 'the device offline is away at once')
  assert.match(host.querySelector('.base-link')?.textContent ?? '', /Sin conexión/)
  assert.equal((host.textContent ?? '').includes('Volviendo a conectar'), false)
  assert.equal(host.querySelector('.thread-wrap')?.hasAttribute('inert'), false)
  const awayLine = host.querySelector('.composer-away')
  assert.ok(awayLine && (awayLine.textContent ?? '').includes('No llego a tu base Faro.'))
  assert.ok(awayLine.querySelectorAll('button').some((b) => b.textContent === 'Reintentar'))
  assert.ok(awayLine.querySelectorAll('button').some((b) => b.textContent === 'Conectar con otra base'))
  assert.equal(heard(), 'No llego a tu base Faro.')

  fwd.setMode('healthy')
  const beforeReturn = mac.wsConnections
  const recoverStart = performance.now()
  for (const cb of tailscaleListeners.get('networkChanged') ?? []) cb({ online: true, changed: true })
  assert.equal(getState().conn, 'connecting', 'the native network callback must start the next connection before returning')
  await waitUntil(() => mac.wsConnections > beforeReturn)
  const handshakeMs = Math.round(performance.now() - recoverStart)
  await waitUntil(() => getState().conn === 'online' && !getState().syncing)
  const recoveredMs = performance.now() - recoverStart
  t.diagnostic('Network restored: handshake ' + handshakeMs + ' ms, synced ' + Math.round(recoveredMs) + ' ms')
  // WebKit still reports offline, but the native path is already usable.
  assert.equal(globalThis.navigator.onLine, false)
  ;(globalThis.navigator as { onLine: boolean }).onLine = true
  dom.window.dispatchEvent(new FakeEvent('online'))
  assert.ok(recoveredMs < 400, 'recovers immediately on network return without waiting for backoff')

  await settle(30)
  assert.equal(mac.wsConnections, beforeReturn + 1, 'a late WebKit online event must not open a second socket')
  assert.equal((host.textContent ?? '').includes('Volviendo a conectar'), false)
  await waitUntil(() => linkNow() === 'live')
  assert.equal(host.querySelector('.composer-away'), null, 'the line leaves with the link back')
  assert.equal(heard(), 'Conectado de nuevo.', 'and, only because it was said, that it is back')
  assert.equal((host.querySelector('.who')?.textContent ?? '').includes('Cuaderno'), true, 'returns to the exact same conversation')
  assert.equal(valueOf(host.querySelector('textarea')!), 'Borrador conservado tras reconectar y editado sin red', 'preserves the unsent draft intact')

  // Drop the HTTP response after the Mac accepted POST #1: client retries automatically under the same `requestId`,
  // and server deduplicates so the message arrives cleanly with zero duplicates.
  mac.setDropNextPost(true)
  host.querySelector('form.composer')!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
  await waitUntil(() => mac.received.length === 3 && Boolean(getState().messages.cnv_cuaderno?.some((m: any) => m.storedId === 'msg_4' && !m.failed)))
  await settle(40)
  assert.equal(mac.received.length, 3, 'retry under same requestId must never create a duplicate message on the Mac')
  assert.equal(mac.received[2]!.text, 'Borrador conservado tras reconectar y editado sin red', 'sends cleanly after network cut and switch')
  // WebKit delivered no visibility or inactive event during this entire suspension. Native duration
  // remains authoritative, and repeated hydration failures must recover on the same healthy socket.
  clockOffset += 78_000
  mac.failNextSnapshots(3)
  const beforeNativeOnly = mac.wsConnections
  for (const cb of tailscaleListeners.get('foreground') ?? []) cb({ suspended: true, online: true, awayMs: 76_000, returnedAt: Date.now() })
  await waitUntil(() => mac.wsConnections > beforeNativeOnly && getState().syncing)
  await waitUntil(() => !getState().syncing, 15_000)
  assert.equal(mac.resumedReports.at(-1)!.away, 76_000)
  assert.equal(mac.wsConnections, beforeNativeOnly + 1)

  // A second departure where the late inactive callback used to overwrite the first 74 s.
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  clockOffset += 74_000
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  for (const cb of [...appStateListeners]) cb({ isActive: true })
  await waitUntil(() => mac.wsConnections === beforeNativeOnly + 2 && !getState().syncing)
  assert.ok(mac.resumedReports.at(-1)!.away >= 74_000)

  // The DOM may return before UIKit reports that the route came back during suspension.
  const beforeOfflineWake = mac.wsConnections
  for (const cb of tailscaleListeners.get('networkChanged') ?? []) cb({ online: false, changed: true })
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  clockOffset += 75_000
  for (const cb of [...appStateListeners]) cb({ isActive: true })
  assert.equal(getState().conn, 'offline')
  for (const cb of tailscaleListeners.get('foreground') ?? []) cb({ suspended: true, online: true, awayMs: 75_000, returnedAt: Date.now() })
  await waitUntil(() => getState().conn === 'online' && !getState().syncing, 2300)
  assert.equal(mac.wsConnections, beforeOfflineWake + 1, 'the usable native route starts one connection')

  // The PC deletes the open chat while the phone is away. Its 404 must let the new conversation become usable.
  for (const cb of [...appStateListeners]) cb({ isActive: false })
  fwd.setMode('refuse')
  fwd.closeAll()
  await waitUntil(() => getState().conn !== 'online')
  mac.removeOpenChat()
  clockOffset += 90_000
  fwd.setMode('healthy')
  for (const cb of [...appStateListeners]) cb({ isActive: true })
  await waitUntil(() => (host.querySelector('.who')?.textContent ?? '').includes('Actual'))
  await waitUntil(() => getState().conn === 'online' && !getState().syncing && !host.querySelector('.stage')?.hasAttribute('inert') && host.querySelector('textarea')?.hasAttribute('disabled') === false, 2500)
  assert.equal(host.querySelector('textarea')?.hasAttribute('disabled'), false)
  assert.equal(getState().messages.cnv_cuaderno, undefined, 'a chat deleted on the PC leaves the phone cache after reconnecting')

  // Both the first response and the first retry's disappear after the base has stored the message: the message does
  // not give up (store.ts SendHow.patient). It goes again under the same key, never as a second message, until the
  // Mac's receipt comes back, and its bubble never says it did not go.
  const words = 'La taza de cerámica ya está lista para el horno.'
  typeInto(host.querySelector('textarea')!, words)
  host.querySelector('form.composer')!.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
  const saidUnsent = () => !!getState().messages.cnv_actual?.some((m: any) => m.failed)
  await waitUntil(() => mac.lostReplies.length === 3 || saidUnsent() || mac.received.filter(m => m.text === words).length > 1)
  assert.equal(saidUnsent(), false, 'never «No se envió»')
  assert.deepEqual(mac.received.filter(m => m.text === words).map(m => m.conversationId), ['cnv_actual'], 'stored once, in the conversation she wrote in')
  assert.equal(new Set(mac.lostReplies).size, 1, 'every try shares the original request ID')
  // The Mac took it: its receipt names the stored message, and the bubble keeps it.
  await waitUntil(() => getState().messages.cnv_actual.some((m: any) => m.content === words && m.storedId === 'msg_clay' && !m.failed))
  assert.equal(getState().messages.cnv_actual.filter((m: any) => m.content === words).length, 1, 'one bubble, never two')
  assert.ok((host.querySelector('.who')?.textContent ?? '').includes('Actual'), 'she stays where she wrote')
})

test('a fresh iPhone WebView reopens the last section with no saved private chat', async t => {
  const mac = await startMacServer()
  const forwarder = await startForwarder(mac.port)
  currentForwarderPort = forwarder.port
  const originalSession = globalThis.sessionStorage
  const oldPlace = storage.getItem('faro.mobile.place')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: () => null, setItem() {}, removeItem() {},
  } })
  storage.setItem('faro.mobile.place', 'faro')
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  t.after(async () => {
    root.unmount()
    host.parentNode?.removeChild(host)
    detachClient()
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: originalSession })
    if (oldPlace === null) storage.removeItem('faro.mobile.place')
    else storage.setItem('faro.mobile.place', oldPlace)
    await forwarder.stop()
    await mac.close()
  })
  flushSync(() => root.render(createElement(App)))
  await waitUntil(() => getState().ready && !!host.querySelector('textarea'))
  assert.equal(host.querySelector('.app')?.getAttribute('data-place'), 'faro')
  assert.equal(storage.getItem('faro.mobile.place'), 'faro')
})

test('a restored iPhone conversation holds its editor until a known question that takes only its buttons is checked and closed', async t => {
  const mac = await startMacServer()
  const forwarder = await startForwarder(mac.port)
  currentForwarderPort = forwarder.port
  const place = storage.getItem('faro.mobile.place')
  const chat = storage.getItem('faro.mobile.chat')
  const policy = storage.getItem('faro.drafts.private-conversations')
  storage.setItem('faro.mobile.place', 'faro')
  storage.removeItem('faro.mobile.chat')
  storage.removeItem('faro.drafts.private-conversations')
  const ask = {
    id: 'ask_fixture_private', agentId: 'agt_faro', conversationId: 'cnv_cuaderno',
    replyPolicy: 'choice_only', status: 'open', question: 'Confirma con uno de los botones de ensayo.',
    options: [{ id: 'qa-ready', label: 'Listo' }, { id: 'qa-later', label: 'Ahora no' }],
    expiresAt: new Date(Date.now() + 60_000).toISOString(), updatedAt: new Date().toISOString(),
  }
  mac.setAsks([ask])
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  let root = createRoot(host as unknown as Element)
  let webView = freshWebView().exports
  let releaseAsks: (() => void) | undefined
  t.after(async () => {
    releaseAsks?.()
    root.unmount()
    webView.detachClient()
    host.parentNode?.removeChild(host)
    for (const [key, saved] of [['faro.mobile.place', place], ['faro.mobile.chat', chat], ['faro.drafts.private-conversations', policy]] as const) {
      if (saved === null) storage.removeItem(key)
      else storage.setItem(key, saved)
    }
    storage.removeItem('faro.draft.cnv_cuaderno')
    await forwarder.stop()
    await mac.close()
  })
  const field = () => host.querySelector('textarea')
  flushSync(() => root.render(createElement(webView.App)))
  await waitUntil(() => webView.getState().asks.some((a: any) => a.id === ask.id) && field()?.hasAttribute('disabled') === true)
  assert.deepEqual(JSON.parse(storage.getItem('faro.drafts.private-conversations') ?? '[]'), ['cnv_cuaderno'])

  root.unmount()
  webView.detachClient()
  // Terminating the WebView keeps the privacy marker but loses the in-memory card and the session selection.
  storage.removeItem('faro.mobile.chat')
  releaseAsks = mac.holdAsks()
  root = createRoot(host as unknown as Element)
  webView = freshWebView().exports
  flushSync(() => root.render(createElement(webView.App)))
  await waitUntil(() => !!webView.getState().messages.cnv_cuaderno && !!field())
  assert.equal(webView.getState().asks.length, 0, 'the history can arrive before the questions')
  assert.equal(field()?.hasAttribute('disabled'), true, 'what the phone knew of the question still protects the editor')
  releaseAsks()
  releaseAsks = undefined
  await waitUntil(() => webView.getState().asks.some((a: any) => a.id === ask.id))
  assert.equal(field()?.hasAttribute('disabled'), true, 'the server confirms that the choice is still open')

  root.unmount()
  webView.detachClient()
  storage.removeItem('faro.mobile.chat')
  // This time the Mac closed the question while the WebView was away. The first reads themselves fail.
  mac.setAsks([])
  mac.failNextAskReads(2)
  root = createRoot(host as unknown as Element)
  webView = freshWebView().exports
  flushSync(() => root.render(createElement(webView.App)))
  await waitUntil(() => mac.askFailures === 2 && !!webView.getState().messages.cnv_cuaderno && !!field())
  assert.equal(field()?.hasAttribute('disabled'), true, 'a failed read cannot confirm closure')
  await waitUntil(() => storage.getItem('faro.drafts.private-conversations') === null && field()?.hasAttribute('disabled') === false)
  typeInto(field()!, 'Borrador normal después del cierre de la pregunta')
  assert.equal(webView.readDraft('cnv_cuaderno'), 'Borrador normal después del cierre de la pregunta')
  assert.equal(mac.received.length, 0)
})

test('closing a pairing while resolving its local forwarder cancels the write before HTTP', async t => {
  const { FaroClient } = mod.exports
  let resolve!: (v: { baseUrl: string }) => void
  let lookups = 0
  const endpoint = new Promise<{ baseUrl: string }>(done => { resolve = done })
  const c = new FaroClient({ baseUrl: '', token: 'fixture', endpoint: () => { lookups++; return endpoint } })
  const http = t.mock.method(globalThis, 'fetch', async () => new Response('{}'))
  const write = c.post('/api/conversations/cnv_fixture/messages', { text: 'fixture' })
  assert.equal(lookups, 1)
  c.close()
  resolve({ baseUrl: 'http://127.0.0.1:8000' })
  await assert.rejects(write)
  await assert.rejects(c.post('/api/conversations/cnv_fixture/messages', { text: 'fixture' }))
  assert.equal(http.mock.callCount(), 0)
  assert.equal(lookups, 1)
})

test('a late native reply cannot restore the old port or evict the in-flight replacement', async t => {
  const { tailnetEndpoint, resetTailnetPort } = mod.exports
  const plugin = (globalThis as any).__capPlugins.FaroTailscale
  const pending: ((v: { localPort: number; secret: string }) => void)[] = []
  t.mock.method(plugin, 'connect', () => new Promise(resolve => pending.push(resolve)))
  resetTailnetPort()
  const old = tailnetEndpoint('fixture', 80)
  const fresh = tailnetEndpoint('fixture', 80, false, false, 8500)
  assert.equal(tailnetEndpoint('fixture', 80, false, false, 8500), fresh, 'concurrent short-wake reports share the rotation')
  assert.equal(tailnetEndpoint('fixture', 80), fresh, 'ordinary HTTP also waits for the new origin')
  pending[0]!({ localPort: 8500, secret: 'old' })
  await assert.rejects(old)
  assert.equal(tailnetEndpoint('fixture', 80), fresh)
  pending[1]!({ localPort: 8501, secret: 'new' })
  assert.deepEqual(await fresh, { baseUrl: 'http://127.0.0.1:8501', tunnel: 'new' })
  assert.deepEqual(await tailnetEndpoint('fixture', 80), await fresh)
  assert.deepEqual(await tailnetEndpoint('fixture', 80, false, false, 8500), await fresh, 'a late wake leaves the newer port alone')
  assert.equal(pending.length, 2)
  resetTailnetPort()
})

test('an abandoned HTTP refresh does not rotate the address waiting on the bridge', async t => {
  const { tailnetEndpoint, resetTailnetPort } = mod.exports
  const plugin = (globalThis as any).__capPlugins.FaroTailscale
  let reply!: (address: { localPort: number; secret: string }) => void
  const address = new Promise<{ localPort: number; secret: string }>(resolve => { reply = resolve })
  const connect = t.mock.method(plugin, 'connect', () => address)
  const controller = new AbortController()
  resetTailnetPort()
  t.after(() => resetTailnetPort())
  const pendingWrite = tailnetEndpoint('fixture-cancel', 80)
  const retry = tailnetEndpoint('fixture-cancel', 80, false, false, 8500, controller.signal)
  controller.abort()
  reply({ localPort: 8500, secret: 'current' })
  await assert.rejects(retry, { name: 'AbortError' })
  assert.deepEqual(await pendingWrite, { baseUrl: 'http://127.0.0.1:8500', tunnel: 'current' })
  assert.equal(connect.mock.callCount(), 1)
})

test('the client verifies a silent tunnel once after a long wake, leaving short returns and the first attempts alone', t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const away of [10_000, 300_000]) {
    const checks: boolean[] = []
    const c = new mod.exports.FaroClient({
      baseUrl: '', token: 'synthetic',
      endpoint: opts => { checks.push(opts?.checkTunnel === true); return new Promise(() => {}) },
    })
    try {
      c.wake(true, away, true)
      c.connect()
      assert.deepEqual(checks, [false, false])
      now += 5_000
      c.connect()
      c.connect()
      assert.deepEqual(checks, [false, false, away === 300_000, false])
    } finally {
      c.close()
    }
  }
})

test('a checked wake keeps its original bridge lookup and socket attempt past the ordinary deadlines', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 })
  const { tailnetEndpoint, resetTailnetPort } = mod.exports
  const sockets = handSockets(t)
  let checkedReply: ((ep: { localPort: number; secret: string }) => void) | undefined
  const plugin = (globalThis as any).__capPlugins.FaroTailscale
  const calls = t.mock.method(plugin, 'connect', (options: { checkTunnel?: boolean }) =>
    new Promise(resolve => { if (options.checkTunnel) checkedReply = resolve }))
  resetTailnetPort()
  const c = new mod.exports.FaroClient({
    baseUrl: '', token: 'fixture',
    endpoint: opts => tailnetEndpoint('wake-budget.test', 80, opts?.reset, opts?.checkTunnel),
  })
  t.after(() => { c.close(); resetTailnetPort() })
  c.wake(true, 300_000, true)
  c.connect()
  t.mock.timers.tick(5000)
  c.connect()
  assert.ok(checkedReply)
  const count = calls.mock.callCount()
  t.mock.timers.tick(25_000)
  await new Promise<void>(done => setImmediate(done))
  assert.equal(c.status, 'connecting')
  assert.equal(calls.mock.callCount(), count)
  checkedReply({ localPort: 41801, secret: 'fixture-secret' })
  await new Promise<void>(done => setImmediate(done))
  assert.equal(sockets.length, 1)
  assert.match(sockets[0]!.url, /127\.0\.0\.1:41801/)
})

test('a network notification arriving first keeps the long suspension for the socket that is already connecting', t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const checks: boolean[] = []
  const c = new mod.exports.FaroClient({
    baseUrl: '', token: 'synthetic',
    endpoint: opts => { checks.push(opts?.checkTunnel === true); return new Promise(() => {}) },
  })
  try {
    c.noteNetworkChanged(true)
    c.wake(true, 300_000, true)
    assert.deepEqual(checks, [false], 'foreground coalesces with the network-change dial')
    now += 5_000
    c.connect()
    c.connect()
    assert.deepEqual(checks, [false, false, true])
  } finally {
    c.close()
  }
})

test('a long wake recorded with the path offline is retained when the native network returns', t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const checks: boolean[] = []
  const c = new mod.exports.FaroClient({
    baseUrl: '', token: 'synthetic',
    endpoint: opts => { checks.push(opts?.checkTunnel === true); return new Promise(() => {}) },
  })
  try {
    c.noteNativePath(false)
    c.wake(true, 300_000, true)
    assert.deepEqual(checks, [])
    now += 5_000
    c.noteNativePath(true)
    c.noteNetworkChanged(true)
    c.connect()
    c.connect()
    assert.deepEqual(checks, [false, false, true])
  } finally {
    c.close()
  }
})

/** A socket the test opens and answers by hand (the page's own is put back when the test ends). */
function handSockets(t: { after(fn: () => void): void }) {
  const real = (globalThis as { WebSocket?: unknown }).WebSocket
  const made: HandSocket[] = []
  class HandSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readyState = 0
    url: string
    sent: any[] = []
    onopen: (() => void) | null = null
    onmessage: ((m: { data: string }) => void) | null = null
    onclose: ((e: { code: number }) => void) | null = null
    onerror: (() => void) | null = null
    constructor(url: string) {
      this.url = url
      made.push(this)
    }
    send(data: string) {
      this.sent.push(JSON.parse(data))
    }
    close() {
      this.readyState = 3
    }
    /** The Mac takes it and says it is ready. */
    ready() {
      this.readyState = 1
      this.onopen?.()
      this.onmessage?.({ data: JSON.stringify({ type: 'ready' }) })
    }
  }
  ;(globalThis as { WebSocket?: unknown }).WebSocket = HandSocket
  t.after(() => {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = real
  })
  return made
}

test('the report of a return tells a try that was given up for slow and connected after all, and one that another took the place of', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 })
  const sockets = handSockets(t)
  const clients: { close(): void }[] = []
  t.after(() => clients.forEach((c) => c.close()))
  /** A client whose lookups the test answers, in the order they were asked. */
  const client = () => {
    const asked: ((e: { baseUrl: string }) => void)[] = []
    const c = new mod.exports.FaroClient({ baseUrl: '', token: 'synthetic', endpoint: () => new Promise((answer) => asked.push(answer)) })
    clients.push(c)
    return { c, asked }
  }
  const answered = () => new Promise<void>((done) => setImmediate(done))
  const report = () => sockets.flatMap((ws) => ws.sent).find((m) => m.type === 'resumed')

  // Its lookup answers after its time ran out, before the next try began: the socket it opens is the one.
  const slow = client()
  slow.c.wake(true, 60_000, true)
  assert.equal(slow.asked.length, 1)
  t.mock.timers.tick(7000) // the first lookup is given up, and the next try begins at once…
  t.mock.timers.tick(0)
  assert.equal(slow.asked.length, 2)
  t.mock.timers.tick(7000) // …and so is the second, with the third 600 ms away
  t.mock.timers.tick(300)
  assert.equal(slow.asked.length, 2)
  slow.asked[1]!({ baseUrl: 'http://127.0.0.1:1' })
  await answered()
  assert.equal(sockets.length, 1, 'the late answer opens its socket')
  t.mock.timers.tick(40)
  sockets[0]!.ready()
  assert.ok(report(), 'ready: the return is reported')
  assert.equal(report().tries, 2)
  assert.deepEqual(report().tr, [['p', 7000, -1, 'w'], ['p', 7300, 40, 'l']], 'the try that made it says so, with its dial')
  t.mock.timers.tick(5000)
  assert.equal(slow.asked.length, 2, 'and the third try never begins')
  slow.c.close()
  sockets.length = 0

  // A try another took the place of before it ended (a change of network during the wake).
  const twice = client()
  twice.c.wake(true, 60_000, true)
  t.mock.timers.tick(900)
  twice.c.connect()
  assert.equal(twice.asked.length, 2)
  t.mock.timers.tick(20)
  twice.asked[1]!({ baseUrl: 'http://127.0.0.1:1' })
  await answered()
  t.mock.timers.tick(15)
  sockets[0]!.ready()
  assert.equal(report().tries, 2)
  assert.deepEqual(report().tr, [['p', -1, -1, 's'], ['p', 20, 15, 'k']])
})

test('a short switch with two silent dials gets one native check without a destructive reset, and retry keeps the client', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 })
  const sockets = handSockets(t)
  const calls: { checkTunnel?: boolean; reset?: boolean }[] = []
  const c = new mod.exports.FaroClient({
    baseUrl: '', token: 'fixture', endpoint: async options => {
      calls.push(options ?? {})
      return { baseUrl: 'http://127.0.0.1:50001' }
    },
  })
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>(done => setImmediate(done))
  }
  t.after(() => c.close())
  c.connect()
  await tick(0)
  sockets[0]!.ready()
  c.wake(false, 2000, true)
  await tick(850)
  await tick(1500)
  await tick(0)
  assert.equal(calls.length, 3)
  assert.ok(!calls.some(x => x.checkTunnel || x.reset))
  await tick(2500)
  await tick(600)
  assert.equal(calls[3]?.checkTunnel, true)
  assert.ok(!calls[3]?.reset)
  await tick(7000)
  await tick(1200)
  assert.equal(calls.filter(x => x.checkTunnel).length, 1)
  c.retryNow()
  await tick(0)
  assert.equal(calls.at(-1)?.checkTunnel, true)
  sockets.at(-1)!.ready()
  assert.equal(await c.waitForReady(), true)
})

test('an old refusal read finishing after a successful network change cannot replace the healthy socket', async t => {
  const sockets = handSockets(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const c = new mod.exports.FaroClient({ baseUrl: 'http://127.0.0.1:50001', token: 'fixture' })
  t.after(() => c.close())
  let resolve!: (res: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  t.mock.method(globalThis, 'fetch', () => promise)
  const settle = () => new Promise<void>(done => setImmediate(done))
  c.connect()
  await settle()
  sockets[0]!.onclose!({ code: 4401 })
  await settle()
  c.noteNetworkChanged(true)
  await settle()
  sockets[1]!.ready()
  resolve(new Response('{}'))
  await settle()
  t.mock.timers.tick(10_000)
  await settle()
  assert.equal(c.status, 'online')
  assert.equal(sockets.length, 2)
})
