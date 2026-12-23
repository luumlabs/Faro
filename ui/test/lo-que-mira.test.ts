import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { readOwn, type Folder, type Note, type Notebook, type OwnDay, type OwnWork } from '../src/api/own.ts'
import { overlayLive } from '../src/api/state-overlay.ts'
import type { Hand } from '../src/api/today.ts'
import { folderName, noteDays, ownLine, whenWords } from '../src/components/own.ts'
import { ago, clock, weekday } from '../src/fmt.ts'
import en from '../src/i18n/en/index.ts'
import es from '../src/i18n/es/index.ts'
import { FakeEvent, installDom, settle } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * What Faro does by itself, in sight: one line in «Entre manos» that says what it is on, or how much it looks after
 * and what comes next; the last it found out about each thing, with a point of light until she has read it; and the
 * notebook a touch opens, with everything it has found out, what it left done and where it read it, and with what she
 * can say of it from there (components/own.ts, ui/Hands.tsx, ui/Notebook.tsx).
 */

const NOW = new Date(2026, 11, 23, 12)
const at = (day: number, h: number, min = 0) => new Date(2026, 11, day, h, min).toISOString()
const WORK: OwnWork = { conversationId: 'cnv_ronda', kind: 'look', folder: 'fol_1', of: 'matter', title: 'Hotel de Lisboa', since: at(23, 12) }

// ── What the page reads, held by the test ──

type State = { own: OwnWork | null; conn: string; versions: Record<string, number>; composer: string; link: string }
const listeners = new Set<() => void>()
const live = {
  state: { own: null, conn: 'online', versions: {}, composer: '', link: 'live' } as State,
  set(part: Partial<State>) {
    live.state = { ...live.state, ...part }
    for (const fn of listeners) fn()
  },
  listen: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
  calls: [] as { path: string; body?: any }[],
  went: [] as any[],
  book: undefined as unknown as Notebook,
  answer: undefined as undefined | ((path: string, body: any) => Notebook),
  ask: async (path: string, body?: any) => {
    live.calls.push({ path, ...(body !== undefined && { body }) })
    if (live.answer) return live.answer(path, body)
    return live.book
  },
}
const g = globalThis as Record<string, unknown>
Object.assign(g, { __own: live, window: {}, location: { search: '', hash: '', href: 'http://127.0.0.1/' } })
const { NotebookLeaf, Hands, Own, Watched } = await load<Record<string, any>>('test/support/chat-cuaderno.ts', {
  'api/store.ts': `
    import { useSyncExternalStore } from 'react'
    const own = globalThis.__own
    export const useStore = (pick) => pick(useSyncExternalStore(own.listen, () => own.state, () => own.state))
    export const getState = () => own.state
    export const api = () => ({ get: (path) => own.ask(path), post: (path, body) => own.ask(path, body ?? null) })
    export const requestComposerText = (words) => own.set({ composer: words })
    export const pendingComposerText = () => own.state.composer
  `,
  'api/link.ts': 'export const useLink = () => globalThis.__own.state.link',
  'api/notifications.ts': `
    export const openTarget = (target) => globalThis.__own.went.push(target)
    export const openChat = () => globalThis.__own.went.push('chat')
  `,
  'api/platform.ts': `
    export const platform = 'web'
    export const haptic = async () => {}
    export const openExternal = async (url) => { globalThis.__own.went.push(url) }
    export const copyText = async () => true
  `,
})
delete g.window
delete g.location
const dom = installDom()
dom.document.documentElement.setAttribute('data-still', '')
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

// ── Its words ──

/** As it is said within a sentence: «9:00», not «09:00». */
const hour = (x: string) => clock(x).replace(/^0(?=\d)/, '')

test('when it goes back to something is said as the end of a sentence', () => {
  const says = [at(23, 12, 10), at(23, 15, 20), at(24, 9), at(28, 17), new Date(2027, 1, 3, 9).toISOString()].map((x) => whenWords(x, NOW))
  assert.deepEqual(says, ['en un rato', `hacia las ${hour(at(23, 15, 15))}`, `mañana hacia las ${hour(at(24, 9))}`, `el ${weekday(at(28, 17))} hacia las ${hour(at(28, 17))}`, 'el 3 de febrero'])
  assert.equal(whenWords(at(23, 11), NOW), 'en un rato', 'its hour has just passed: it is on its way')
  assert.equal(whenWords(at(24, 1, 4), NOW), `mañana hacia la ${hour(at(24, 1))}`)
  assert.equal(whenWords(at(23, 23, 56), NOW), `mañana hacia las ${hour(at(24, 0))}`)
  assert.deepEqual([at(23, 15, 20), at(24, 1)].map((x) => whenWords(x, NOW, true)), [`a las ${hour(at(23, 15, 20))}`, `mañana a la ${hour(at(24, 1))}`], 'what it promised, to the minute')
})

test('one line for all it does by itself: what it is on, with its step; at rest, how much it looks after and what comes next', () => {
  const day: OwnDay = { on: true, things: 6, next: { ref: 'mat_1', kind: 'matter', title: 'Hotel de Lisboa', at: at(23, 15, 20) }, watched: [] }
  assert.deepEqual(ownLine(null, day, NOW), { live: false, says: 'Sigo pendiente de 6 cosas', then: `La próxima, «Hotel de Lisboa», hacia las ${hour(at(23, 15, 15))}` })
  assert.equal(ownLine(null, { ...day, things: 1, next: undefined }, NOW)!.says, 'Sigo pendiente de una cosa')
  assert.equal(ownLine(null, { ...day, next: { ref: 'fol_d', kind: 'day', title: '', at: at(24, 1) } }, NOW)!.then, `La próxima, preparar tu día, mañana hacia la ${hour(at(24, 1))}`)
  // With its own work off, or with nothing to look after, it says nothing.
  assert.equal(ownLine(null, { ...day, on: false }, NOW), undefined)
  assert.equal(ownLine(null, { ...day, things: 0 }, NOW), undefined)
  assert.equal(ownLine(null, undefined, NOW), undefined)

  assert.deepEqual(ownLine(WORK, day, NOW), { live: true, says: 'Ahora miro «Hotel de Lisboa»', then: 'Por mi cuenta', folder: 'fol_1' })
  assert.equal(ownLine({ ...WORK, step: 'Leyendo booking.com' }, day, NOW)!.then, 'Leyendo booking.com')
  assert.equal(ownLine({ ...WORK, of: 'day', title: undefined }, day, NOW)!.says, 'Ahora te preparo el día que viene')
  assert.equal(ownLine({ conversationId: 'cnv_ronda', kind: 'vigia', since: '' }, undefined, NOW)!.says, 'Ahora repaso lo que ha llegado')
})

test('what comes from the base about it is read with care', () => {
  assert.deepEqual(readOwn({ ...WORK, title: '  Hotel de Lisboa ' }), WORK)
  assert.deepEqual([readOwn(null), readOwn({}), readOwn({ conversationId: 3 })], [null, null, null])
  assert.equal(readOwn({ ...WORK, step: ' Leyendo booking.com ' })!.step, 'Leyendo booking.com')
  // What happened while the state was being read is laid over it, in its order.
  const base = { approvals: [], running: {}, control: {}, own: null }
  const over = (from: typeof base | (Omit<typeof base, 'own'> & { own: OwnWork }), events: Record<string, any>[]) => overlayLive(from, events, (a) => a, () => true).own
  assert.equal(over(base, [{ type: 'own.work', work: WORK }, { type: 'own.work', work: { ...WORK, step: 'Buscando hoteles' } }])?.step, 'Buscando hoteles')
  assert.equal(over({ ...base, own: WORK }, [{ type: 'own.work', work: null }]), null)
})

test('the notes go under the day they were written; what is hers alone has no name of its own', () => {
  const note = (seq: number, when: string): Note => ({ seq, kind: 'note', text: `n${seq}`, at: when })
  const days = noteDays([note(5, at(23, 11)), note(4, at(23, 9)), note(3, at(22, 18)), note(2, at(20, 9)), note(1, at(2, 9))], NOW)
  assert.deepEqual(days.map((d) => [d.day, d.notes.length]), [['Hoy', 2], ['Ayer', 1], ['Domingo', 1], ['2 de diciembre', 1]])
  assert.deepEqual([folderName({ kind: 'day', title: '' }), folderName({ kind: 'inbox', title: '' }), folderName({ kind: 'watch', title: 'Vuelos' })], ['El día que viene', 'Lo que ha llegado', 'Vuelos'])
  assert.deepEqual(Object.keys(en.cuaderno).sort(), Object.keys(es.cuaderno).sort())
})

// ── In the Bitácora ──

const HAND: Hand = { id: 'mat_1', title: 'Hotel de Lisboa', state: 'Comparando precios', turn: 'faro', dueAt: null, status: 'open', newsAt: at(22, 9), resting: false, agentId: 'agt_1', conversationId: 'cnv_1', at: 'r41' } as Hand
const FOLDER: Folder = { id: 'fol_1', kind: 'matter', title: 'Hotel de Lisboa', why: '', resting: false, nextAt: at(24, 9), nextWhat: 'si el Pestana baja de precio', lastAt: at(23, 11), note: { text: 'El Memmo tiene sitio a 182 €.', at: at(23, 11), ready: true, fresh: true } }
const NOTES: Note[] = [
  { seq: 12, kind: 'note', text: 'El Memmo tiene sitio a 182 €.', at: at(23, 11), ready: '**Memmo**: 182 €', sources: [{ title: 'Memmo Alfama', url: 'https://memmo.example/alfama' }], told: true },
  { seq: 11, kind: 'asked', text: '¿hay sitio en el Memmo?', at: at(23, 10), had: true },
  { seq: 9, kind: 'note', text: 'Sin sitio esos días.', at: at(22, 18), ready: 'Pestana: 149 €' },
]
const BOOK: Notebook = { on: true, folder: FOLDER, seen: 9, matter: HAND, notes: NOTES, planned: [] }

async function draw(t: TestContext, element: unknown) {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(element as never))
  await settle()
  t.after(() => {
    root.render(null as never)
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  return host
}
async function open(t: TestContext, props: Record<string, unknown> = {}, book: Partial<Notebook> = {}) {
  live.calls.length = live.went.length = 0
  live.answer = undefined
  live.book = { ...BOOK, ...book }
  live.set({ own: null, versions: {}, composer: '', link: 'live' })
  let closed = 0
  await draw(t, createElement(NotebookLeaf, { about: 'mat_1', hand: HAND, on: true, now: NOW, onClose: () => closed++, ...props }))
  const leaf = () => dom.document.body.querySelector('.leaf-layer')!
  const text = (q: string) => leaf().querySelectorAll(q).map((el) => el.textContent.replaceAll('\u00a0', ' '))
  const press = async (name: string) => {
    const button = leaf().querySelectorAll('button').find((b) => b.textContent.trim() === name)
    assert.ok(button, `there is no «${name}»`)
    flushSync(() => void button.dispatchEvent(Object.assign(new FakeEvent('click', { bubbles: true, cancelable: true }), { detail: 1 })))
    await settle()
  }
  return { leaf, text, press, closed: () => closed }
}

test('the last it found out is with each thing in hand, with its light until she has read it; the line of what it is on opens it', async (t) => {
  const opened: string[] = []
  const onOpen = (about: string) => opened.push(about)
  const read = { ...HAND, id: 'mat_2', folder: { ...FOLDER, note: { text: 'Sin novedad.', at: at(23, 9) } } }
  const host = await draw(t, createElement('div', null,
    createElement(Own, { line: ownLine(WORK, undefined, NOW), onOpen }),
    createElement(Hands, { list: [{ ...HAND, folder: FOLDER }, read, { ...HAND, id: 'mat_3' }], now: NOW, onOpen }),
    createElement(Watched, { asked: [{ id: 'tsk_1', title: 'Entradas del concierto', when: 'cada 30 min', open: () => opened.push('tsk_1') }, { id: 'chk_1', title: 'El precio del horno', when: 'Mañana a las 9:00' }], list: [{ ...FOLDER, id: 'fol_w', kind: 'watch', title: 'Vuelos a Lisboa', why: 'Quieres ir en carnaval', resting: true, note: undefined }], now: NOW, onOpen }),
  ))
  const notes = host.querySelectorAll('.last-note')
  assert.deepEqual(notes.map((n) => [n.textContent, n.getAttribute('data-fresh') !== null]), [[`${ago(at(23, 11), NOW)} · El Memmo tiene sitio a 182 €.`, true], [`${ago(at(23, 9), NOW)} · Sin novedad.`, false]])
  for (const line of host.querySelectorAll('button.bt-run-line, button.bt-hand-line')) flushSync(() => void line.dispatchEvent(new FakeEvent('click', { bubbles: true })))
  assert.deepEqual(opened, ['fol_1', 'mat_1', 'mat_2', 'mat_3', 'tsk_1', 'fol_w'])
  assert.deepEqual(host.querySelectorAll('div.bt-hand-line').map((row) => row.textContent), ['El precio del hornoMañana a las 9:00'])
  assert.deepEqual(host.querySelectorAll('[data-resting]').map((li) => li.querySelector('.bt-run-step')!.textContent), ['Quieres ir en carnaval'])
})

test('its notebook is there at once with what the page knew, and then with everything; what she has in front is read', async (t) => {
  let arrives = (_: Notebook) => {}
  live.answer = undefined
  const { ask } = live
  t.after(() => (live.ask = ask))
  live.ask = (path, body) => (live.calls.push({ path, ...(body !== undefined && { body }) }), body ? Promise.resolve({ ...BOOK, seen: 12 }) : new Promise((r) => (arrives = r)))
  const { text, leaf } = await open(t, { hand: { ...HAND, folder: FOLDER } })
  assert.deepEqual([text('.leaf-name'), text('.nb-said')], [['Hotel de Lisboa'], ['El Memmo tiene sitio a 182 €.']])
  assert.match(text('.nb-next p')[0]!, /^Vuelvo a mirarlo mañana hacia las .*: si el Pestana baja de precio$/)
  arrives(BOOK)
  await settle()
  assert.deepEqual(text('h4'), ['Hoy', 'Ayer'])
  assert.deepEqual(text('.nb-said > p').filter((w) => !/Te avisé/.test(w)), ['Nuevo: El Memmo tiene sitio a 182 €.', 'Me preguntaste «¿hay sitio en el Memmo?» y ya lo tenía.', 'Sin sitio esos días.'])
  assert.deepEqual(leaf().querySelectorAll('.nb-note').map((n) => n.getAttribute('data-fresh') !== null), [true, false, false])
  assert.deepEqual(live.calls.at(-1), { path: '/api/folders/mat_1', body: { seen: 12 } })
  // What it left done stands open in the newest and folded in the ones before.
  assert.deepEqual(leaf().querySelectorAll('.nb-ready').map((x) => x.closest('details') !== null), [false, true])
  assert.deepEqual(text('summary'), ['Lo que te dejé hecho'])
})

test('where it read it opens outside; «Hablarlo» goes to where it was talked about, or to the chat with its name begun', async (t) => {
  const first = await open(t)
  await first.press('MMemmo Alfama')
  assert.deepEqual(live.went, ['https://memmo.example/alfama'])
  await first.press('Hablarlo')
  assert.equal(first.closed(), 1)
  assert.deepEqual(live.went.at(-1), { kind: 'conversation', agentId: 'agt_1', conversationId: 'cnv_1', moment: 'r41' })
})

test('something it watches has no conversation: talking about it begins in the chat, and she can say it is of no interest', async (t) => {
  const watch: Folder = { ...FOLDER, id: 'fol_w', kind: 'watch', title: 'Vuelos a Lisboa', why: 'Quieres ir en carnaval' }
  const { press, text, closed } = await open(t, { about: 'fol_w', hand: undefined, watched: watch }, { matter: undefined, folder: watch, seen: 12 })
  assert.deepEqual([text('.leaf-name'), text('.nb-stands')], [['Vuelos a Lisboa'], ['Quieres ir en carnaval']])
  await press('No me interesa')
  assert.deepEqual([live.calls.at(-1), closed()], [{ path: '/api/folders/fol_w', body: { status: 'no' } }, 1])
  await press('Hablarlo')
  assert.deepEqual([live.state.composer, live.went], ['Sobre «Vuelos a Lisboa»: ', ['chat']])
})

test('she says to leave it and to go on with it; «Míralo ya» waits its turn, and then it says it is on it', async (t) => {
  const { press, text, leaf } = await open(t)
  live.answer = (_, body) => ({ ...BOOK, seen: 12, folder: { ...FOLDER, resting: body?.status === 'rest' } })
  await press('Déjalo')
  assert.deepEqual([live.calls.at(-1)!.body, text('.nb-next p')], [{ status: 'rest' }, ['Lo he dejado: no vuelvo a mirarlo por mi cuenta']])
  await press('Sigue con ello')
  assert.deepEqual([live.calls.at(-1)!.body, /^Vuelvo a mirarlo/.test(text('.nb-next p')[0]!)], [{ status: 'on' }, true])
  live.answer = () => ({ ...BOOK, seen: 12, waiting: true })
  await press('Míralo ya')
  assert.deepEqual([live.calls.at(-1)!.path, text('.nb-next p')], ['/api/folders/mat_1/look', ['Lo miro en cuanto acabe con lo de ahora']])
  assert.ok(leaf().querySelectorAll('.leaf-act')[0]!.getAttribute('disabled') !== null)
  // It begins: it says so where it stood, with its step.
  flushSync(() => live.set({ own: { ...WORK, step: 'Leyendo booking.com' } }))
  assert.deepEqual([text('.nb-next p'), text('.nb-acts')], [['Lo estoy mirando ahoraLeyendo booking.com'], []])
})

test('what is delicate is not looked into without her, and says so; one it has not looked at yet says that', async (t) => {
  const { text, leaf } = await open(t, {}, { matter: { ...HAND, hersAlone: true }, folder: undefined, seen: undefined, notes: [] })
  assert.match(text('.nb-next p')[0]!, /^Es delicado/)
  assert.deepEqual([leaf().querySelectorAll('.leaf-act').length, text('.nb-acts'), text('.nb-quiet')], [0, [], ['Todavía no hay nada apuntado.']])
  live.book = { ...BOOK, folder: undefined, seen: undefined, notes: [] }
  flushSync(() => live.set({ versions: { folders: 1 } }))
  await settle()
  assert.deepEqual(text('.nb-next p'), ['Aún no lo he mirado por mi cuenta'])
})

test('what could not be done is said in the leaf, and nothing changes', async (t) => {
  const { press, text } = await open(t)
  live.answer = () => { throw new Error('Faro está en pausa. Quítala y lo miro.') }
  await press('Míralo ya')
  assert.deepEqual(text('[role="alert"]'), ['Faro está en pausa. Quítala y lo miro.'])
  assert.match(text('.nb-next p')[0]!, /^Vuelvo a mirarlo/)
})
