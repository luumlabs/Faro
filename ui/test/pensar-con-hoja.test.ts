import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createElement, type Context, type ReactElement, type ReactNode } from 'react'
import type { Link } from '../src/api/link.ts'
import { t as text } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * What Faro thinks with and how much, from the field she writes in (chat/ThinkWith.tsx), in a page, over the real
 * store and a Mac the test holds:
 *  - the button beside the microphone shows the model in use and its bars; a tap opens the sheet, drawn outside the
 *    composer's form, with the focus inside;
 *  - choosing a model changes Faro's model once, closes the sheet and gives the focus back to the button; a model of
 *    a program on the Mac is chosen through that program;
 *  - a tap on a bar sets how much it thinks and the sheet stays;
 *  - while the link to her base is not confirmed nothing can be chosen (the places can still be looked at), and out
 *    of reach the sheet says so;
 *  - Esc and a tap outside close it; Esc with words in the filter empties the filter first;
 *  - what her base refuses is said in the sheet, which stays;
 *  - the button learns by itself what a cloud model can think when its id says nothing: once, and only on a
 *    confirmed link;
 *  - the composer opens the model sheet and closes it when the chat leaves the foreground;
 *  - one change at a time, whichever sheet asked: one she closes with its change on its way leaves the next sheet
 *    waiting, what comes back closes only the sheet that asked, and a change that fails with its sheet gone is said
 *    over the field; what a sheet said of a failure goes when another model is in use;
 *  - the focus goes back to the button in its place when the one that opened the sheet has left the page;
 *  - what is remembered of her base is never an older answer over a newer one;
 *  - the arrow keys move among the models, the levels and the places, and choose nothing.
 * Invented models and services only.
 */

const NOT_LIVE: Link[] = ['settling', 'slow', 'away']
const provider = (id: string, label: string, over: Record<string, unknown> = {}) => ({ id, label, auth: 'api-key', experimental: false, configured: true, enabled: true, ...over })
const PROVIDERS = [provider('local', 'Modelo local', { auth: 'none' }), provider('deepseek', 'DeepSeek'), provider('venice', 'Venice'), provider('openrouter', 'OpenRouter')]
const MANY = Array.from({ length: 14 }, (_, i) => ({ id: `acme/ejemplo-${String(i + 1).padStart(2, '0')}`, label: `Ejemplo ${i + 1}` }))
const FARO = { id: 'agt_faro', name: 'Faro', role: 'main', glyph: '', color: '', tagline: '', persona: '', provider: 'deepseek', model: 'deepseek-flash', reasoning: 'auto', tools: [], notes: '' }

/** The Mac, as this page sees it: what it was asked, and how it answers. */
const mac = {
  calls: [] as { method: string; path: string; body: any }[],
  agent: { ...FARO } as Record<string, unknown>,
  catalog: { servers: [] as { id: string; label: string; models: string[] }[], configuredServer: null as string | null },
  lists: {} as Record<string, unknown[]>,
  /** Set: the next change is refused, with these words. */
  refuse: '',
  /** Which requests the test holds, and those it is holding: each is answered when let go, or fails with the words given. */
  holds: null as null | ((method: string, path: string) => boolean),
  held: [] as { method: string; path: string; go: () => void; fail: (why: string) => void }[],
  /** What the page asked of it, as it asked (a held request is here before it is answered). */
  asked: [] as [string, string][],
  /** Who hears what it says by itself (`providers.updated`…). */
  hearing: new Set<(e: unknown) => void>(),
  tell(e: unknown) {
    for (const hear of [...mac.hearing]) hear(e)
  },
  async ask(method: string, path: string, body: unknown) {
    mac.asked.push([method, path])
    if (mac.holds?.(method, path)) await new Promise<void>((go, fail) => mac.held.push({ method, path, go, fail: (why) => fail(new Error(why)) }))
    return mac.route(method, path, body)
  },
  reset(agent: Record<string, unknown> = {}) {
    mac.calls.length = 0
    mac.asked.length = 0
    mac.holds = null
    mac.held.length = 0
    mac.hearing.clear()
    mac.agent = { ...FARO, ...agent }
    mac.catalog = { servers: [{ id: 'splash', label: 'Splash', models: ['acme/Ejemplo-7B-GGUF:Q4_K_M', 'acme/Nube-Pequena-3B-GGUF:Q8_0'] }], configuredServer: null }
    mac.lists = {
      deepseek: [{ id: 'deepseek-flash', label: 'DeepSeek Flash' }, { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' }],
      venice: [{ id: 'ejemplo-grande', label: 'Ejemplo Grande', reasoningLevels: ['low', 'medium', 'high'] }],
      openrouter: MANY,
    }
    mac.refuse = ''
  },
  route(method: string, path: string, body: any) {
    mac.calls.push({ method, path, body })
    if (method === 'GET' && path === '/api/state') return { approvals: [], running: [], agents: [mac.agent], providers: PROVIDERS }
    if (method === 'GET' && path === '/api/providers') return PROVIDERS
    if (method === 'GET' && path === '/api/providers/local/catalog') return structuredClone(mac.catalog)
    const list = method === 'GET' ? /^\/api\/providers\/([^/]+)\/models$/.exec(path) : null
    if (list) return mac.lists[list[1]!] ?? []
    if (method === 'PATCH' && path === `/api/agents/${FARO.id}`) {
      if (mac.refuse) throw new Error(mac.refuse)
      return (mac.agent = { ...mac.agent, ...body })
    }
    if (method === 'POST' && path === '/api/providers/local/select') {
      mac.catalog.configuredServer = body.server
      return (mac.agent = { ...mac.agent, provider: 'local', model: body.model })
    }
    return method === 'GET' ? null : {}
  },
  /** What was asked of it that changes something. */
  changes: () => mac.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path, c.body]),
  reads: (path: string) => mac.calls.filter((c) => c.method === 'GET' && c.path === path).length,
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
  Modelo: () => ReactElement
  LinkContext: Context<{ link: Link }>
  ViewActiveContext: Context<boolean>
  ThinkChip: (p: { compact?: boolean }) => ReactElement | null
  ThinkSheetHost: (p: { say?: (sentence: string) => void }) => ReactElement | null
  attachClient: (c: unknown) => void
  setState: (p: unknown) => void
}

/** The switcher as the app runs it, bundled whole with the link's context and the store: one copy of each. */
async function bundle(): Promise<View> {
  const out = await build({
    stdin: {
      contents:
        "export { Modelo } from '../src/ajustes/Modelo.tsx'; export { LinkContext } from '../src/api/link.ts'; export { ViewActiveContext } from '../src/art/sky-motion.ts'; export { ThinkChip, ThinkSheetHost } from '../src/chat/ThinkWith.tsx'; export { attachClient, setState } from '../src/api/store.ts'",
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

// The switcher first, while node has no page (its language stays Spanish), then the page, then react-dom.
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} }, location: { search: '', hash: '', href: 'http://127.0.0.1/' } })
const view = await bundle()
const dom = installDom()
withFields(dom)
withWindowAsks(dom)
// A wide window: the sheet opens beside the button that asked. An element knows whether it is still in the page.
Object.assign(dom.window, { location: (globalThis as { location: unknown }).location, localStorage: storage, innerWidth: 1200, innerHeight: 800 })
Object.defineProperty(FakeElement.prototype, 'isConnected', {
  configurable: true,
  get(this: FakeElement) {
    return dom.document.documentElement.contains(this)
  },
})
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

/** A page that has just opened on her base: nothing remembered of it yet. The socket is up unless a test brings it down. */
async function fresh(agent: Record<string, unknown> = {}, target = view) {
  mac.reset(agent)
  const hears: ((s: string) => void)[] = []
  target.attachClient({
    onUnauthorized: undefined as unknown,
    get: async (path: string) => mac.ask('GET', path, undefined),
    post: async (path: string, body: unknown = {}) => mac.ask('POST', path, body),
    put: async (path: string, body: unknown) => mac.ask('PUT', path, body),
    patch: async (path: string, body: unknown) => mac.ask('PATCH', path, body),
    del: async (path: string) => mac.ask('DELETE', path, undefined),
    signed: async (method: string, path: string, body: unknown) => mac.ask(method, path, body),
    waitForReady: async () => true,
    on: (hear: (e: unknown) => void) => {
      mac.hearing.add(hear)
      return () => void mac.hearing.delete(hear)
    },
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
  })
  target.setState({ agents: [mac.agent], providers: PROVIDERS })
  await settle(20)
  mac.calls.length = 0
  mac.asked.length = 0
  return {
    socket: async (status: 'online' | 'offline') => {
      for (const hear of hears) hear(status)
      await settle(40)
    },
  }
}

const fire = (el: FakeElement, type: string, init: Record<string, unknown> = {}) => el.dispatchEvent(new FakeEvent(type, { bubbles: true, cancelable: true, ...init }))
const click = async (el: FakeElement | null | undefined, wait = 60) => {
  assert.ok(el, 'something to tap')
  fire(el, 'click')
  await settle(wait)
}
const words = (el: FakeElement | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const off = (el: FakeElement | undefined | null) => !!el && el.hasAttribute('disabled')
const checked = (el: FakeElement | undefined | null) => el?.getAttribute('aria-checked') === 'true'
/** Where the focus is, in words (never an element in an assertion: a mismatch would print two whole pages). */
const focused = () => {
  const el = dom.document.activeElement
  return `${el.tagName.toLowerCase()}${el.className ? '.' + el.className.split(/\s+/)[0] : ''} ${words(el).slice(0, 40)}`.trim()
}
const named = (el: FakeElement | null | undefined) => (el ? `${el.tagName.toLowerCase()}${el.className ? '.' + el.className.split(/\s+/)[0] : ''} ${words(el).slice(0, 40)}`.trim() : 'nothing')

/** What is on the page. */
const page = {
  chip: () => dom.document.querySelector('.think-chip'),
  sheet: () => dom.document.body.querySelector('.think-sheet'),
  open: () => !!dom.document.body.querySelector('.think-sheet'),
  tabs: () => page.sheet()?.querySelectorAll('.think-place') ?? [],
  tab: (label: string) => page.tabs().find((b) => words(b) === label),
  models: () => page.sheet()?.querySelectorAll('.think-model') ?? [],
  /** A model's row by its name (its first line: a model on the Mac has a second one, in small print). */
  name: (row: FakeElement) => words(row.querySelector('.think-model-what')?.children[0]),
  model: (label: string) => page.models().find((b) => page.name(b) === label),
  steps: () => page.sheet()?.querySelectorAll('.think-step') ?? [],
  step: (label: string) => page.steps().find((b) => b.getAttribute('aria-label') === label),
  auto: () => page.sheet()?.querySelector('.think-auto'),
  /** The lines the sheet says, each with what makes a screen reader say it. */
  said: () => (page.sheet()?.querySelectorAll('.think-say') ?? []).map((p) => [words(p), p.getAttribute('role')]),
  /** How many of the button's three bars are inked. */
  bars: () => (page.chip()?.querySelector('.think-bars') ? page.chip()!.querySelectorAll('rect').filter((r) => r.getAttribute('class') === 'on').length : null),
}

/**
 * The button in a composer's form, with the host of the sheet beside the form; `draw` changes the link or the place
 * in front, or has Faro at work (`working`: on the phone «Detener» takes the button's place). `said`: what the host
 * said over the field.
 */
async function mount(t: TestContext, link: Link = 'live', extra?: ReactNode, target = view) {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  const said: string[] = []
  const say = (sentence: string) => void said.push(sentence)
  const draw = (l: Link, active = true, working = false) =>
    flushSync(() =>
      root.render(
        createElement(
          target.LinkContext.Provider,
          { value: { link: l } },
          createElement(
            target.ViewActiveContext.Provider,
            { value: active },
            createElement(
              'div',
              { className: 'composer-in' },
              createElement(target.ThinkSheetHost, { say }),
              createElement(
                'form',
                { className: 'composer' },
                createElement('textarea', { className: 'composer-field' }),
                createElement(
                  'div',
                  { className: 'composer-go' },
                  working ? createElement('button', { key: 'halt', type: 'button', className: 'round halt' }, 'Detener') : createElement(target.ThinkChip, { key: 'think' }),
                  createElement('button', { key: 'mic', type: 'button', className: 'round mic' }, 'Hablar'),
                ),
              ),
              extra,
            ),
          ),
        ),
      ),
    )
  draw(link)
  await settle(40)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  return {
    host,
    said,
    draw: async (l: Link, active = true, working = false) => {
      draw(l, active, working)
      await settle(40)
    },
  }
}

test('the button shows the model in use and its bars; a tap opens the sheet outside the form, with the focus inside it', async (t) => {
  await fresh({ reasoning: 'max' })
  await mount(t)
  const chip = page.chip()!
  // Before any list is read the model goes by its id; its levels are known from the id alone.
  assert.equal(words(chip.querySelector('.think-chip-name')), 'deepseek-flash')
  assert.equal(chip.getAttribute('aria-label'), text('chat.piensoConCuanto', { model: 'deepseek-flash', level: text('ajustes.esfuerzoMaximo') }))
  assert.equal(page.bars(), 3)
  assert.equal(chip.getAttribute('type'), 'button', 'it never sends her message')
  assert.equal(chip.getAttribute('aria-expanded'), 'false')
  assert.equal(page.open(), false)
  assert.equal(mac.calls.length, 0, 'a model whose id says what it can think asks her base nothing')

  chip.box = { left: 900, top: 700, width: 150, height: 40 }
  await click(chip)
  const sheet = page.sheet()!
  assert.ok(sheet, 'the sheet is open')
  assert.equal(sheet.getAttribute('role'), 'dialog')
  assert.equal(sheet.getAttribute('aria-label'), text('chat.conQuePienso'))
  assert.ok(sheet.closest('form') === null, 'outside the form: nothing in it can send her message')
  assert.ok(sheet.closest('.sheet-layer')?.parentNode === dom.document.body, 'on the page itself, over everything')
  assert.equal(page.chip()!.getAttribute('aria-expanded'), 'true')
  // On a wide window it hangs over the button that opened it, by its right edge.
  assert.deepEqual([sheet.style.right, sheet.style.bottom], ['150px', '110px'])
  // The places she can think with right now, the one in use first and open.
  assert.deepEqual(page.tabs().map((b) => [words(b), b.getAttribute('aria-selected')]), [['DeepSeek', 'true'], ['Splash', 'false'], ['Venice', 'false'], ['OpenRouter', 'false']])
  assert.deepEqual(page.models().map((b) => [page.name(b), checked(b)]), [['DeepSeek Flash', true], ['DeepSeek Reasoner', false]])
  // The first time its models are still being read: the focus waits on the sheet itself.
  assert.equal(focused(), named(sheet), 'the focus is inside the sheet')
  assert.equal(words(sheet.querySelector('.think-now')), 'DeepSeek Flash', 'once its list is read, the name its service gives it')
  assert.equal(words(page.chip()!.querySelector('.think-chip-name')), 'DeepSeek Flash')
  assert.equal(words(sheet.querySelector('.think-where')), text('ajustes.dondeNube', { label: 'DeepSeek' }))
  assert.deepEqual([mac.reads('/api/providers/local/catalog'), mac.reads('/api/providers/deepseek/models')], [1, 1])
  assert.deepEqual(mac.changes(), [], 'opening changes nothing')
})

test('choosing a model changes Faro’s model once, closes the sheet and gives the focus back to the button', async (t) => {
  await fresh()
  await mount(t)
  await click(page.chip())
  // The one already in use: nothing to do.
  await click(page.model('DeepSeek Flash'))
  assert.deepEqual(mac.changes(), [])
  assert.ok(page.sheet(), 'still open')

  await click(page.model('DeepSeek Reasoner'))
  assert.deepEqual(mac.changes(), [['PATCH', '/api/agents/agt_faro', { provider: 'deepseek', model: 'deepseek-reasoner' }]])
  assert.equal(page.open(), false, 'chosen: the sheet closes')
  assert.equal(focused(), named(page.chip()), 'and the focus goes back to the button')
  assert.equal(words(page.chip()!.querySelector('.think-chip-name')), 'DeepSeek Reasoner')
  assert.equal(page.bars(), null, 'this one gives no choice of effort: no bars')

  // A model of a program on the Mac is chosen through that program.
  mac.calls.length = 0
  await click(page.chip())
  await click(page.tab('Splash'))
  assert.equal(words(page.sheet()!.querySelector('.think-where')), text('ajustes.dondeLocal', { server: 'Splash' }))
  assert.deepEqual(page.models().map((b) => [page.name(b), checked(b)]), [['Ejemplo 7B', false], ['Nube Pequena 3B', false]])
  assert.deepEqual(mac.changes(), [], 'looking at another place changes nothing')
  await click(page.model('Nube Pequena 3B'))
  assert.deepEqual(mac.changes(), [['POST', '/api/providers/local/select', { server: 'splash', model: 'acme/Nube-Pequena-3B-GGUF:Q8_0' }]])
  assert.equal(page.open(), false)
  assert.equal(words(page.chip()!.querySelector('.think-chip-name')), 'Nube Pequena 3B')

  // Opened again: the Mac's program is the place in use at once, with its model lit and the focus on it.
  await click(page.chip(), 0)
  assert.equal(page.tab('Splash')?.getAttribute('aria-selected'), 'true')
  assert.ok(checked(page.model('Nube Pequena 3B')))
  assert.equal(focused(), named(page.model('Nube Pequena 3B')), 'what is remembered is there at once: the focus starts on the model in use')
})

test('a tap on a bar sets how much it thinks and the sheet stays; «Auto» gives the choice back to Faro', async (t) => {
  await fresh()
  await mount(t)
  await click(page.chip())
  const level = (key: 'esfuerzoNada' | 'esfuerzoPoco' | 'esfuerzoMucho' | 'esfuerzoMaximo') => text(`ajustes.${key}`)
  assert.deepEqual(page.steps().map((b) => b.getAttribute('aria-label')), [level('esfuerzoNada'), level('esfuerzoPoco'), level('esfuerzoMucho'), level('esfuerzoMaximo')])
  // Automatic comes to «mucho» with this model: its bars are inked up to there, and «Auto» is the one chosen.
  assert.ok(checked(page.auto()))
  assert.deepEqual(page.steps().map((b) => [b.className.includes('lit'), checked(b)]), [[true, false], [true, false], [true, false], [false, false]])
  assert.equal(words(page.sheet()!.querySelector('.think-word')), text('ajustes.esfuerzoAuto', { level: level('esfuerzoMucho').toLowerCase() }))
  assert.equal(page.bars(), 2)

  await click(page.step(level('esfuerzoMaximo')))
  assert.deepEqual(mac.changes(), [['PATCH', '/api/agents/agt_faro', { reasoning: 'max' }]])
  assert.ok(page.sheet(), 'the sheet stays: she may try another level')
  assert.ok(checked(page.step(level('esfuerzoMaximo'))) && !checked(page.auto()))
  assert.deepEqual(page.steps().map((b) => b.className.includes('lit')), [true, true, true, true])
  assert.equal(words(page.sheet()!.querySelector('.think-word')), level('esfuerzoMaximo'))
  assert.equal(page.bars(), 3, 'and the button says it too')

  // The level already chosen: nothing to ask.
  await click(page.step(level('esfuerzoMaximo')))
  assert.equal(mac.changes().length, 1)
  await click(page.step(level('esfuerzoNada')))
  assert.deepEqual(page.steps().map((b) => b.className.includes('lit')), [true, false, false, false])
  assert.equal(page.bars(), 0)
  await click(page.auto())
  assert.deepEqual(mac.changes().map((c) => c[2]), [{ reasoning: 'max' }, { reasoning: 'off' }, { reasoning: 'auto' }])
  assert.ok(checked(page.auto()))
})

test('while the link is not confirmed nothing can be chosen; the places can still be looked at, and out of reach the sheet says so', async (t) => {
  const base = await fresh()
  const c = await mount(t, 'settling')
  await click(page.chip())
  assert.ok(page.sheet(), 'the button opens the sheet whatever the link: it changes nothing by itself')
  for (const link of NOT_LIVE) {
    await c.draw(link)
    assert.ok(page.models().length === 2 && page.models().every(off), `the models wait (${link})`)
    assert.ok(page.steps().length === 4 && page.steps().every(off) && off(page.auto()), `the bars wait (${link})`)
    await click(page.model('DeepSeek Reasoner'))
    await click(page.steps()[3])
    assert.deepEqual(mac.changes(), [], `nothing changed while ${link}`)
    assert.deepEqual(page.said(), link === 'away' ? [[text('chat.vivoSinConexion'), null]] : [], `what it says while ${link}`)
  }
  // Looking is still hers.
  await click(page.tab('Splash'))
  assert.equal(page.tab('Splash')?.getAttribute('aria-selected'), 'true')
  assert.ok(page.models().length === 2 && page.models().every(off))

  await c.draw('live')
  assert.ok(page.models().every((b) => !off(b)) && page.sheet()!.querySelectorAll('.think-step').every((b) => !off(b)), 'live: everything answers')
  assert.deepEqual(page.said(), [])
  // Where the link is always live (the web, the Mac app) a socket that is down is said as an alert: nothing else says it.
  await base.socket('offline')
  assert.deepEqual(page.said(), [[text('chat.vivoSinConexion'), 'alert']])
  assert.ok(page.models().every(off))
  await click(page.model('Ejemplo 7B'))
  assert.deepEqual(mac.changes(), [])
})

test('on a Faro Server base the sheet names the base: where a local model runs, and that it is out of reach', async (t) => {
  const base = await fresh()
  // Who runs the base, as /api/state says it (the store's host).
  view.setState({ host: 'server' })
  try {
    const c = await mount(t, 'away')
    await click(page.chip())
    assert.deepEqual(page.said(), [[text('chat.sinConexionConTuBase'), null]])
    await c.draw('live')
    await click(page.tab('Splash'))
    assert.equal(words(page.sheet()!.querySelector('.think-where')), text('ajustes.dondeBase', { server: 'Splash' }))
    await base.socket('offline')
    assert.deepEqual(page.said(), [[text('chat.sinConexionConTuBase'), 'alert']])
    // While the places on the base are looked for, it says where.
    assert.match(readFileSync(new URL('../src/chat/ThinkWith.tsx', import.meta.url), 'utf8'), /\{looking \? t\(server \? 'ajustes\.buscandoModelosEnTuBase' : 'ajustes\.buscandoLocal'\) : t\('chat\.piensoSinNada'\)\}/)
  } finally {
    view.setState({ host: 'app' })
  }
})

test('the Linux window lists the host models in Settings and can select one in the chat', async (t) => {
  Object.defineProperty(window, 'faroLinux', { value: {}, configurable: true })
  const linux = await bundle().finally(() => Reflect.deleteProperty(window, 'faroLinux'))
  await fresh({}, linux)
  linux.setState({ host: 'server' })
  await mount(t, 'live', createElement(linux.Modelo), linux)
  assert.equal(words(dom.document.body.querySelector('.aj-local .aj-line-what')), 'Splash')
  await click(page.chip())
  await click(page.tab('Splash'))
  await click(page.model('Ejemplo 7B'))
  assert.deepEqual(mac.changes(), [['POST', '/api/providers/local/select', { server: 'splash', model: 'acme/Ejemplo-7B-GGUF:Q4_K_M' }]])
})

test('Esc and a tap outside close it; Esc with words in the filter empties the filter first', async (t) => {
  await fresh({ provider: 'openrouter', model: 'acme/ejemplo-04' })
  await mount(t)
  await click(page.chip())
  // More than a dozen models: a filter, and the one in use first.
  const filter = () => page.sheet()!.querySelector('.think-filter')!
  assert.ok(filter(), 'a filter for a long list')
  assert.equal(page.models().length, 14)
  assert.ok(checked(page.models()[0]) && page.name(page.models()[0]!) === 'Ejemplo 4')
  typeInto(filter(), 'ejemplo 1')
  await settle()
  assert.deepEqual(page.models().map((b) => page.name(b)), ['Ejemplo 1', 'Ejemplo 10', 'Ejemplo 11', 'Ejemplo 12', 'Ejemplo 13', 'Ejemplo 14'])
  typeInto(filter(), 'nada que se llame así')
  await settle()
  assert.equal(words(page.sheet()!.querySelector('.think-quiet')), text('ajustes.ningunModelo'))

  const esc = (on: FakeElement) => {
    const e = new FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    on.dispatchEvent(e)
    return e
  }
  esc(filter())
  await settle()
  assert.ok(page.sheet(), 'Esc with words in the filter: the sheet stays')
  assert.equal(valueOf(filter()), '', 'and the filter is emptied')
  assert.equal(page.models().length, 14)
  const closing = esc(filter())
  await settle()
  assert.equal(page.open(), false, 'Esc again closes the sheet')
  assert.ok(closing.defaultPrevented && closing.stopped, 'and nothing behind it hears that Esc')
  assert.equal(focused(), named(page.chip()))

  await click(page.chip())
  await click(dom.document.body.querySelector('.sheet-veil'))
  assert.equal(page.open(), false, 'a tap outside closes it')
  await click(page.chip())
  await click(page.sheet()!.querySelector('.sheet-close'))
  assert.equal(page.open(), false, 'and so does its ×')
  assert.deepEqual(mac.changes(), [])
})

test('what her base refuses is said in the sheet, which stays open', async (t) => {
  await fresh()
  await mount(t)
  await click(page.chip())
  mac.refuse = 'Ese modelo no está disponible ahora.'
  await click(page.model('DeepSeek Reasoner'))
  assert.ok(page.sheet(), 'the sheet stays')
  assert.deepEqual(page.said(), [['Ese modelo no está disponible ahora.', 'alert']])
  assert.ok(checked(page.model('DeepSeek Flash')), 'the model in use is still the one that was')
  assert.equal(words(page.chip()!.querySelector('.think-chip-name')), 'DeepSeek Flash')
  // Trying again clears what was said.
  mac.refuse = ''
  await click(page.model('DeepSeek Reasoner'))
  assert.equal(page.open(), false)
  assert.equal(mac.changes().length, 2)
})

test('the button learns by itself what a cloud model can think when its id says nothing: once, and only on a confirmed link', async (t) => {
  await fresh({ provider: 'venice', model: 'ejemplo-grande' })
  const c = await mount(t, 'settling')
  assert.equal(page.bars(), null, 'its id says nothing: no bars yet')
  await settle(1700)
  assert.equal(mac.calls.length, 0, 'nothing is asked while the link is not confirmed')
  await c.draw('live')
  await settle(300)
  assert.equal(mac.calls.length, 0, 'nor at once: the chat is left alone for a moment')
  await settle(1500)
  assert.deepEqual(mac.calls.map((call) => [call.method, call.path]), [['GET', '/api/providers/venice/models']])
  assert.equal(page.bars(), 2, 'three levels, and automatic comes to the middle one: two bars')
  assert.equal(words(page.chip()!.querySelector('.think-chip-name')), 'Ejemplo Grande')
  await c.draw('settling')
  await c.draw('live')
  await settle(1700)
  assert.equal(mac.reads('/api/providers/venice/models'), 1, 'once: what was read is remembered')
})

test('a model of hers: how much it thinks is what its own program says, and the page tells her what it cannot do', async (t) => {
  const CASA = 'acme/Ejemplo-7B-GGUF:Q4_K_M'
  await fresh({ provider: 'local', model: CASA })
  mac.catalog.configuredServer = 'splash'
  mac.lists.local = [{ id: 'ejemplo-corto', aliases: [CASA], localEngine: 'ollama', reasoningLevels: ['off', 'high'], tools: true, context: 64_000 }]
  const route = mac.route
  mac.route = (method, path, body) => (path === '/api/budget' ? { dailyUsd: null, monthlyUsd: null, thisMonth: { spentUsd: 0, heldUsd: 0, unknownCalls: 0, remainingUsd: null }, agents: [] } : route(method, path, body)) as any
  t.after(() => { mac.route = route })
  const c = await mount(t, 'live', createElement(view.Modelo))
  await settle(1700)
  assert.equal(page.bars(), 3, 'its switch is on: all it can think')
  await click(page.chip())
  assert.deepEqual(page.steps().map((b) => b.getAttribute('aria-label')), [text('ajustes.esfuerzoNada'), text('ajustes.esfuerzoMucho')])
  const card = () => c.host.querySelector('.aj-now')
  const lacks = () => (card()?.querySelectorAll('.aj-now-lacks') ?? []).map(words)
  assert.deepEqual(lacks(), [])
  // Nothing was paid for: there is no money on the page.
  assert.ok(!words(c.host).includes(text('ajustes.gasto')))

  // One that knows nothing of tools and reads little says it, with what would mend it, and in the lists before it is chosen.
  mac.lists.local = [{ id: CASA, localEngine: 'llamacpp', tools: false, context: 4096 }]
  mac.tell({ type: 'providers.updated' })
  await settle(60)
  assert.deepEqual(lacks(), [text('ajustes.modeloSinHerramientas'), text('ajustes.modeloPocoSitioAlAbrir')])
  for (const row of [page.models().find((m) => /Ejemplo 7B/.test(words(m))), c.host.querySelectorAll('.aj-model').find((m) => /Ejemplo 7B/.test(words(m)))]) assert.ok(words(row!).includes(text('ajustes.soloConversa')))
})

test('the composer is the only model picker, returns focus and links to connection settings', async (t) => {
  await fresh()
  const dispatched: string[] = []
  // What the app would hear on its window (a browser's own event: the fake page only notes it).
  const send = dom.window.dispatchEvent.bind(dom.window)
  dom.window.dispatchEvent = (e: FakeEvent) => (dispatched.push(e.type), true)
  t.after(() => {
    dom.window.dispatchEvent = send
  })
  await mount(t, 'live')
  const trigger = page.chip()!
  assert.ok(trigger)
  assert.equal(dom.document.querySelectorAll('.think-chip').length, 1)
  assert.equal(mac.reads('/api/model-usage'), 0)
  await click(trigger)
  assert.ok(page.sheet())
  assert.equal(dispatched.includes('faro:open-settings'), false)
  assert.ok(checked(page.model('DeepSeek Flash')))
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  await click(page.sheet()!.querySelector('.sheet-close'))
  assert.equal(focused(), named(trigger))
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')

  // Connecting another service is still Ajustes: the sheet's last line goes there.
  await click(page.chip())
  await click(page.sheet()!.querySelector('.think-more'))
  assert.equal(page.open(), false)
  assert.equal(dispatched.filter((type) => type === 'faro:open-settings').length, 1)
})

test('nothing stays open when the chat is not the place in front', async (t) => {
  await fresh()
  const c = await mount(t)
  await click(page.chip())
  assert.ok(page.sheet())
  await c.draw('live', false)
  assert.equal(page.open(), false, 'another place came to the front: the sheet is gone')
  await c.draw('live', true)
  assert.equal(page.open(), false, 'and it does not come back by itself')
  assert.equal(page.chip()!.getAttribute('aria-expanded'), 'false')
})

test('one change at a time, whichever sheet asked: a sheet closed with its change on its way leaves the next one waiting, and only the sheet that asked is closed', async (t) => {
  await fresh()
  const c = await mount(t)
  const changes = () => mac.asked.filter(([method]) => method !== 'GET')
  await click(page.chip())
  // Her base is slow to answer: the change is on its way.
  mac.holds = (method) => method === 'PATCH'
  // Pressed twice in one breath (before the page has drawn that it is busy): it goes once.
  fire(page.model('DeepSeek Reasoner')!, 'click')
  await click(page.model('DeepSeek Reasoner'))
  assert.equal(changes().length, 1)
  assert.ok(page.sheet() && page.models().every(off) && page.steps().every(off) && off(page.auto()), 'meanwhile nothing else can be chosen')
  // She closes the sheet and opens it again: the change that is on its way is still the only one.
  await click(dom.document.body.querySelector('.sheet-veil'))
  assert.equal(page.open(), false)
  await click(page.chip())
  assert.ok(page.models().length === 2 && page.models().every(off), 'the new sheet waits for it: its models…')
  assert.ok(page.steps().every(off) && off(page.auto()), '…and its levels')
  await click(page.model('DeepSeek Reasoner'))
  await click(page.model('DeepSeek Flash'))
  await click(page.steps()[3])
  await click(page.tab('Venice'))
  assert.equal(words(page.sheet()!.querySelector('.think-where')), text('ajustes.alElegirIA', { label: 'Venice' }))
  assert.equal(page.sheet()!.querySelector('.think-list')?.getAttribute('aria-describedby'), 'think-location')
  await click(page.model('Ejemplo Grande'))
  assert.deepEqual(changes(), [['PATCH', '/api/agents/agt_faro']], 'nothing was sent twice, and nothing else went')
  // It arrives: the model in use is the one she chose, and this sheet (which did not ask for it) stays open.
  mac.held.shift()!.go()
  await settle(60)
  assert.deepEqual(mac.changes(), [['PATCH', '/api/agents/agt_faro', { provider: 'deepseek', model: 'deepseek-reasoner' }]])
  assert.ok(page.sheet(), 'the sheet that did not ask stays')
  assert.equal(words(page.chip()!.querySelector('.think-chip-name')), 'DeepSeek Reasoner')
  assert.ok(page.models().every((b) => !off(b)), 'and answers again')
  assert.deepEqual(c.said, [])

  // The same with a level: its sheet is closed while it travels, and the next one waits.
  await click(page.tab('DeepSeek'))
  await click(page.model('DeepSeek Flash'))
  mac.held.shift()!.go()
  await settle(60)
  assert.equal(page.open(), false, 'chosen in this sheet: it closes')
  await click(page.chip())
  await click(page.steps()[3])
  assert.equal(changes().length, 3)
  await click(page.sheet()!.querySelector('.sheet-close'))
  await click(page.chip())
  assert.ok(page.steps().every(off), 'a level on its way: the new sheet waits')
  mac.held.shift()!.go()
  await settle(60)
  assert.ok(page.sheet() && page.steps().every((b) => !off(b)))
  assert.ok(checked(page.steps()[3]))
})

test('a change that fails after its sheet was closed is said over the field, not in a sheet opened later; what a sheet said goes when another model is in use', async (t) => {
  await fresh()
  const c = await mount(t)
  await click(page.chip())
  mac.holds = (method) => method === 'PATCH'
  await click(page.model('DeepSeek Reasoner'))
  await click(dom.document.body.querySelector('.sheet-veil'))
  assert.equal(page.open(), false)
  // It did not go, and nobody is reading the sheet that asked.
  mac.held.shift()!.fail('Ese modelo no está disponible ahora.')
  await settle(60)
  assert.deepEqual(c.said, ['Ese modelo no está disponible ahora.'], 'said where she is: over the field')
  assert.equal(words(page.chip()!.querySelector('.think-chip-name')), 'DeepSeek Flash')
  await click(page.chip())
  assert.deepEqual(page.said(), [], 'a sheet opened later does not repeat it')
  assert.ok(page.models().every((b) => !off(b)), 'and it answers')

  // Another sheet took the place of the one that asked: it does not show the other's failure either.
  await click(page.model('DeepSeek Reasoner'))
  await click(page.sheet()!.querySelector('.sheet-close'))
  await click(page.chip())
  mac.held.shift()!.fail('Sin respuesta de tu base.')
  await settle(60)
  assert.deepEqual(c.said, ['Ese modelo no está disponible ahora.', 'Sin respuesta de tu base.'])
  assert.deepEqual(page.said(), [])
  assert.ok(page.sheet(), 'and it stays open')

  // Said in the sheet that asked, while it is open…
  mac.holds = null
  mac.refuse = 'Ese modelo no está disponible ahora.'
  await click(page.model('DeepSeek Reasoner'))
  assert.deepEqual(page.said(), [['Ese modelo no está disponible ahora.', 'alert']])
  assert.equal(c.said.length, 2, 'not over the field as well')
  // …until the model in use is another (the change did reach her base, or she changed it elsewhere).
  mac.refuse = ''
  view.setState({ agents: [{ ...mac.agent, model: 'deepseek-reasoner' }] })
  await settle(40)
  assert.ok(page.sheet())
  assert.deepEqual(page.said(), [], 'what it said was about the model before')
  assert.ok(checked(page.model('DeepSeek Reasoner')))
})

test('so does the list in Settings: why a model could not be chosen is said until the one in use is another', async (t) => {
  await fresh({ provider: 'local', model: 'acme/Ejemplo-7B-GGUF:Q4_K_M' })
  mac.catalog.configuredServer = 'splash'
  const c = await mount(t, 'live', createElement(view.Modelo))
  await settle(1700)
  const row = (name: RegExp) => c.host.querySelectorAll('.aj-model').find((m) => name.test(words(m)))
  const failed = () => c.host.querySelectorAll('.aj-fail').map(words)
  mac.holds = (method) => method === 'POST'
  await click(row(/Nube Pequena/))
  mac.held.shift()!.fail('Ese modelo ya no está en tu Mac.')
  await settle(60)
  assert.deepEqual(failed(), ['Ese modelo ya no está en tu Mac.'])
  assert.ok(checked(row(/Ejemplo 7B/)), 'it goes back to the one in use')
  // Chosen elsewhere meanwhile: what was said was about the change that did not go.
  view.setState({ agents: [{ ...mac.agent, model: 'acme/Nube-Pequena-3B-GGUF:Q8_0' }] })
  await settle(60)
  assert.ok(checked(row(/Nube Pequena/)))
  assert.deepEqual(failed(), [])
})

test('the focus goes back to the button in its place when the one that opened the sheet has left the page', async (t) => {
  await fresh()
  const c = await mount(t)
  await click(page.chip())
  assert.ok(page.sheet())
  // On the phone Faro starts working (another screen sent something): «Detener» takes the button's place.
  await c.draw('live', true, true)
  assert.equal(page.chip(), null)
  assert.ok(page.sheet(), 'the sheet is still hers to close')
  await click(page.sheet()!.querySelector('.sheet-close'))
  assert.equal(page.open(), false)
  assert.equal(focused(), 'button.round Detener', 'the button that stands where it stood: not nothing, and not the field (the keyboard would come up)')
})

test('what is remembered of her base is never an older answer over a newer one', async (t) => {
  // Two readers of one list, answered in the other order: the button's own lookup, then the sheet's.
  await fresh({ provider: 'venice', model: 'ejemplo-grande' })
  await mount(t)
  mac.holds = (method, path) => method === 'GET' && path === '/api/providers/venice/models'
  await settle(1700)
  assert.equal(mac.held.length, 1, 'the button asked what its model can think')
  await click(page.chip())
  assert.equal(mac.held.length, 2, 'and the sheet asked for the same list')
  const [first, second] = mac.held.splice(0)
  mac.lists.venice = [{ id: 'ejemplo-grande', label: 'Ejemplo Grande', reasoningLevels: ['low', 'medium', 'high'] }, { id: 'ejemplo-nuevo', label: 'Ejemplo Nuevo' }]
  second!.go()
  await settle(40)
  assert.deepEqual(page.models().map((b) => page.name(b)), ['Ejemplo Grande', 'Ejemplo Nuevo'])
  // The older question is answered last, with what her base had before.
  mac.lists.venice = [{ id: 'ejemplo-grande', label: 'Ejemplo de antes' }]
  first!.go()
  await settle(40)
  assert.deepEqual(page.models().map((b) => page.name(b)), ['Ejemplo Grande', 'Ejemplo Nuevo'], 'the newer answer stays')
  assert.equal(page.bars(), 2)
  await click(page.sheet()!.querySelector('.sheet-close'))

  // A program of the Mac appears while one of its models is being chosen: choosing does not forget it.
  await fresh()
  await click(page.chip())
  await click(page.tab('Splash'))
  mac.holds = (method) => method === 'POST'
  await click(page.model('Nube Pequena 3B'))
  mac.catalog.servers.push({ id: 'otro', label: 'Otro', models: ['acme/Ejemplo-7B-GGUF:Q4_K_M'] })
  mac.tell({ type: 'providers.updated' })
  await settle(60)
  assert.ok(page.tab('Otro'), 'read again: the new program is there')
  mac.held.shift()!.go()
  await settle(60)
  assert.equal(page.open(), false)
  // Opened again, before anything is read: what is remembered has both programs, and the one in use is Splash.
  mac.holds = (method) => method === 'GET'
  await click(page.chip(), 0)
  assert.deepEqual(page.tabs().map((b) => [words(b), b.getAttribute('aria-selected')]), [['Splash', 'true'], ['Otro', 'false'], ['DeepSeek', 'false'], ['Venice', 'false'], ['OpenRouter', 'false']])
  assert.ok(checked(page.model('Nube Pequena 3B')))
})

test('the arrow keys move among the models, the levels and the places, and choose nothing', async (t) => {
  await fresh({ provider: 'openrouter', model: 'acme/ejemplo-04' })
  await mount(t)
  await click(page.chip())
  const key = async (on: FakeElement | null | undefined, name: string) => {
    assert.ok(on, 'something that has the focus')
    const e = new FakeEvent('keydown', { key: name, bubbles: true, cancelable: true })
    on.dispatchEvent(e)
    await settle(40)
    return e
  }
  const here = () => dom.document.activeElement
  // Each group is one stop for Tab: the one in use (or its first).
  const stops = (all: FakeElement[]) => all.filter((b) => b.getAttribute('tabindex') === '0').map((b) => page.name(b) || words(b) || b.getAttribute('aria-label'))
  assert.deepEqual(stops(page.models()), ['Ejemplo 4'])
  assert.deepEqual(stops(page.tabs()), ['OpenRouter'])

  // The models: down and up, around the ends, Home and End.
  page.models()[0]!.focus()
  assert.equal(page.name(here()), 'Ejemplo 4')
  assert.ok((await key(here(), 'ArrowDown')).defaultPrevented, 'the list does not scroll under the key as well')
  assert.equal(page.name(here()), 'Ejemplo 1')
  await key(here(), 'ArrowUp')
  await key(here(), 'ArrowUp')
  assert.equal(page.name(here()), 'Ejemplo 14', 'past the first: the last')
  await key(here(), 'Home')
  assert.equal(page.name(here()), 'Ejemplo 4')
  await key(here(), 'End')
  assert.equal(page.name(here()), 'Ejemplo 14')
  assert.equal((await key(here(), 'a')).defaultPrevented, false, 'any other key is left alone')
  assert.ok(checked(page.models()[0]), 'the model in use is still the one that was')

  // The places: the arrows open the one they go to (looking changes nothing of her base).
  page.tab('OpenRouter')!.focus()
  await key(here(), 'ArrowRight')
  assert.equal(words(here()), 'Splash')
  assert.equal(page.tab('Splash')?.getAttribute('aria-selected'), 'true')
  assert.deepEqual(stops(page.tabs()), ['Splash'])
  const panel = page.sheet()!.querySelector('.think-panel')!
  assert.deepEqual([panel.getAttribute('role'), panel.getAttribute('aria-labelledby'), page.tab('Splash')!.getAttribute('aria-controls')], ['tabpanel', page.tab('Splash')!.id, panel.id])
  assert.deepEqual(stops(page.models()), ['Ejemplo 7B'], 'none of this place is in use: its first is the stop')
  await key(here(), 'ArrowLeft')
  assert.equal(page.tab('OpenRouter')?.getAttribute('aria-selected'), 'true')
  assert.deepEqual(mac.changes(), [], 'no arrow changed anything of her base')

  // The levels of a model that has them.
  await click(page.sheet()!.querySelector('.sheet-close'))
  await fresh({ reasoning: 'high' })
  await click(page.chip())
  assert.deepEqual(stops([page.auto()!, ...page.steps()]), [text('ajustes.esfuerzoMucho')])
  page.auto()!.focus()
  await key(here(), 'ArrowRight')
  assert.equal(here().getAttribute('aria-label'), text('ajustes.esfuerzoNada'))
  await key(here(), 'End')
  assert.equal(here().getAttribute('aria-label'), text('ajustes.esfuerzoMaximo'))
  await key(here(), 'ArrowRight')
  assert.equal(here(), page.auto(), 'past the last: «Auto»')
  assert.deepEqual(mac.changes(), [])
  assert.ok(checked(page.step(text('ajustes.esfuerzoMucho'))))
})
