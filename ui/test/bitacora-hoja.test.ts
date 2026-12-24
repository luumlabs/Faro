import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import * as rules from '../src/api/notices/rules.ts'
import { onItsBar, readNotice, TOLD_COLLAPSE, TOLD_WHOLE, toldLine, toldOrder, toldShown } from '../src/api/notices/rules.ts'
import { cutOff, type Link } from '../src/api/link.ts'
import { inARow } from '../src/fmt.ts'

/*
 * The Bitácora as the day's page (views/Bitacora.tsx, ui/Notices.tsx, styles/bitacora.css):
 *   - it reads in the order she needs it: what waits for her answer, her day, then what Faro told her and did. In a
 *     wide window the day sits in the margin, beside the rest; in a narrow one it comes right after what needs her
 *     (it used to be the last thing, below every notice);
 *   - many notices do not bury the page: the first few show, the urgent ones always, the rest behind «Ver todo», and
 *     one touch («Marcar todo como leído») says she has seen them all, as one call to the Mac;
 *   - an answer that waited in a chat reads as what Faro answered and where, not as «Faro terminó» again and again
 *     (the Mac keeps one per chat: server/test/aviso-al-terminar.test.ts), and what asks for her attention goes first;
 *   - each thing at its hour: the next one of her day is said in the header, and from the evening tomorrow is on the
 *     page without a tap.
 */

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

function load(file: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const module = { exports: {} as any }
  const code = transformSync(read(file), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  runInNewContext(code, {
    module,
    exports: module.exports,
    Date,
    Set,
    Map,
    JSON,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Promise,
    require: (name: string) => (name === 'react/jsx-runtime' ? { jsx, jsxs: jsx, Fragment: 'Fragment' } : (dependencies[name] ?? {})),
    ...globals,
  })
  return module.exports
}

function all(node: any, pred: (n: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const c of node) all(c, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  for (const c of [node.props?.children].flat(Infinity)) all(c, pred, out)
  return out
}
const classes = (n: any): string[] => (typeof n?.props?.className === 'string' ? n.props.className.split(/\s+/) : [])
const byClass = (tree: any, cls: string) => all(tree, (n) => classes(n).includes(cls))
/** What the page under test built lives in another realm (node:vm): compared here as plain data. */
const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v))
const textOf = (node: any): string =>
  node == null || typeof node === 'boolean'
    ? ''
    : typeof node === 'string' || typeof node === 'number'
      ? String(node)
      : Array.isArray(node)
        ? node.map(textOf).join('')
        : textOf(node.props?.children)

test('the first screen is the Logbook coast, its lantern lit once the base answers, with the status and the retry accessible', () => {
  const CoastFilm = () => null
  const { Waiting } = load('ui/Waiting.tsx', {
    '../art/CoastFilm.tsx': { CoastFilm },
    '../i18n/index.ts': { t: (key: string) => key },
  })
  let attempts = 0
  for (const state of ['asking', 'answered', 'offline']) {
    const offline = state === 'offline'
    const line = offline ? 'Sin conexión' : 'Encendiendo el faro…'
    const tree = Waiting({ line, lit: state === 'answered' || undefined, onRetry: offline ? () => attempts++ : undefined, children: offline && 'Otra Mac' })
    const shore = byClass(tree, 'waiting-shore')[0]
    assert.equal(shore.props['aria-hidden'], 'true')
    const films = all(shore, n => n.type === CoastFilm)
    assert.equal(films.length, 1)
    assert.equal(films[0].props.lit, state === 'answered')
    assert.equal(textOf(all(tree, n => n.props?.role === 'status')[0]), line)
    assert.equal(textOf(tree).includes('Otra Mac'), offline)
    const buttons = all(tree, n => n.type === 'button')
    assert.equal(buttons.length, Number(offline))
    buttons[0]?.props.onClick()
  }
  assert.equal(attempts, 1)
})

function bitacora(today: unknown, store: Record<string, unknown>, nowMs = Date.parse('2026-11-23T12:00:00.000Z'), o: { coming?: unknown; failing?: unknown[]; online?: boolean; readAt?: number; history?: boolean; phone?: boolean; link?: Link } = {}) {
  const stub = (name: string) => (p: any) => ({ type: name, props: p })
  const told = stub('Told')
  const trouble = stub('Trouble')
  const standing = () => null
  const opened: string[] = []
  let state = 0
  const mod = load('views/Bitacora.tsx', {
    react: { useState: (init: unknown) => [state++ === 1 ? o.history ?? init : init, () => {}], useEffect: () => {}, useContext: () => true },
    '../api/back.ts': { useBack: () => {} },
    '../art/sky-motion.ts': {},
    '../chat/hooks.ts': { useNow: () => nowMs },
    '../chat/Handoff.tsx': { HeldControlBar: stub('HeldControlBar') },
    '../api/asks.ts': { pendingNow: () => true },
    '../api/link.ts': { useLink: () => o.link ?? 'live', cutOff },
    '../api/notifications.ts': { openTarget: (target: { conversationId: string }) => opened.push(target.conversationId), useTold: () => [{ id: 'ntf_1', at: '', title: 'x' }] },
    '../ajustes/concedido.ts': { scheduleWords: (s: { minutes: number }) => `Every ${s.minutes} min`, lookWords: (c: { dueAt: string }) => `At ${c.dueAt}`, brief: (s: string) => s },
    '../api/store.ts': { useStore: (f: any) => f(store) },
    '../api/today.ts': { ...load('api/today.ts', {}),
      useComing: (open: boolean) => ({ coming: open ? (o.coming ?? null) : null, failed: false }),
      useToday: () => ({ today, failing: o.failing ?? [], failed: false, online: o.online ?? true, retry: () => {}, putAside: () => {}, readAt: o.readAt ?? 0 }),
    },
    '../components/coming.ts': {
      dayDate: (s: string) => new Date(s),
      dayLines: (items: unknown[]) => ({ shown: items.slice(0, 4), more: Math.max(0, items.length - 4) }),
      isTomorrow: (date: string, now: Date) => new Date(`${date}T12:00:00`).toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toDateString(),
    },
    '../art/ControlArt.tsx': { ControlArt: stub('ControlArt') },
    '../art/CoastFilm.tsx': { CoastFilm: Object.assign(stub('CoastFilm'), { stub: 'CoastFilm' }) },
    '../art/Wash.tsx': { Wash: stub('Wash') },
    '../components/approval-model.ts': { keyedApproval: () => null },
    '../fmt.ts': { clock: () => '12:00', dayMonth: () => '23 nov', inARow, weekday: () => 'lunes' },
    '../i18n/index.ts': { t: (k: string, v?: Record<string, unknown>) => (v ? `${k}(${Object.values(v).join('|')})` : k) },
    '../ui/Icon.tsx': { Icon: stub('Icon') },
    '../components/hands.ts': { dueWords: () => undefined, TURN_WORDS: { person: 'ui.teTocaATi' } },
    '../components/own.ts': { ownLine: () => undefined },
    '../ui/Hands.tsx': { Hands: stub('Hands'), Own: stub('Own'), Watched: stub('Watched') },
    '../ui/Notebook.tsx': { NotebookLeaf: stub('NotebookLeaf') },
    '../ui/Learned.tsx': { Learned: stub('Learned') },
    '../ui/AskCard.tsx': { AskCard: stub('AskCard') },
    '../ui/Away.tsx': { AwayActions: stub('AwayActions') },
    '../ui/Notices.tsx': { Standing: standing, Told: told },
    '../ui/SafePermission.tsx': { SafePermission: stub('SafePermission') },
    '../ui/Trouble.tsx': { Trouble: trouble },
  }, { matchMedia: () => ({ matches: !!o.phone }) })
  return { tree: mod.Bitacora(), told, standing, trouble, mod, opened }
}

/** The page with the lines of «Te aviso» chosen (the harness above always has one). */
function bitacoraWith(today: unknown, lines: unknown[], nowMs = Date.parse('2026-11-23T12:00:00.000Z')) {
  const stub = (name: string) => (p: any) => ({ type: name, props: p })
  const mod = load('views/Bitacora.tsx', {
    react: { useState: (init: unknown) => [init, () => {}], useEffect: () => {}, useContext: () => true },
    '../api/back.ts': { useBack: () => {} },
    '../art/sky-motion.ts': {},
    '../chat/hooks.ts': { useNow: () => nowMs },
    '../chat/Handoff.tsx': { HeldControlBar: stub('HeldControlBar') },
    '../api/asks.ts': { pendingNow: () => true },
    '../api/link.ts': { useLink: () => 'live', cutOff },
    '../api/notifications.ts': { openTarget: () => {}, useTold: () => lines },
    '../api/store.ts': { useStore: (f: any) => f(store()) },
    '../api/today.ts': { ...load('api/today.ts', {}), useComing: () => ({ coming: null, failed: false }), useToday: () => ({ today, failing: [], failed: false, online: true, retry: () => {}, putAside: () => {}, readAt: 0 }) },
    '../components/coming.ts': { dayDate: (s: string) => new Date(s), dayLines: (items: unknown[]) => ({ shown: items, more: 0 }), isTomorrow: () => false },
    '../art/ControlArt.tsx': { ControlArt: stub('ControlArt') },
    '../art/CoastFilm.tsx': { CoastFilm: Object.assign(stub('CoastFilm'), { stub: 'CoastFilm' }) },
    '../art/Wash.tsx': { Wash: stub('Wash') },
    '../components/approval-model.ts': { keyedApproval: () => null },
    '../fmt.ts': { clock: () => '12:00', dayMonth: () => '23 nov', inARow, weekday: () => 'lunes' },
    '../i18n/index.ts': { t: (k: string) => k },
    '../ui/Icon.tsx': { Icon: stub('Icon') },
    '../components/hands.ts': { dueWords: () => undefined, TURN_WORDS: { person: 'ui.teTocaATi' } },
    '../components/own.ts': { ownLine: () => undefined },
    '../ui/Hands.tsx': { Hands: stub('Hands'), Own: stub('Own'), Watched: stub('Watched') },
    '../ui/Notebook.tsx': { NotebookLeaf: stub('NotebookLeaf') },
    '../ui/Learned.tsx': { Learned: stub('Learned') },
    '../ui/AskCard.tsx': { AskCard: stub('AskCard') },
    '../ui/Notices.tsx': { Standing: () => null, Told: stub('Told') },
    '../ui/SafePermission.tsx': { SafePermission: stub('SafePermission') },
    '../ui/Trouble.tsx': { Trouble: stub('Trouble') },
  })
  // The page's own «Lo que viene» drawn too, so its text can be read.
  const tree = mod.Bitacora()
  return tree
}

/** A component of the page itself (not a stub), drawn: its tree. */
const drawn = (tree: any, name: string) => all(tree, (n) => typeof n.type === 'function' && n.type.name === name).map((n) => n.type(n.props))

const store = (patch: Record<string, unknown> = {}) => ({ settings: { userName: 'Marta' }, approvals: [], asks: [], running: {}, ready: true, taskProgress: {}, handoffs: [], agents: [], ...patch })
const aDay = {
  agenda: [{ kind: 'event', title: 'Comida con Lucía', where: 'La Lonja', at: '2026-11-23T14:00:00.000Z' }],
  done: [{ id: 'd1', at: '2026-11-23T09:00:00Z', kind: 'action', text: 'Revisó el correo' }],
  running: [],
}

test('the phone cover keeps four places fixed and shows real activity, the next appointment and last result', () => {
  const today = { ...aDay, running: [{ conversationId: 'task', title: 'Preparar el itinerario' }] }
  const state = store({ running: { task: 'agent' }, approvals: [{ id: 'review', title: 'PRIVATE APPROVAL TEXT' }] })
  const cover = (online: boolean) => byClass(bitacora(today, state, undefined, { phone: true, online }).tree, 'bt-index')[0]
  const cards = byClass(cover(true), 'bt-index-row')
  assert.deepEqual(cards.map(card => card.props.id), ['bt-open-attention', 'bt-open-live', 'bt-open-day', 'bt-open-history'])
  assert.match(textOf(cards[0]), /ui.permisosBitacora\(1\)/)
  assert.match(textOf(cards[1]), /Preparar el itinerario/)
  assert.match(textOf(cards[2]), /12:00Comida con Lucía/)
  assert.match(textOf(cards[3]), /12:00Revisó el correo/)
  assert.doesNotMatch(textOf(cover(true)), /PRIVATE APPROVAL TEXT/)
  assert.doesNotMatch(textOf(cover(false)), /Preparar el itinerario|Comida con Lucía|Revisó el correo|ui.nadaEntreManosBreve/)
  // Nothing at work: what is in hand, the most pressing, and how many more there are.
  const hand = (id: string, resting = false) => ({ id, title: `Asunto ${id}`, state: '', turn: 'person', dueAt: null, status: 'open', newsAt: '', resting })
  const live = (over: object, s: Record<string, unknown> = {}) => textOf(byClass(byClass(bitacora({ ...aDay, ...over }, store(s), undefined, { phone: true }).tree, 'bt-index')[0], 'bt-overview-live')[0])
  assert.match(live({ matters: [hand('a'), hand('b'), hand('c', true)] }), /Asunto a.*ui\.teTocaATi\u00a0· ui\.yNMas\(1\)/, 'where that line breaks, the dot stays at its end')
  assert.match(live({ matters: [hand('c', true)] }), /ui\.nadaEntreManosBreve/)
  assert.match(live({ matters: [hand('a')] }, { settings: { paused: true } }), /ajustes\.enPausa/)
})

test('Logbook keeps attention and current work before the agenda and folds history independently', () => {
  const broken = { id: 'model', state: 'error', label: 'Modelo', detail: 'sin saldo', fix: 'Abrir Ajustes' }
  const { tree, told, standing, trouble } = bitacora(aDay, store({ asks: [{ id: 'ask_1' }] }), undefined, { failing: [broken] })
  const body = byClass(tree, 'bt-body')[0]
  const [top, side, rest] = [body.props.children].flat(Infinity).filter((c: any) => c && typeof c === 'object')
  assert.deepEqual([top, side, rest].map(classes), [['bt-top'], ['bt-section', 'bt-side'], ['bt-rest']])
  const attention = byClass(top, 'bt-attention')[0]
  assert.equal(byClass(attention, 'bt-priority').length, 1)
  assert.equal(all(attention, (n) => n.type === trouble).length, 1)
  assert.equal(all(attention, (n) => n.type === told).length, 1, 'shown notices retain their seen semantics')
  assert.deepEqual(all(byClass(top, 'bt-live')[0], (n) => n.type === standing).map((n) => n.props.part), ['pause'])
  assert.deepEqual(all(rest, (n) => n.type === standing).map((n) => n.props.part), ['offer'])
  assert.equal(side.type, 'aside')
  const [day] = drawn(side, 'DayLine')
  assert.match(textOf(byClass(day, 'day')[0]), /Comida con Lucía/)
  assert.equal(textOf(byClass(day, 'day-what')[0].props.children[1]), 'La Lonja')
  assert.equal(byClass(rest, 'bt-history-toggle')[0].props['aria-expanded'], false)
  assert.equal(byClass(rest, 'bt-timeline').length, 0)
  const opened = bitacora(aDay, store(), undefined, { history: true }).tree
  assert.match(textOf(byClass(opened, 'bt-timeline')[0]), /Revisó el correo/)
})

test('the agenda puts upcoming tasks and events within reach while keeping earlier appointments in the full agenda', () => {
  const noon = new Date('2026-11-23T12:00:00.000Z')
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 23, h, m)).toISOString()
  const { mod } = bitacora(aDay, store())
  const agenda = [
    { kind: 'event', title: 'Café', at: at(9) },
    { kind: 'reminder', title: 'Enviar el contrato', at: null, overdue: true },
    { kind: 'event', title: 'Cumpleaños de Leo', at: at(0), allDay: true },
    { kind: 'task', title: 'Resumen de la semana', at: at(12, 10) },
    { kind: 'event', title: 'Comida con Lucía', at: at(12, 34) },
    { kind: 'event', title: 'Clase de cerámica', at: at(18, 30) },
  ]
  const preview = mod.agendaPreview(agenda, noon)
  assert.deepEqual(plain(preview.shown).map((item: any) => item.title), ['Enviar el contrato', 'Cumpleaños de Leo', 'Resumen de la semana', 'Comida con Lucía'])
  assert.equal(preview.more, 1)
  const busy = Array.from({ length: 5 }, (_, i) => ({ kind: 'reminder', title: 'Recordatorio ' + i, at: null }))
  const withTime = mod.agendaPreview([...busy, agenda[4]], noon)
  assert.deepEqual(plain(withTime.shown).map((item: any) => item.title), ['Recordatorio 0', 'Recordatorio 1', 'Recordatorio 2', 'Comida con Lucía'])
  assert.equal(withTime.more, 2)
  const { tree } = bitacora({ agenda, done: [], running: [] }, store(), noon.getTime())
  const side = byClass(tree, 'bt-side')[0]
  assert.match(textOf(side), /ui\.agendaCompletaBitacora/)
  assert.equal(byClass(tree, 'bt-glance').length, 0)
})

test('what has no hour leaves the hour column empty and says so under its name; what Faro does itself says it', () => {
  const now = new Date(2026, 10, 23, 12, 0, 0)
  const today = {
    agenda: [
      { kind: 'reminder', title: 'Enviar el contrato', at: null, overdue: true },
      { kind: 'event', title: 'Cumpleaños de Leo', at: new Date(2026, 10, 23, 0, 0).toISOString(), allDay: true },
      { kind: 'task', title: 'Resumen de la semana', at: new Date(2026, 10, 23, 16, 0).toISOString() },
    ],
    done: [],
    running: [],
  }
  const { tree } = bitacora(today, store(), now.getTime())
  const [day] = drawn(byClass(tree, 'bt-side')[0], 'DayLine')
  const rows = all(day, (n) => n.type === 'li')
  const cell = (row: any, type: string) => all(row, (n) => n.type === type).map(textOf)
  // «Atrasado» and «todo el día» are wider than an hour: they go under the name, and only what is late carries the light.
  assert.deepEqual(cell(rows[0], 'time'), [''])
  assert.deepEqual(cell(rows[0], 'em'), ['ui.atrasado'])
  assert.equal(all(rows[0], (n) => n.type === 'em')[0].props.className, undefined)
  assert.deepEqual(cell(rows[1], 'time'), [''])
  assert.deepEqual(cell(rows[1], 'em'), ['ui.todoElDia'])
  assert.equal(all(rows[1], (n) => n.type === 'em')[0].props.className, 'day-quiet')
  assert.deepEqual(cell(rows[2], 'time'), ['12:00'])
  assert.match(textOf(rows[2]), /ui\.loHaceFaro/)
})

test('from the evening the page shows tomorrow without a tap: the complete read when it has arrived, what it already knew meanwhile', () => {
  const day = (hour: number, coming?: unknown) => {
    const now = new Date(2026, 10, 23, hour, 0, 0)
    const today = { agenda: [{ kind: 'event', title: 'Clase de cerámica', at: new Date(2026, 10, 23, 18, 30).toISOString() }, { kind: 'event', title: 'Vuelo a Tenerife', where: 'Barajas T4', at: new Date(2026, 10, 24, 9, 40).toISOString() }], done: [], running: [] }
    const { tree } = bitacora(today, store(), now.getTime(), { coming })
    const node = all(tree, (n) => typeof n.type === 'function' && n.type.name === 'ComingDays')[0]
    return { node, drawn: node.type(node.props) }
  }
  // At noon tomorrow stays behind «Lo que viene», and nothing is read for it.
  const noon = day(12)
  assert.equal(noon.node.props.early, false)
  assert.equal(byClass(noon.drawn, 'bt-morrow').length, 0)
  // At eight in the evening it is on the page at once, from what /api/today already knew.
  const evening = day(20)
  assert.equal(evening.node.props.early, true)
  const [morrow] = byClass(evening.drawn, 'bt-morrow')
  assert.equal(textOf(all(morrow, (n) => n.type === 'h3')[0]), 'ui.manana')
  const lineOf = (section: any) => textOf(drawn(section, 'DayLine')[0])
  assert.match(lineOf(morrow), /Vuelo a Tenerife/)
  assert.match(lineOf(morrow), /Barajas T4/)
  assert.doesNotMatch(lineOf(morrow), /Clase de cerámica/)
  // When the days ahead arrive, tomorrow is theirs: her Reminders are there too, and it is not listed twice.
  const full = { pending: false, days: [{ date: '2026-11-24', items: [{ kind: 'reminder', title: 'Llevar el pasaporte', at: new Date(2026, 10, 24, 7, 0).toISOString() }, { kind: 'event', title: 'Vuelo a Tenerife', at: new Date(2026, 10, 24, 9, 40).toISOString() }] }, { date: '2026-11-26', items: [{ kind: 'event', title: 'Dentista', at: new Date(2026, 10, 26, 16, 30).toISOString() }] }] }
  const read = day(20, full)
  assert.match(lineOf(byClass(read.drawn, 'bt-morrow')[0]), /Llevar el pasaporte.*Vuelo a Tenerife/)
  // A tomorrow that the full read finds empty is not on the page (what was known before is not kept beside it).
  const empty = day(20, { pending: false, days: [full.days[1]] })
  assert.equal(byClass(empty.drawn, 'bt-morrow').length, 0)
})

test('the morning brief is linked from the agenda and leaves after eighteen hours', () => {
  const today = { ...aDay, brief: { id: 'b', headline: 'Hoy comes con Lucía', weather: '18° y despejado', needsYou: [] } }
  const page = (hour: number) => bitacora(today, store(), new Date(2026, 10, 23, hour).getTime()).tree
  assert.match(textOf(byClass(page(10), 'bt-brief')[0]), /Hoy comes con Lucía/)
  assert.doesNotMatch(textOf(byClass(page(10), 'bt-mast')[0]), /Hoy comes con Lucía/)
  assert.equal(byClass(page(20), 'bt-brief').length, 0)
})

test('a watch waiting between checks opens its own result from the Logbook without claiming to be running', () => {
  const item = { id: 'one', agentId: 'a', title: 'Check flights', enabled: true, originConversationId: 'main',
    conversationId: 'room', schedule: { type: 'watch', minutes: 10, command: 'PRIVATE_FIXTURE' } }
  const today = { agenda: [], done: [], running: [], agendaPending: false, upcoming: [
    item, ...[{ incognito: true }, { bank: 1 }, { own: true }, { enabled: false }, { conversationId: 'main' }, { conversationId: null }, { schedule: { type: 'once' } }].map((x, index) => ({ ...item, title: 'PRIVATE_FIXTURE', conversationId: 'other' + index, ...x })),
  ] }
  const view = bitacora(today, {})
  const section = byClass(view.tree, 'bt-live')[0]
  const watched = (page: typeof view): any[] => all(byClass(page.tree, 'bt-live')[0], (n) => !!n.props?.asked).flatMap((n) => n.props.asked)
  assert.deepEqual(plain(watched(view).map((w) => [w.id, w.title, w.when])), [['one', 'Check flights', 'Every 10 min']])
  assert.doesNotMatch(textOf(section), /ui.nadaEntreManos/, 'there is something')
  assert.deepEqual(view.opened, [])
  watched(view)[0].open()
  assert.deepEqual(view.opened, ['room'])
  assert.equal(watched(bitacora(today, { running: { room: 'a' } })).length, 0)
  assert.equal(watched(bitacora(today, { settings: { paused: true } })).length, 0)
  // What Faro told her it would look at is there too, and leads to where it told her while that is still there.
  const look = { id: 'chk_1', title: 'Tickets for the Liceu', what: 'See whether they are out', dueAt: '20:00', agentId: 'a', conversationId: 'chat' }
  const own = { on: false, things: 0, watched: [], promised: [look, { ...look, id: 'chk_2', title: '', conversationId: undefined }] }
  const promised = bitacora({ ...today, upcoming: [], own }, {})
  assert.deepEqual(plain(watched(promised).map((w) => [w.id, w.title, w.when, !!w.open])), [
    ['chk_1', 'Tickets for the Liceu', 'At 20:00 · See whether they are out', true],
    ['chk_2', 'See whether they are out', 'At 20:00', false],
  ])
  watched(promised)[0].open()
  assert.deepEqual(promised.opened, ['chat'])
  assert.equal(watched(bitacora({ ...today, upcoming: [], own }, { settings: { paused: true } })).length, 0)
})

test('an empty day distinguishes attention, live tasks and calendar permission', () => {
  const quiet = { agenda: [], done: [{ id: 'd1', at: '2026-11-23T09:00:00Z', kind: 'memory', text: 'Aprendí 2 cosas sobre ti', parts: ['m1'] }], running: [], agendaPending: false }
  const tree = bitacoraWith(quiet, [])
  assert.match(textOf(byClass(tree, 'bt-attention')[0]), /ui\.sinPendientesBitacora/)
  assert.match(textOf(byClass(tree, 'bt-live')[0]), /ui\.nadaEntreManos/)
  assert.match(textOf(byClass(tree, 'bt-side')[0]), /ui\.diaLibre/)
  assert.doesNotMatch(textOf(tree), /Aprendí 2 cosas/, 'history is not rendered until opened')
  const unread = bitacoraWith({ ...quiet, calendarPermission: 'off' }, [])
  assert.match(textOf(byClass(unread, 'bt-side')[0]), /ui\.sinCalendario/)
  assert.doesNotMatch(textOf(unread), /ui\.diaLibre/)
})

test('before the day is read, show loading and existing questions without claiming an empty day', () => {
  const tree = bitacoraWith(null, [])
  assert.match(textOf(tree), /ui\.mirandoDia/)
  assert.doesNotMatch(textOf(tree), /ui\.(sinPendientesBitacora|diaLibre)/)
  const waiting = bitacora(null, store({ asks: [{ id: 'ask_1' }] })).tree
  assert.equal(byClass(waiting, 'bt-priority').length, 1)
  assert.doesNotMatch(textOf(waiting), /ui\.sinPendientesBitacora/)
})

test('a day with appointments but an unread calendar says so instead of «Tu día está libre»', () => {
  const told: unknown[] = [{ id: 'ntf_1', at: '', title: 'x' }]
  const side = (today: unknown) => textOf(byClass(bitacoraWith(today, told), 'bt-side')[0])
  assert.match(side({ agenda: [], done: [], running: [] }), /ui\.diaLibre/)
  assert.match(side({ agenda: [], done: [], running: [], calendarPermission: 'off' }), /ui\.sinCalendario/)
  assert.match(side({ agenda: [], done: [], running: [], agendaPending: true }), /ui\.mirandoDia/)
})

test('offline shows the cache time and does not present an old running task as live', () => {
  const readAt = new Date(2026, 10, 23, 10, 41).getTime()
  const stale = bitacora(aDay, store({ running: { cnv_1: 'agt_1' } }), undefined, { online: false, readAt })
  assert.match(textOf(byClass(stale.tree, 'bt-status')[0]), /ui\.sinConexionDesde\(12:00\)/)
  assert.equal(byClass(stale.tree, 'bt-running').length, 0)
  assert.match(textOf(byClass(stale.tree, 'bt-live')[0]), /ui\.actividadSinConexionBitacora/)
  const fresh = bitacora(aDay, store(), undefined, { online: true, readAt })
  assert.equal(byClass(fresh.tree, 'bt-status').length, 0)
  // The coast's film heads the page, its lantern lit only while the base answers (art/CoastFilm.tsx).
  for (const [{ tree }, lit] of [[stale, false], [fresh, true]] as const) {
    const header = byClass(tree, 'bt-mast')[0]
    const films = all(header, (n) => n.type?.stub === 'CoastFilm')
    assert.equal(films.length, 1)
    assert.equal(films[0].props.lit, lit)
    assert.equal(films[0].props.working, false)
    assert.equal(byClass(header, 'bt-mark').length, 0)
  }
})

test('on the phone, while the link comes back the page keeps what it read and says nothing; out of reach it says so, with its ways out', () => {
  const readAt = new Date(2026, 10, 23, 10, 41).getTime()
  const lantern = (tree: unknown) => all(byClass(tree, 'bt-mast')[0], (n) => n.type?.stub === 'CoastFilm')[0].props
  // Coming back (api/link.ts settling, slow): the socket is down, the page is as it was.
  for (const link of ['settling', 'slow'] as const) {
    const { tree } = bitacora(aDay, store({ running: { cnv_1: 'agt_1' } }), undefined, { online: false, readAt, link })
    assert.equal(byClass(tree, 'bt-status').length, 0, `${link}: no word about the link`)
    assert.doesNotMatch(textOf(tree), /ui\.(sinConexion|actividadSinConexionBitacora|pendientesSinConfirmarBitacora)/, link)
    assert.equal(byClass(tree, 'bt-running').length, 1, `${link}: what it last read is still there`)
    assert.deepEqual(plain(lantern(tree)), { lit: true, working: false }, `${link}: lit, but not turning as if confirmed`)
  }
  // Out of reach: one line, its ways out beside it, and nothing presented as live. A screen reader hears it once,
  // from App.tsx: this line has no live role of its own.
  const away = bitacora(aDay, store({ running: { cnv_1: 'agt_1' } }), undefined, { online: false, readAt, link: 'away' }).tree
  const status = byClass(away, 'bt-status')[0]
  assert.match(textOf(status), /ui\.sinConexionDesde\(12:00\)/)
  assert.equal(status.props.role, undefined)
  assert.equal(byClass(status, 'bt-away').length, 1, '«Reintentar» and another base')
  // The cover of the phone's shows none of what was read: it gives it no hour.
  const cover = bitacora(aDay, store(), undefined, { phone: true, online: false, readAt, link: 'away' }).tree
  assert.match(textOf(byClass(cover, 'bt-status')[0]), /^ui\.sinConexion(?!Desde)/)
  // On a Faro Server base (the store's host) the same line names the base.
  const base = byClass(bitacora(aDay, store({ running: { cnv_1: 'agt_1' }, host: 'server' }), undefined, { online: false, readAt, link: 'away' }).tree, 'bt-status')[0]
  assert.match(textOf(base), /ui\.sinConexionConTuBaseEstoEsDe\(12:00\)/)
  assert.doesNotMatch(textOf(base), /ui\.sinConexionDesde/)
  assert.equal(byClass(away, 'bt-running').length, 0)
  assert.deepEqual(plain(lantern(away)), { lit: false, working: false })
  // Live and at work: the lantern turns.
  const working = bitacora(aDay, store({ running: { cnv_1: 'agt_1' } }), undefined, { online: true, readAt, link: 'live' }).tree
  assert.deepEqual(plain(lantern(working)), { lit: true, working: true })
  assert.equal(byClass(working, 'bt-status').length, 0)
})

test('wide displays set the agenda beside live work and leave history full width', () => {
  const css = read('styles/bitacora.css')
  const wide = css.slice(css.indexOf('@media (min-width: 940px) {'))
  assert.match(wide, /grid-template-columns: minmax\(0, 1\.58fr\) minmax\(0, 1fr\);/)
  assert.match(wide, /\.bt-side \{ grid-column: 2; \}/)
  assert.match(wide, /\.bt-status, \.bt-rest \{ grid-column: 1 \/ -1; \}/)
})

function notices() {
  const dismissed: string[] = []
  const sweeps: string[][] = []
  let open = false
  const tick = (p: any) => ({ type: 'ControlArt', props: p })
  const mod = load('ui/Notices.tsx', {
    react: { useEffect: () => {}, useState: (v: unknown) => [v, () => {}] },
    '../ajustes/acts.ts': { setPaused: async () => {} },
    '../ajustes/doing.ts': { useAct: () => ({ run: async () => {} }) },
    '../api/notifications.ts': { openTap: () => {}, dismissNotice: (id: string) => dismissed.push(id), dismissNotices: (ids: string[]) => sweeps.push(ids) },
    '../api/notices/rules.ts': rules,
    '../api/store.ts': { holdToasts: () => {}, useStore: () => false },
    '../art/ControlArt.tsx': { ControlArt: tick },
    '../fmt.ts': { clock: () => '10:00', dayShort: () => '22 nov' },
    '../i18n/index.ts': { t: (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k) },
    './Icon.tsx': { Icon: (p: any) => ({ type: 'Icon', props: p }) },
    './Learned.tsx': { Learned: () => null },
  })
  const line = (i: number, urgent = false) => ({ id: `ntf_${i}`, at: '', title: `Aviso ${i}`, body: '', urgent, tap: {} })
  // The page holds whether the list is unfolded (only what is drawn counts as seen): here, this variable.
  const draw = (lines: unknown[]) => mod.Told({ lines, all: open, onAll: (next: boolean) => void (open = next) })
  return { mod, line, draw, dismissed, sweeps, tick }
}

test('many notices fold after the first few; the urgent ones never fold away', () => {
  const { line } = notices()
  assert.equal(TOLD_COLLAPSE, 4)
  assert.equal(TOLD_WHOLE, 6)
  // Hiding one or two lines behind a tap saves nothing: up to six are simply shown.
  const few = [line(1), line(2), line(3), line(4), line(5), line(6)]
  assert.deepEqual(toldShown(few, false), few)
  const many = [line(1), line(2), line(3), line(4), line(5), line(6, true), line(7)]
  assert.deepEqual(toldShown(many, false).map((l) => l.id), ['ntf_1', 'ntf_2', 'ntf_3', 'ntf_4', 'ntf_6'])
  assert.equal(toldShown(many, true).length, 7)
})

test('«Ver todo» opens the rest and says how many there are; «Marcar todo como leído» clears them in one go', () => {
  const { line, draw, dismissed, sweeps } = notices()
  const many = Array.from({ length: 9 }, (_, i) => line(i + 1))
  let tree = draw(many)
  assert.equal(byClass(tree, 'told-line').length, 4)
  const more = byClass(tree, 'bt-more')[0]
  assert.equal(textOf(more), 'ui.verTodo:{"n":9}')
  assert.equal(more.props['aria-expanded'], false)
  more.props.onClick()
  tree = draw(many)
  assert.equal(byClass(tree, 'told-line').length, 9)
  assert.equal(textOf(byClass(tree, 'bt-more')[0]), 'ui.mostrarMenos')

  byClass(tree, 'told-all')[0].props.onClick()
  assert.deepEqual(plain(sweeps), [many.map((l) => l.id)])
  assert.deepEqual(dismissed, [], 'one sweep, not nine separate dismissals')
})

test('one or two notices need neither: no «Ver todo» and no «Marcar todo como leído»', () => {
  const { line, draw } = notices()
  const tree = draw([line(1), line(2)])
  assert.equal(byClass(tree, 'told-line').length, 2)
  assert.equal(byClass(tree, 'bt-more').length, 0)
  assert.equal(byClass(tree, 'told-all').length, 0)
  assert.equal(draw([]), null)
  // Six: all on the page, with «Marcar todo como leído» and nothing to unfold.
  const six = draw(Array.from({ length: 6 }, (_, i) => line(i + 1)))
  assert.equal(byClass(six, 'told-line').length, 6)
  assert.equal(byClass(six, 'bt-more').length, 0)
  assert.equal(byClass(six, 'told-all').length, 1)
})

test('a line of «Te aviso»: the chat under an answer, how many stand behind it, and what a digest bundled', () => {
  const { draw, tick } = notices()
  const answer = { id: 'ntf_a', at: '', title: 'Ya hice el check-in.', body: '', where: 'Viaje a Tenerife', answers: 3, urgent: false, tap: {} }
  const digest = { id: 'ntf_d', at: '', title: 'Mientras dormías', body: '', items: ['El abono caduca el viernes', 'Mañana llueve en Tenerife'], still: true, urgent: false, tap: {} }
  const tree = draw([answer, digest])
  const [first, second] = byClass(tree, 'told-line')
  assert.equal(textOf(byClass(first, 'told-where')[0]), 'Viaje a Tenerife · avisos.nRespuestas:{"n":3}')
  assert.equal(first.type, 'button', 'a line that leads to its chat is touched whole')
  // The digest is read right here: its items are on the page, and the line is words, not a button to nowhere.
  assert.equal(second.type, 'div')
  assert.deepEqual(byClass(second, 'told-items')[0].props.children.map(textOf), ['El abono caduca el viernes', 'Mañana llueve en Tenerife'])
  // Each line keeps its own small «visto»: a drawn tick with its words for a screen reader.
  const ticks = byClass(tree, 'told-dismiss')
  assert.equal(ticks.length, 2)
  assert.equal(ticks[0].props.title, 'avisos.marcarVisto')
  assert.equal(ticks[0].props['aria-label'], ticks[0].props.title + ': Ya hice el check-in.')
  assert.equal(all(ticks[0], (n) => n.type === tick)[0].props.name, 'picked')
})

/** `api/notifications.ts` with its world stubbed: what `/api/today` answered, what the store holds, what the Mac was told. */
function notifications(o: { handoffs?: { conversationId: string }[] } = {}) {
  const posts: { path: string; body: any }[] = []
  const bumps: string[] = []
  const effects: (() => void)[] = []
  const state = { asks: [], handoffs: o.handoffs ?? [], agents: [] }
  const touches = new Set<(e: { type: string }) => void>()
  const mod = load('api/notifications.ts', {
    // The page is in front (the store of «is it facing her» answers with its own snapshot).
    react: { useEffect: (f: () => void) => void effects.push(f), useSyncExternalStore: (_sub: unknown, get: () => unknown) => get() },
    '../i18n/index.ts': { t: (k: string) => k },
    './asks.ts': { readDigest: (raw: any) => raw?.digest ?? null },
    './notices/iphone.ts': { handled: () => {} },
    './notices/rules.ts': rules,
    './platform.ts': { platform: 'desktop', noticeProof: () => '' },
    './store.ts': {
      api: () => ({ post: async (path: string, body: unknown) => void posts.push({ path, body }) }),
      bump: (what: string) => void bumps.push(what),
      getState: () => state,
      hasClient: () => true,
      useStore: (f: any) => f(state),
    },
  }, { document: { hasFocus: () => true, visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} }, window: { addEventListener: (_type: string, f: (e: { type: string }) => void) => touches.add(f), removeEventListener: (_type: string, f: (e: { type: string }) => void) => touches.delete(f) }, localStorage: { getItem: () => null, setItem: () => {} } })
  /** The lines the page gets, and which notices that drawing marked as seen, with her at the window. */
  const told = (today: unknown, all = false, visible = true) => {
    effects.length = 0
    posts.length = 0
    const lines = mod.useTold(today, all, visible)
    for (const run of effects) run()
    for (const touch of touches) touch({ type: 'keydown' })
    return { lines, seen: posts.filter((x) => x.path === '/api/notifications/seen' && !x.body.read).flatMap((x) => plain(x.body.ids)) as string[] }
  }
  const go = (place: string) => {
    effects.length = 0
    mod.useNotices(place, false)
    effects[0]?.()
  }
  return { mod, posts, bumps, told, go }
}

test('seeing several notices at once is one call to the Mac and one repaint', () => {
  const { mod, posts, bumps } = notifications()
  mod.dismissNotices(['ntf_a', '', 'ntf_b', 'ntf_c'])
  assert.deepEqual(plain(posts), [{ path: '/api/notifications/seen', body: { ids: ['ntf_a', 'ntf_b', 'ntf_c'], read: true, away: true } }])
  assert.deepEqual(bumps, ['notifications'])
  // One alone goes the same way, and nothing at all asks nothing.
  mod.dismissNotice('ntf_d')
  mod.dismissNotices([])
  assert.equal(posts.length, 2)
  assert.deepEqual(plain(posts[1].body), { ids: ['ntf_d'], read: true, away: true })
})

const notice = (i: number, patch: Record<string, unknown> = {}) => ({ id: `ntf_${i}`, title: `Aviso ${i}`, body: 'x', kind: 'notice', createdAt: `2026-11-23T10:${String(59 - i).padStart(2, '0')}:00.000Z`, ...patch })

test('only what the page draws counts as seen: what waits behind «Ver todo» is not marked by a page that never showed it', () => {
  const { told } = notifications()
  const today = { notifications: Array.from({ length: 9 }, (_, i) => notice(i + 1, i === 7 ? { urgency: 'high' } : {})) }
  const folded = told(today)
  assert.equal(folded.lines.length, 9, 'the page still gets every line: it says how many there are')
  // Four lines are drawn: the urgent one (it goes first) and the three newest. The other five were never on screen.
  assert.deepEqual(folded.seen.sort(), ['ntf_1', 'ntf_2', 'ntf_3', 'ntf_8'])
  // Unfolded, the rest are drawn and seen.
  const open = told(today, true)
  assert.deepEqual(open.seen.sort(), ['ntf_4', 'ntf_5', 'ntf_6', 'ntf_7', 'ntf_9'])
})

test('Logbook index exposes the unread state without saying a notice was seen', () => {
  const { told, go } = notifications()
  const today = { notifications: [notice(1)] }
  const index = told(today, false, false)
  assert.equal(index.lines[0].unread, true)
  assert.deepEqual(index.seen, [])
  go('faro')
  assert.deepEqual(told(today).seen, [], 'the previous panel cannot mark notices from an inactive place')
  go('bitacora')
  assert.deepEqual(told(today, false, false).seen, [], 'returning to the index stays quiet')
  assert.deepEqual(told(today).seen, ['ntf_1'], 'opening Needs attention records the rendered notice')
  const backToIndex = told(today, false, false)
  assert.equal(backToIndex.lines[0].unread, false)
  assert.deepEqual(backToIndex.seen, [])
})

test('today’s digest is a line of «Te aviso» with what it bundled, after what is urgent and until she ticks it', () => {
  const { mod, told } = notifications()
  const digest = { id: 'ntf_dig', title: 'Mientras dormías', body: 'Te esperaban 2 avisos', items: [{ kind: 'notice', id: 'n1', title: 'El abono caduca el viernes' }, { kind: 'routine', id: 'r1', title: 'Resumen de la semana' }], createdAt: '2026-11-23T07:00:00.000Z', read: false }
  const today = { notifications: [notice(1), notice(2, { urgency: 'high' })], digest }
  const { lines, seen } = told(today)
  assert.deepEqual(plain(lines.map((l: any) => l.id)), ['ntf_2', 'ntf_dig', 'ntf_1'])
  const row = lines[1]
  assert.equal(row.title, 'Mientras dormías')
  assert.deepEqual(plain(row.items), ['El abono caduca el viernes', 'Resumen de la semana'])
  assert.equal(row.still, true)
  assert.equal(row.body, '', 'its items say it: the summary sentence is not repeated')
  assert.ok(seen.includes('ntf_dig'), 'drawn here, it counts as seen (and what it bundled with it)')
  // A digest with nothing bundled (the morning brief's own words) says its body.
  assert.equal(told({ notifications: [], digest: { ...digest, id: 'ntf_dig2', items: [] } }).lines[0].body, 'Te esperaban 2 avisos')
  // Read on another device, or ticked here: it is no longer a line.
  assert.equal(told({ notifications: [], digest: { ...digest, read: true } }).lines.length, 0)
  mod.dismissNotice('ntf_dig')
  assert.equal(told({ notifications: [], digest }).lines.length, 0)
})

test('a handoff’s notice is not said twice while its bar is on the page', () => {
  const teToca = notice(1, { title: 'Te toca en tienda.example', thread: 'browser:cnv_1', conversationId: 'cnv_1', urgency: 'high' })
  const other = notice(2, { title: 'Te toca en banco.example', thread: 'browser:cnv_9', conversationId: 'cnv_9', urgency: 'high' })
  const held = notifications({ handoffs: [{ conversationId: 'cnv_1' }] })
  assert.deepEqual(plain(held.told({ notifications: [teToca, other] }).lines.map((l: any) => l.id)), ['ntf_2'])
  // No bar (the handoff of another device has not reached this page): the notice is the only place that says it.
  assert.deepEqual(plain(notifications().told({ notifications: [teToca, other] }).lines.map((l: any) => l.id)), ['ntf_1', 'ntf_2'])
  assert.equal(onItsBar({ thread: 'answer:cnv_1', conversationId: 'cnv_1' }, new Set(['cnv_1'])), false, 'only a handoff’s own notice')
})

test('an answer that waited in a chat reads as what Faro answered, with the chat under it', () => {
  const answer = readNotice({ id: 'ntf_a', kind: 'reply', title: 'Faro terminó', body: 'Ya hice el check-in: asiento 14A, ventanilla.', thread: 'answer:cnv_1', chat: 'Viaje a Tenerife', answers: 3, conversationId: 'cnv_1', agentId: 'agt_1', createdAt: '2026-11-23T09:54:00.000Z' })!
  assert.equal(answer.chat, 'Viaje a Tenerife')
  const line = toldLine(answer)
  assert.equal(line.title, 'Ya hice el check-in: asiento 14A, ventanilla.')
  assert.equal(line.body, '')
  assert.equal(line.where, 'Viaje a Tenerife', 'the chat says where; the sentence above is already Faro’s')
  assert.equal(line.answers, 3)
  assert.deepEqual(line.tap.target, { kind: 'conversation', agentId: 'agt_1', conversationId: 'cnv_1' })
  // A chat that cannot be named (incognito, gone) still says who; one answer alone says no number.
  assert.equal(toldLine({ ...answer, chat: undefined }).where, 'Faro terminó')
  assert.equal(toldLine(readNotice({ ...answer, answers: 1 } as any)!).answers, undefined)
  assert.equal(readNotice({ id: 'x', title: 't', answers: 'muchas' })!.answers, undefined)
  // A helper's result and an agent's own notice keep their own words: they are not «an answer in a chat».
  const helper = readNotice({ id: 'ntf_h', kind: 'reply', title: 'Otro: «comparar precios»', body: 'Hecho', conversationId: 'cnv_1', agentId: 'agt_1', createdAt: '' })!
  assert.deepEqual([toldLine(helper).title, toldLine(helper).body, toldLine(helper).where], ['Otro: «comparar precios»', 'Hecho', undefined])
  const own = readNotice({ id: 'ntf_n', title: 'Tu vuelo sale mañana', body: 'A las 9:40.', thread: 'answer:x', createdAt: '' })!
  assert.equal(toldLine(own).title, 'Tu vuelo sale mañana')
  // The name of a chat is outside text like any other: plain, and never long.
  const noisy = readNotice({ id: 'ntf_z', kind: 'reply', title: 'Faro terminó', body: 'x', thread: 'answer:c', chat: `  Viaje\n‮a Tenerife ${'muy '.repeat(40)}`, createdAt: '' })!
  assert.ok(noisy.chat!.length <= 60)
  assert.doesNotMatch(noisy.chat!, /[\n‮]/)
})

test('what asks for her attention goes first; the rest stays as it came', () => {
  const lines = [{ id: 'a', urgent: false }, { id: 'b', urgent: true }, { id: 'c', urgent: false }, { id: 'd', urgent: true }]
  assert.deepEqual(toldOrder(lines).map((l) => l.id), ['b', 'd', 'a', 'c'])
  assert.deepEqual(toldOrder([]), [])
})

// She asked on 7 Dec 2026 for the Logbook's lighthouse to have a touch of light, and for a little light here and
// there in a page she likes monochrome. The light is the lighthouse's own colour and it always means the same: this
// is live, or next, or asks for her now. It is a point, never the colour of her words.
test("the day's line carries one point of light: what is next, lit while it is close", () => {
  // Her own clock, wherever the test runs: noon of her day.
  const noon = new Date(2026, 10, 23, 12, 0, 0)
  const at = (h: number, m = 0) => new Date(2026, 10, 23, h, m).toISOString()
  const marks = (agenda: unknown[]) => {
    const { tree } = bitacora({ agenda, done: [], running: [] }, store(), noon.getTime())
    const [day] = drawn(byClass(tree, 'bt-side')[0], 'DayLine')
    return all(day, (n) => n.type === 'li').map((li) => li.props.className ?? null)
  }
  // Hours away: the next thing takes the quiet point, and only it.
  assert.deepEqual(marks([{ kind: 'event', title: 'Clase de cerámica', at: at(18, 30) }, { kind: 'event', title: 'Cena', at: at(21) }]), ['next', null])
  // Close: it is lit, as it was, and there is no second point after it.
  assert.deepEqual(marks([{ kind: 'event', title: 'Comida con Lucía', at: at(12, 34) }, { kind: 'event', title: 'Cena', at: at(21) }]), ['now', null])
  // What has no hour is never «next»; what is overdue keeps its own light.
  assert.deepEqual(marks([
    { kind: 'reminder', title: 'Enviar el contrato', at: null, overdue: true },
    { kind: 'event', title: 'Cumpleaños de Leo', at: at(0), allDay: true },
    { kind: 'event', title: 'Cena', at: at(21) },
  ]), ['overdue', null, 'next'])
  // A day with nothing ahead has no point of light.
  assert.deepEqual(marks([{ kind: 'event', title: 'Cumpleaños de Leo', at: at(0), allDay: true }]), [null])
  // Tomorrow's lines are not today's: none of them is «next».
  assert.match(readFileSync(new URL('../src/views/Bitacora.tsx', import.meta.url), 'utf8'), /const ahead = live \? items\.findIndex\(/)
})

test("the Logbook's light is the lighthouse's: a point on what is live, next or urgent, and a coast that heads the page", () => {
  const css = readFileSync(new URL('../src/styles/bitacora.css', import.meta.url), 'utf8')
  assert.match(css, /\.day \.next::before \{\s*background: var\(--mark-beam\);/)
  assert.match(css, /\.day \.now::before,\s*\.day \.overdue::before \{\s*background: var\(--mark-beam\);\s*box-shadow:[^}]*12px color-mix\(in srgb, var\(--mark-beam\) 55%, transparent\);/)
  assert.match(css, /\.bt-run-line \.work-dot \{[^}]*background: var\(--mark-beam\);/)
  assert.match(css, /\.told li\.is-urgent \.told-words::before \{[^}]*background: var\(--mark-beam\);/)
  // Her words and their hours stay ink: the warm colour does not pass the contrast a small text needs on paper.
  assert.doesNotMatch(css, /(?<![-\w])color: var\(--mark-beam\)/)
  // The coast is a picture at the head of the page: about half its width on a desk, edge to edge on a tall phone;
  // a short or lying phone keeps it beside the name.
  assert.match(css, /\.bt-coast \{[^}]*right: 3%;\s*bottom: \.5rem;\s*width: 48%;\s*height: min\(15\.5vw, 176px\);/)
  const tall = /@media \(min-height: 701px\) and \(max-width: 520px\) and \(orientation: portrait\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
  assert.match(tall, /\.bitacora\[data-phone-book='index'\] \.bt-mast \{ grid-template-columns: minmax\(0, 1fr\);/)
  assert.match(tall, /\.bitacora\[data-phone-book='index'\] \.bt-mast-copy \{ grid-area: 2 \/ 1; \}/)
  assert.match(tall, /\.bitacora\[data-phone-book='index'\] \.bt-coast \{[^}]*--coast-fit: contain;[^}]*grid-area: 1 \/ 1;/)
  // By day the film's light is pastel full enough to be seen as lit; its glass is lit by day and by night, and by
  // night it shines over its own bars as well.
  const film = readFileSync(new URL('../src/art/CoastFilm.tsx', import.meta.url), 'utf8')
  assert.match(film, /const strength = \(p\.dark \? 1 : 0\.9\) \* lit/)
  assert.match(film, /lay\(light\.glass, k, strength \* pose\.lantern\)/)
  assert.match(film, /\/\/ By night the lit glass shines over its own bars as well[^\n]*\n\s+if \(lit && p\.dark\) \{/)
})

test('a focus window follows the clock, drops stale claims offline, and only links an available session', () => {
  const noon = Date.parse('2026-11-23T12:00:00.000Z')
  const minute = 60_000
  const at = (minutes: number) => new Date(noon + minutes * minute).toISOString()
  const related = { kind: 'conversation', agentId: 'agt', conversationId: 'chat', title: 'Catálogo Aurora' }
  const agenda = [{ title: 'Reunión Catálogo Aurora', at: at(30), kind: 'event', related }]
  const margin = { title: 'Preparar propuesta', latestStart: at(30), minutes: 90, deadline: at(120) }
  const book = (minutes: number, online: boolean) =>
    bitacora({ agenda, margin, running: [], done: [] }, { ...store(), conn: online ? 'online' : 'offline' }, noon + minutes * minute, { online }).tree
  const page = book(0, true)
  assert.match(textOf(byClass(page, 'bt-margin')), /ui.inicioLimite/)
  assert.match(textOf(byClass(book(31, true), 'bt-margin')), /ui.sinHueco/)
  assert.equal(byClass(book(120, true), 'bt-margin').length, 0)
  assert.equal(byClass(book(0, false), 'bt-margin').length, 0)
  function links(tree: any) {
    const [day] = all(tree, n => n.type?.name === 'DayLine')
    return byClass(day.type(day.props), 'day-resume')
  }
  assert.equal(links(page).length, 1)
  assert.equal(links(book(0, false)).length, 0)
})
