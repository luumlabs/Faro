import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { t as text } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { load } from './support/render.ts'
import { withWindowAsks } from './support/window.ts'

/*
 * Settings answer to the finger (ajustes/parts.tsx, ajustes/doing.ts): the real page over a base that takes its time.
 * A choice shows at once and is saved behind it, nothing else on the page goes still, a text gets its tick only when
 * the base has it, and what the base refuses is said on its own line.
 */

interface Asked {
  method: string
  path: string
  body: Record<string, unknown>
  /** It lets Faro spend more: a phone signs it. */
  widens: boolean
  answer: () => Promise<void>
  refuse: (why: string) => Promise<void>
}
const base = {
  state: {} as Record<string, unknown>,
  listeners: new Set<() => void>(),
  asked: [] as Asked[],
  /** What the base says when it is read, by path; of anything else, an empty list. */
  reads: {} as Record<string, unknown>,
  set(patch: Record<string, unknown>) {
    base.state = { ...base.state, ...patch }
    base.listeners.forEach((l) => l())
  },
  /** A change on its way: it is on the base, and answered, when the test says so. */
  change(method: string, path: string, body: Record<string, unknown>, widens = false) {
    return new Promise((done, fail) => {
      base.asked.push({
        method,
        path,
        body,
        widens,
        answer: () => {
          if (path === '/api/pause') done({ paused: body.paused })
          else done({ ...(base.state.settings as object), ...body })
          return settle()
        },
        refuse: (why) => {
          fail(new Error(why))
          return settle()
        },
      })
    })
  },
}
;(globalThis as unknown as { __base: typeof base }).__base = base

const stands = {
  'api/platform.ts': `
    export const platform = 'web'
    export const haptic = async () => {}
    export const openExternal = async () => {}
    export const copyText = async () => true
    export const FaroSecure = {}, savedPairing = () => null, forgetPairing = async () => {}, mobileOS = () => 'ios'
    export const autonomySigningMessage = () => '', ruleDeleteSigningMessage = () => '', biometricError = (e) => e
  `,
  'api/store.ts': `
    import { useSyncExternalStore } from 'react'
    const B = () => globalThis.__base
    const listen = (l) => { B().listeners.add(l); return () => B().listeners.delete(l) }
    export const getState = () => B().state
    export const setState = (p) => B().set(typeof p === 'function' ? p(B().state) : p)
    export const useStore = (pick) => pick(useSyncExternalStore(listen, getState))
    export const onStateChange = (l) => listen(l), refreshProviders = async () => {}, bump = () => {}
    const client = {
      get: async (path) => B().reads[path] ?? [],
      on: () => () => {},
      signed: (method, path, body, widens) => B().change(method, path, body, widens),
      post: (path, body) => B().change('POST', path, body),
      put: (path, body) => B().change('PUT', path, body),
      patch: (path, body) => B().change('PATCH', path, body),
      del: (path) => B().change('DELETE', path, {}),
    }
    export const api = () => client
  `,
  'api/link.ts': `export const useLink = () => 'live', useLinkWays = () => undefined`,
  'api/today.ts': `export const healthHeading = () => 'ajustes.estado', reconcileHealthOverrides = (kept) => kept, splitHealthNotices = (list) => ({ visible: list, hidden: [] })`,
  'api/notices/iphone.ts': `export const checkLockScreenNow = async () => true, lockScreenHealth = async () => null`,
}

// The screen first, while node has no page (its language stays Spanish); then the page, then react-dom.
const { Ajustes } = await load<{ Ajustes: (props: { onClose: () => void; start: string }) => unknown }>('src/views/Ajustes.tsx', stands)
const { Line, Word } = await load<Record<'Line' | 'Word', never>>('src/ajustes/parts.tsx', stands)
const dom = installDom()
withFields(dom)
withWindowAsks(dom)
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const words = (el: FakeElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()
const fire = (el: FakeElement, type: string, init = {}) => flushSync(() => el.dispatchEvent(new FakeEvent(type, { bubbles: true, cancelable: true, ...init })))

async function open(t: TestContext, page: string, settings: Record<string, unknown>, reads: Record<string, unknown> = {}) {
  base.asked.length = 0
  base.reads = reads
  base.listeners.clear()
  base.state = { clientEpoch: 1, connectionEpoch: 1, host: 'app', agents: [], providers: [], running: {}, taskProgress: {}, versions: {}, browser: { connected: false }, settings }
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(createElement(Ajustes as never, { onClose() {}, start: page } as never)))
  await settle(60)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  /** The line that says `label`, and what is said right under it if it could not be done. */
  const line = (label: string) => host.querySelectorAll('.aj-line').find((el) => words(el).startsWith(label))!
  const under = (label: string) => {
    const next = line(label).nextSibling as FakeElement | null
    return next?.className === 'aj-fail' ? words(next) : ''
  }
  const field = (label: string) => line(label).querySelector('input')!
  const write = (label: string, value: string) => {
    fire(field(label), 'focusin')
    flushSync(() => typeInto(field(label), value))
    fire(field(label), 'focusout')
  }
  const ticked = (label: string) => !!line(label).querySelector('.aj-saved')
  const lever = (label: string) => line(label).querySelector('[role="switch"]')!
  const word = (label: string, option: string) => line(label).querySelectorAll('[role="radio"]').find((b) => words(b) === option)!
  const still = () => host.querySelectorAll('button').filter((b) => b.hasAttribute('disabled')).map(words)
  return { host, under, field, write, ticked, lever, word, still }
}
const on = (el: FakeElement) => el.getAttribute('aria-checked') === 'true'
const bodies = () => base.asked.map((a) => a.body)

const SHEET = readFileSync(new URL('../src/styles/ajustes.css', import.meta.url), 'utf8')
const NAME = text('ajustes.nombre')
const CITY = text('ajustes.ciudad')
const LANGUAGE = text('ajustes.idioma')
const PAUSE = text('ajustes.pausarFaro')
const VOICE = text('ajustes.contestarHablando')
const SEARCH = text('ajustes.privateSearchOnly')

test('reading Reddit with her account is on that page too: off while she searches in private, and nowhere without the Mac app', async (t) => {
  const REDDIT = text('ajustes.leerReddit')
  const page = await open(t, 'trabajo', { autonomy: 'auto', paused: false, privateSearchOnly: true, readsReddit: true, voiceAutoSpeak: false })
  assert.ok(page.lever(REDDIT).hasAttribute('disabled'))
  flushSync(() => base.set({ settings: { ...(base.state.settings as object), privateSearchOnly: false } }))
  assert.equal(page.lever(REDDIT).hasAttribute('disabled'), false)
  fire(page.lever(REDDIT), 'click')
  await settle()
  assert.deepEqual(bodies(), [{ readsReddit: false }])
  await base.asked[0]!.answer()
  flushSync(() => base.set({ host: 'server' }))
  assert.doesNotMatch(words(page.host), new RegExp(REDDIT))
})

test('what Faro may ask when it searches by itself is there to choose only with a model of her own', async (t) => {
  const OWN = text('ajustes.buscarPorMiCuenta')
  const page = await open(t, 'trabajo', { autonomy: 'auto', paused: false, privateSearchOnly: true, ownSearch: false, voiceAutoSpeak: false })
  assert.doesNotMatch(words(page.host), new RegExp(OWN))
  flushSync(() => base.set({ agents: [{ id: 'agt_1', role: 'main', provider: 'local' }] }))
  assert.ok(page.lever(OWN).hasAttribute('disabled'), 'she searches in private: there is one index for everything')
  flushSync(() => base.set({ settings: { ...(base.state.settings as object), privateSearchOnly: false } }))
  fire(page.lever(OWN), 'click')
  await settle()
  assert.deepEqual(bodies(), [{ ownSearch: true }])
  await base.asked[0]!.answer()
  assert.equal(on(page.lever(OWN)), true)
  // Another provider may have its server on this computer too.
  const custom = (baseUrl: string) => flushSync(() => base.set({ agents: [{ id: 'agt_1', role: 'main', provider: 'propio' }], providers: [{ id: 'propio', baseUrl }] }))
  custom('https://api.example/v1')
  assert.doesNotMatch(words(page.host), new RegExp(OWN))
  custom('http://127.0.0.1:8080/v1')
  assert.ok(page.lever(OWN))
})

test('two texts written one after the other are both saved, and each gets its tick when the base has it', async (t) => {
  const page = await open(t, 'tu', { language: 'es', userName: 'Vera', userCity: 'Lugo' })
  page.write(NAME, 'Vera Lis')
  page.write(CITY, 'Vigo')
  await settle()
  assert.deepEqual([page.ticked(NAME), page.ticked(CITY)], [false, false], 'no tick before the base answers')
  assert.deepEqual([valueOf(page.field(NAME)), valueOf(page.field(CITY))], ['Vera Lis', 'Vigo'])

  await base.asked[0]!.answer()
  assert.deepEqual([page.ticked(NAME), page.ticked(CITY)], [true, false])
  assert.equal(valueOf(page.field(CITY)), 'Vigo', 'an answer from before does not take back what was written after it')
  await base.asked[1]!.answer()
  assert.deepEqual([page.ticked(NAME), page.ticked(CITY)], [true, true])
  assert.deepEqual(bodies(), [{ userName: 'Vera Lis' }, { userCity: 'Vigo' }])
  assert.deepEqual([valueOf(page.field(NAME)), valueOf(page.field(CITY))], ['Vera Lis', 'Vigo'])
})

test('a text the base refuses stays in its field with the reason under it, and can be sent again', async (t) => {
  const page = await open(t, 'tu', { language: 'es', userName: 'Vera', userCity: 'Lugo' })
  page.write(CITY, 'Vigo')
  await settle()
  await base.asked[0]!.refuse('No llego a tu Mac.')
  assert.equal(page.ticked(CITY), false)
  assert.equal(valueOf(page.field(CITY)), 'Vigo', 'what was written is not lost')
  assert.equal(page.under(CITY), 'No llego a tu Mac.')
  assert.equal(page.under(NAME), '', 'only its own line says it')

  page.write(CITY, 'Vigo')
  await settle()
  assert.equal(page.under(CITY), '')
  await base.asked[1]!.answer()
  assert.equal(page.ticked(CITY), true)
})

test('left as it was, a text is not sent; left while it is being saved, the last one stays', async (t) => {
  const page = await open(t, 'tu', { language: 'es', userName: 'Vera', userCity: 'Lugo' })
  page.write(CITY, ' Lugo ')
  await settle()
  assert.deepEqual(bodies(), [])
  assert.equal(valueOf(page.field(CITY)), 'Lugo')

  page.write(CITY, 'Vigo')
  await settle()
  page.write(CITY, 'Lugo')
  await settle()
  await base.asked[0]!.answer()
  await base.asked[1]!.answer()
  assert.deepEqual(bodies(), [{ userCity: 'Vigo' }, { userCity: 'Lugo' }])
  assert.equal(valueOf(page.field(CITY)), 'Lugo')
})

test('a switch and a word move at the tap, the rest of the page keeps answering, and the base hears each change', async (t) => {
  const page = await open(t, 'trabajo', { autonomy: 'auto', paused: false, privateSearchOnly: false, voiceAutoSpeak: false })
  fire(page.lever(PAUSE), 'click')
  assert.equal(on(page.lever(PAUSE)), true, 'at once')
  assert.deepEqual(page.still(), [], 'nothing goes still while it is saved')
  fire(page.lever(VOICE), 'click')
  fire(page.lever(SEARCH), 'click')
  assert.deepEqual([on(page.lever(VOICE)), on(page.lever(SEARCH))], [true, true], 'the next taps are not lost')
  await settle()
  await base.asked[0]!.answer()
  await base.asked[1]!.answer()
  assert.equal(on(page.lever(SEARCH)), true, 'the answer to the change before does not take it back')
  await base.asked[2]!.answer()
  assert.deepEqual(bodies(), [{ paused: true }, { voiceAutoSpeak: true }, { privateSearchOnly: true }])
  assert.deepEqual([PAUSE, VOICE, SEARCH].map((l) => on(page.lever(l))), [true, true, true])
})

test('a choice the base refuses goes back, and its own line says why until it is tried again', async (t) => {
  const page = await open(t, 'trabajo', { autonomy: 'auto', paused: false, voiceAutoSpeak: false })
  fire(page.lever(VOICE), 'click')
  await settle()
  await base.asked[0]!.refuse('No llego a tu Mac.')
  assert.equal(on(page.lever(VOICE)), false)
  assert.equal(page.under(VOICE), 'No llego a tu Mac.')
  assert.equal(page.under(PAUSE), '')
  fire(page.lever(VOICE), 'click')
  assert.equal(page.under(VOICE), '')
  await settle()
  await base.asked[1]!.answer()
  assert.equal(on(page.lever(VOICE)), true)
})

test('what was changed by asking is taken back in its place, and more money for Faro alone goes signed', async (t) => {
  const defaults = { attentionMaxPerDay: 12, aloneDailyUsd: 2 }
  const page = await open(t, 'reglas', { defaults, attentionMaxPerDay: 4, aloneDailyUsd: 0.5 })
  const rows = () => page.host.querySelectorAll('.aj-line-what').map(words)
  const [money, alerts] = [text('concedido.gastoAlDia', { cuanto: '0,50\u00a0$' }), text('concedido.avisosAlDia', { n: 4 })].map((s) => s.replace(/\s+/g, ' '))
  assert.deepEqual(rows(), [alerts, money])
  const take = async (label: string) => {
    fire(page.host.querySelectorAll('.aj-line').find((el) => words(el).startsWith(label))!.querySelectorAll('button').find((b) => words(b) === text('ajustes.quitar'))!, 'click')
    fire(page.host.querySelectorAll('button').find((b) => words(b) === text('ajustes.siQuitar'))!, 'click')
    await settle()
    await base.asked.at(-1)!.answer()
  }
  await take(alerts!)
  assert.deepEqual(rows(), [money])
  await take(money!)
  assert.deepEqual(rows(), [])
  assert.deepEqual(base.asked.map((a) => [a.method, a.path, a.body, a.widens]), [
    ['PATCH', '/api/settings', { attentionMaxPerDay: 12 }, false],
    ['PATCH', '/api/settings', { aloneDailyUsd: 2 }, true],
  ])
})

test('where Faro may look by itself is a switch of each connector it can read, apart from the connection', async (t) => {
  const of = (id: string, name: string, more: Record<string, unknown>) => ({ id, name, enabled: true, connected: true, connecting: false, toolCount: 3, error: null, authUrl: null, state: 'ready', ...more })
  const reads = { '/api/mcp': [of('mcp_1', 'Notion', { looks: true }), of('mcp_2', 'Linear', { looks: false }), of('mcp_3', 'YNAB', {})] }
  const page = await open(t, 'conexiones', {}, reads)
  const part = () => page.host.querySelectorAll('section').find((s) => words(s).startsWith(text('conexiones.miroPorMiCuenta')))
  const levers = () => part()!.querySelectorAll('[role="switch"]').map((l) => [l.getAttribute('aria-label'), on(l)])
  assert.deepEqual(levers(), [['Notion', true], ['Linear', false]], 'nothing about the one it never looks at')
  assert.ok(words(part()!).includes(text('conexiones.soloParaLeer')))
  fire(part()!.querySelectorAll('[role="switch"]')[1]!, 'click')
  assert.deepEqual(levers(), [['Notion', true], ['Linear', true]])
  await settle()
  assert.deepEqual(base.asked.map((a) => [a.method, a.path, a.body]), [['PATCH', '/api/mcp/mcp_2', { looks: true }]])
})

test('with no connector it can read there is nothing to say about where it looks', async (t) => {
  const page = await open(t, 'conexiones', {}, { '/api/mcp': [{ id: 'mcp_3', name: 'YNAB', enabled: true, connected: true, connecting: false, toolCount: 3, error: null, authUrl: null, state: 'ready' }] })
  assert.ok(!words(page.host).includes(text('conexiones.miroPorMiCuenta')))
})

test('of several words chosen in a row, the last one stays and those in between are not sent', async (t) => {
  const page = await open(t, 'tu', { language: 'auto', userName: '', userCity: '' })
  const chosen = () => ['Automático', 'Español', 'English'].filter((o) => on(page.word(LANGUAGE, o)))
  fire(page.word(LANGUAGE, 'English'), 'click')
  assert.deepEqual(chosen(), ['English'])
  fire(page.word(LANGUAGE, 'Automático'), 'click')
  fire(page.word(LANGUAGE, 'Español'), 'click')
  assert.deepEqual(chosen(), ['Español'])
  await settle()
  await base.asked[0]!.answer()
  assert.deepEqual(chosen(), ['Español'], 'the answer to the first does not move it')
  await base.asked[1]!.answer()
  assert.deepEqual(bodies(), [{ language: 'en' }, { language: 'es' }])
  assert.deepEqual(chosen(), ['Español'])
})

test('the work mode moves only when the base has it, and the word that was tapped says it was heard', async (t) => {
  const page = await open(t, 'trabajo', { autonomy: 'auto', paused: false })
  const option = (word: string) => page.host.querySelector('.aj-mode')!.querySelectorAll('[role="radio"]').find((b) => words(b) === word)!
  const careful = () => option(text('ajustes.cuidadoso'))
  fire(careful(), 'click')
  assert.deepEqual([on(careful()), careful().getAttribute('aria-busy')], [false, 'true'])
  assert.deepEqual([on(option(text('ajustes.autonomo'))), page.still()], [true, []])
  await settle()
  assert.equal(base.asked.length, 1)
})

test('the sentence of the mode that is not chosen keeps its room: nothing under it moves from one mode to the other', async (t) => {
  const page = await open(t, 'trabajo', { autonomy: 'auto', paused: false })
  const said = () => page.host.querySelector('.aj-mode-what')!.querySelectorAll('p').map((p) => [words(p), p.hasAttribute('data-unsaid')])
  assert.deepEqual(said(), [[text('ajustes.autonomoDetalle'), false], [text('ajustes.cuidadosoDetalle'), true]])
  flushSync(() => base.set({ settings: { autonomy: 'ask', paused: false } }))
  assert.deepEqual(said(), [[text('ajustes.autonomoDetalle'), true], [text('ajustes.cuidadosoDetalle'), false]])
  assert.match(SHEET, /\.aj-mode-what > \[data-unsaid\] \{ visibility: hidden; \}/)
})

test('every row says its name in the same piece, the one that gives it its weight', async (t) => {
  assert.match(SHEET, /\.aj-line-what > span:first-child, [^{]*\{ font-weight: 500;/)
  const reads = { '/api/providers/local/catalog': { servers: [] }, '/api/budget': { dailyUsd: null, monthlyUsd: 20, thisMonth: { spentUsd: 3, heldUsd: 0, unknownCalls: 0, remainingUsd: 17 }, agents: [] } }
  const named: string[] = []
  for (const page of ['tu', 'trabajo', 'modelo', 'mac', 'datos']) {
    const { host } = await open(t, page, { autonomy: 'auto', paused: false, privateSearchOnly: false, voiceAutoSpeak: false, userName: 'Marta', userCity: 'Madrid', language: 'es' }, reads)
    for (const what of host.querySelectorAll('.aj-line-what')) {
      const first = what.firstChild as FakeElement
      assert.equal(first.tagName, 'SPAN', `${page}: ${words(what)}`)
      named.push(words(first))
    }
  }
  for (const label of [NAME, CITY, PAUSE, text('ajustes.topeAlMes'), text('ajustes.exportarQue')]) assert.ok(named.includes(label), `${label}: ${named.join(' | ')}`)
})

test('what Faro keeps watch on comes after what it does on a schedule, under a name of its own', async (t) => {
  const routine = (id: string, title: string, schedule: object) => ({ id, title, prompt: title, enabled: true, schedule, nextRunAt: '2099-01-05T09:00:00.000Z' })
  const page = await open(t, 'reglas', {}, {
    '/api/tasks': [
      routine('una', 'Avisar si abre la inscripción', { type: 'watch', command: 'mira', minutes: 15, once: true }),
      routine('otra', 'Resumen de la semana', { type: 'cron', expr: '0 9 * * 1' }),
    ],
  })
  const [one, watched] = page.host.querySelectorAll('.aj-line').map(words)
  assert.match(one!, /Resumen de la semana/)
  assert.match(watched!, /Avisar si abre la inscripción/)
  const watches = page.host.querySelectorAll('.aj-section').find((s) => s.getAttribute('aria-label') === text('concedido.vigilancias'))!
  assert.equal(words(watches.querySelector('.aj-label')!), text('concedido.vigilancias'))
  assert.deepEqual(watches.querySelectorAll('.aj-line').map(words), [watched])
})

test('what a word does begins inside the tap (a share sheet opens only there); it waits alone, and its line says why not', async (t) => {
  let done = (_: void) => {}
  let failed = (_: Error) => {}
  let begun = 0
  const share = () => {
    begun++
    return new Promise<void>((ok, no) => ((done = ok), (failed = no)))
  }
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  t.after(() => root.unmount())
  flushSync(() => root.render([createElement(Line, { key: 1, label: 'Una' } as never, createElement(Word, { onClick: share } as never, 'Compartir')), createElement(Line, { key: 2, label: 'Otra' } as never, createElement(Word, { onClick() {} } as never, 'Copiar'))]))
  const [word, other] = host.querySelectorAll('button')
  word!.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
  assert.equal(begun, 1, 'nothing is awaited before it')
  await settle()
  assert.deepEqual([word, other].map((b) => b!.getAttribute('aria-busy')), ['true', null])
  fire(word!, 'click')
  assert.equal(begun, 1, 'one at a time')
  failed(new Error('No se pudo compartir.'))
  await settle()
  assert.deepEqual([word!.getAttribute('aria-busy'), host.querySelectorAll('.aj-fail').map(words)], [null, ['No se pudo compartir.']])
  fire(word!, 'click')
  done()
  await settle()
  assert.deepEqual(host.querySelectorAll('.aj-fail'), [])
})

test('the phone answers to the finger on every control of Settings', () => {
  const lists = readFileSync(new URL('../src/api/shell.ts', import.meta.url), 'utf8')
  const parts = readFileSync(new URL('../src/ajustes/parts.tsx', import.meta.url), 'utf8')
  for (const control of ['aj-entry', 'aj-go', 'aj-word', 'aj-do']) {
    assert.match(parts, new RegExp(`["\` ]${control}["\` $]`), `${control} is still what the page is made of`)
    assert.match(lists, new RegExp(`\\.${control}\\b`))
  }
  // …and names nothing that is not on any screen.
  for (const gone of ['.bt-jump', '.seg ', '.words ', '.set-go', '.set-back', '.bt-ask-go']) assert.ok(!lists.includes(gone), gone)
})
