import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { frames } from './support/window.ts'
import { createElement } from 'react'
import { build } from 'esbuild'
import { t, type Key } from '../src/i18n/index.ts'
import { html, load } from './support/render.ts'

/*
 * A base run by Faro Server (the Mac's terminal, Debian, Docker) is not the Mac app: it has neither the app's browser
 * nor a Mac to drive. The app knows it from the server (/api/state › host), and Ajustes does not show what does not
 * exist there: in the Cofre, the browser's sessions and the codes typed into pages and apps; in Conexiones, the Mac's
 * calendar. What it does show speaks of the base, not of the Mac. The real components, drawn here; the state, read by
 * the real store from a made-up server.
 */

/**
 * What the app knows, in its components, of the base that serves it: who runs it, and nothing more to ask. `on`:
 * where the page is opened (the web, a phone, the Base Faro window or the Mac app); `state`: what else a screen
 * reads.
 */
const stands = (host: 'app' | 'server', on: 'web' | 'mobile' | 'linux' | 'desktop' = 'web', state: Record<string, unknown> = {}, testBase = false) => ({
  'api/platform.ts': `
    export const platform = '${on}'
    export const haptic = async () => {}
    export const openExternal = async () => {}
    export const copyText = async () => true
    export const FaroWriting = { status: async () => ({ store:false, available:false }) };
      export const FaroSecure = {}
    export const autonomySigningMessage = () => ''
    export const biometricError = (e) => e
    export const ruleDeleteSigningMessage = () => ''
    export const mobileOS = () => 'ios'
    export const forgetPairing = async () => {}
    export const savedPairing = () => null
  `,
  'api/store.ts': `
    const S = { host: '${host}', connectionEpoch: 0, browser: { connected: false }, settings: {}, conn: 'online', versions: {}, agents: [], ...${JSON.stringify(state)} }
    export const useStore = (pick) => (pick ? pick(S) : S)
    export const getState = () => S
    export const setState = () => {}, requestConversation = () => {}
    export const onStateChange = () => () => {}, refreshProviders = async () => {}
    export const api = () => ${testBase ? 'window.testBase' : '({ get: async () => [], on: () => () => {}, post: async () => ({}), del: async () => ({}), signed: async () => ({}) })'}
  `,
})

/** A screen of Ajustes as the page first gets it, on a base run by `host`. */
async function draw(file: string, name: string, host: 'app' | 'server', on?: Parameters<typeof stands>[1], state?: Record<string, unknown>, props: Record<string, unknown> = {}) {
  const module = await load<Record<string, () => unknown>>(file, {
    ...stands(host, on, state),
    ...(name === 'Welcome' ? { 'art/Wash.tsx': 'export const Wash = () => null' } : {}),
  })
  return html(createElement(module[name] as never, props as never))
}

test('the QR closes for its own scan, even if already consumed when the screen first checks', async (ctx) => {
  const { installDom, settle } = await import('./support/dom.ts')
  const dom = installDom()
  const location = { search: '', hash: '', href: 'http://127.0.0.1/' }
  const before = globalThis.location
  Object.assign(dom.window, { location })
  Object.assign(globalThis, { location })
  const { createRoot } = await import('react-dom/client')
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  ctx.after(async () => {
    root.unmount()
    await settle(0) // React reads the window once more after disposing of the root.
    dom.remove()
    Object.assign(globalThis, { location: before })
  })
  const base = stands('app', 'desktop', { network: { state: 'running', dnsName: 'base.faro-qa.ts.net' } }, true)
  const { PairCode } = await load<{ PairCode: (props: { onPaired: () => void }) => import('react').ReactElement }>('src/ajustes/Iphone.tsx', base)
  let closed = 0
  let scans = ['another']
  let notify: ((e: { type: string }) => void) | undefined
  const queries: string[] = []
  Object.assign(dom.window, { testBase: {
    conn: { baseUrl: 'http://localhost' },
    post: async (path: string) => {
      queries.push(path)
      return { secret: 'test'.repeat(8), receipt: closed ? 'second' : 'mine', expiresAt: new Date(Date.now() + 600_000).toISOString() }
    },
    get: async (path: string) => {
      queries.push(path)
      return scans
    },
    on: (handler: typeof notify) => {
      notify = handler
      return () => { notify = undefined }
    },
  } })
  const show = (key: string) => root.render(createElement(PairCode, { key, onPaired: () => { closed++ } }))
  show('first')
  await settle(45)
  assert.deepEqual(queries, ['/api/pair/start', '/api/pair/used'])
  assert.ok(host.querySelector('.aj-qr')?.querySelector('svg'))
  notify?.({ type: 'devices.updated' })
  await settle()
  assert.equal(closed, 0)
  scans = ['mine']
  notify?.({ type: 'devices.updated' })
  await settle()
  assert.equal(closed, 1)
  assert.equal(host.querySelector('.aj-qr'), null)
  scans = ['second']
  show('immediate')
  await settle(45)
  assert.equal(closed, 2)
  assert.equal(host.querySelector('.aj-qr'), null)
})

test('resuming setup describes the provider in use, even when the catalog puts another one first', async () => {
  const local = { id: 'local', label: 'Splash', auth: 'none', configured: true, enabled: true }
  const cloud = { id: 'deepseek', label: 'DeepSeek', auth: 'api-key', configured: true, enabled: true }
  const welcome = (provider: string, providers: typeof local[]) => draw('src/views/Welcome.tsx', 'Welcome', 'app', 'desktop', {
    settings: { onboarding: 'started', userName: 'Ada' }, providers, agents: [{ role: 'main', provider, model: 'test' }],
  })
  const here = await welcome('local', [cloud, local])
  assert.ok(here.includes(t('bienvenida.yaPienso', { label: 'Splash' })))
  assert.doesNotMatch(here, /DeepSeek|welcome-provider-use/)
  const away = await welcome('deepseek', [local, cloud])
  assert.ok(away.includes(t('ajustes.alElegirIA', { label: 'DeepSeek' })))
  assert.match(away, /aria-describedby="welcome-provider-use"/)
  const disconnected = await welcome('deepseek', [{ ...cloud, enabled: false }, local])
  assert.doesNotMatch(disconnected, /DeepSeek|welcome-provider-use/)
})

test('key and account connections identify the service before the existing action, without a second prompt', async () => {
  const provider = { id: 'openrouter', label: 'OpenRouter', auth: 'api-key' }
  for (const form of ['KeyForm', 'SignIn']) {
    const markup = await draw('src/ajustes/Modelo.tsx', form, 'app', 'desktop', {}, { provider, label: 'OpenRouter' })
    const notice = t('ajustes.alConectarIA', { name: provider.label })
    assert.ok(markup.includes(notice))
    assert.match(markup, /<p class="provider-use" id="([^"]+)">[^<]+<\/p>.*<button [^>]*aria-describedby="\1"/)
    assert.doesNotMatch(markup, /<dialog|type="checkbox"/)
  }
})

test('on a Faro Server base Ajustes shows no browser sessions, no codes and no Mac calendar; the Mac app shows them', async () => {
  for (const host of ['app', 'server'] as const) {
    const shown = host === 'app'
    const cofre = await draw('src/ajustes/Cofre.tsx', 'Cofre', host)
    assert.equal(cofre.includes(t('ajustes.sesiones')), shown, `${host}: browser sessions`)
    assert.equal(cofre.includes(t('ajustes.codigosDeVerificacion')), shown, `${host}: verification codes`)
    assert.ok(cofre.includes(t('ajustes.guardado')), `${host}: what is saved in the Cofre stays`)
    const conexiones = await draw('src/ajustes/Conexiones.tsx', 'Conexiones', host)
    assert.equal(conexiones.includes(t('conexiones.calendarioMac')), shown, `${host}: the Mac's calendar`)
  }
})

/** The HTML says the base's words and not the Mac's (or the other way round): `[mac, base]` for each text. */
function names(page: string, host: 'app' | 'server', pairs: (readonly [string, string])[], what: string) {
  for (const [mac, base] of pairs) {
    const [said, not] = host === 'server' ? [base, mac] : [mac, base]
    assert.ok(page.includes(said), `${what}, ${host}: «${said}»`)
    assert.ok(!page.includes(not), `${what}, ${host}: not «${not}»`)
  }
}
const said = (key: Key, params?: Record<string, string>) => t(key, params)

test('on a Faro Server base the screens say «tu base» (or «este equipo» at the base itself) where the Mac app says the Mac, whose words stay', async () => {
  const local = { id: 'local', label: 'Modelo local', configured: true, enabled: true }
  const main = { id: 'agt_1', role: 'main', name: 'Faro', provider: 'local', model: 'llama-3' }
  for (const host of ['app', 'server'] as const) {
    // Modelo de IA, on a phone: where a local model runs, what it is, while they are looked for; and her memory.
    const modelo = await draw('src/ajustes/Modelo.tsx', 'Modelo', host, 'mobile', { providers: [local], agents: [main] })
    names(modelo, host, [
      [said('ajustes.enEstaMac'), said('ajustes.enTuBase')],
      [said('ajustes.localQue'), said('ajustes.localCorreEnTuBase')],
      [said('ajustes.buscandoLocal'), said('ajustes.buscandoModelosEnTuBase')],
      [said('ajustes.dondeLocal', { server: 'Modelo local' }), said('ajustes.dondeBase', { server: 'Modelo local' })],
      [said('ajustes.significadoEnTuMac'), said('ajustes.buscarPorSignificadoEnTuBase')],
    ], 'Modelo de IA')
    // …and, once read with nothing running there, how to start one.
    assert.match(readFileSync(new URL('../src/ajustes/Modelo.tsx', import.meta.url), 'utf8'), /\{t\(server \? 'ajustes\.abreOllamaEnTuBase' : 'ajustes\.sinLocalComo'\)\}/)
    // Dictation, once read where it can run: its name and what it does.
    const installed = { status: { name: 'Parakeet', bytes: 670_000_000, supported: true, installed: true }, set() {} }
    const dictado = await draw('src/ajustes/Dictado.tsx', 'Dictado', host, 'mobile', {}, { dictation: installed })
    const its = { model: 'Parakeet', size: '670 MB' }
    names(dictado, host, [[said('ajustes.dictadoEnTuMac'), said('ajustes.dictadoEnTuBase')], [said('ajustes.dictadoQue', its), said('ajustes.dictadoSeTranscribeEnTuBase', its)]], 'Dictado')
    // …and while it is read, a line waits for it on the Mac app only.
    const reading = await draw('src/ajustes/Dictado.tsx', 'Dictado', host, 'mobile', {}, { dictation: { status: undefined, set() {} } })
    assert.equal(reading.includes(said('ajustes.dictadoEnTuMac')), host === 'app', `Dictado while it is read, ${host}`)
    if (host === 'server') assert.equal(reading, '')
    // Conexiones, on a phone: what is not done there.
    const conexiones = await draw('src/ajustes/Conexiones.tsx', 'Conexiones', host, 'mobile')
    names(conexiones, host, [[said('conexiones.desdeLaMac'), said('conexiones.noSeHaceDesdeUnMovil')]], 'Conexiones')
  }
  // The first page of Ajustes on a phone: how it reaches the base (views/Ajustes.tsx, by the store's host).
  assert.match(readFileSync(new URL('../src/views/Ajustes.tsx', import.meta.url), 'utf8'), /state=\{platform === 'mobile' \? t\(server \? 'ajustes\.comoLlegaATuBase' : 'ajustes\.estaConexionQue'\)/)
  // The pairing code, at the base itself: the Mac app's window, or Base Faro (where the node is this computer). Its
  // lock-screen helpers bring the real api/platform.ts, which reads the page's window and address when it loads.
  const scope = globalThis as { window?: unknown; location?: unknown }
  const before = { window: scope.window, location: scope.location }
  scope.location = { search: '', hash: '', href: 'http://127.0.0.1/' }
  scope.window = { location: scope.location }
  try {
    for (const [host, on] of [['app', 'desktop'], ['server', 'linux']] as const) {
      const noAddress = await draw('src/ajustes/Iphone.tsx', 'PairCode', host, on, { network: { state: 'running' } }, { onPaired() {} })
      names(noAddress, host, [[said('ajustes.sinDireccion'), said('ajustes.noSeLaDireccionDeEsteEquipo')]], 'PairCode without an address')
      const toApprove = await draw('src/ajustes/Iphone.tsx', 'PairCode', host, on, { network: { state: 'needs_machine_auth' } }, { onPaired() {} })
      names(toApprove, host, [[said('ajustes.redSinAprobar'), said('ajustes.faltaAprobarEsteEquipo')]], 'PairCode to approve')
    }
  } finally {
    Object.assign(scope, before)
  }
})

// ── The real store: what /api/state says ──────────────────────────────────────────────────────────────────────────

interface Store {
  attachClient(c: unknown): void
  detachClient(): void
  refreshState(): Promise<void>
  getState(): { host: string }
}

/** The least page in node: what the store touches as it loads and as it reads the state. */
function page() {
  const kept = new Map<string, string>()
  const storage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, String(v)),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
    key: (i: number) => [...kept.keys()][i] ?? null,
    get length() {
      return kept.size
    },
  }
  const window = new EventTarget()
  const location = { search: '', hash: '', href: 'http://127.0.0.1/' }
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true, writable: true })
  Object.assign(window, { location, localStorage: storage }, frames)
  Object.assign(globalThis, { window, location }, frames)
}

async function store(): Promise<Store> {
  const out = await build({
    stdin: { contents: "export { attachClient, detachClient, refreshState, getState } from '../src/api/store.ts'", resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts' },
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
  const module = { exports: {} as Store }
  new Function('require', 'module', 'exports', out.outputFiles[0]!.text)(createRequire(new URL('../package.json', import.meta.url)), module, module.exports)
  return module.exports
}

/** A made-up server: its state, with or without who runs it. */
const client = (state: Record<string, unknown>) => ({
  onUnauthorized: undefined as unknown,
  get: async (path: string) => (path === '/api/state' ? { agents: [], approvals: [], running: [], ...state } : null),
  post: async () => ({}),
  put: async () => ({}),
  patch: async () => ({}),
  del: async () => ({}),
  signed: async () => ({}),
  waitForReady: async () => true,
  on: () => () => {},
  onStatus: (listener: (s: string) => void) => (listener('online'), () => {}),
  connect() {},
  close() {},
  send() {},
  watch() {},
  watchComputer() {},
  wake() {},
  holdMedia: async () => '',
  releaseMedia() {},
  mediaBlob: () => undefined,
})

test('the app keeps who runs the base as the server says it: the Mac app unless it says Faro Server', async () => {
  page()
  const way = await store()
  assert.equal(way.getState().host, 'app', 'before anything is read')
  for (const [said, kept] of [[{ host: 'server' }, 'server'], [{ host: 'app' }, 'app'], [{}, 'app'], [{ host: 'otra' }, 'app']] as const) {
    way.attachClient(client(said))
    await way.refreshState()
    assert.equal(way.getState().host, kept, JSON.stringify(said))
    way.detachClient()
  }
})
