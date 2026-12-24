// What the app shows of what Faro does by itself (services/own-work.ts): what it is on, what it takes up next, and the
// notebook of each thing, with what she can say from there. Real App, a model that answers what the test says,
// fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent } from './support/faro.ts'
import { until } from './support/wait.ts'
import type { Matter, MatterNews } from '../src/memory/matters.ts'

const { bus } = await import('../src/bus.ts')
const { lookFromNotebook, notebook, ownView, tellNotebook } = await import('../src/services/own-work.ts')
const { inHand: handsOf } = await import('../src/services/today.ts')
const { lookNow, roundTick } = await import('../src/services/round.ts')
const { planCheck } = await import('../src/services/vigia.ts')
const { backgroundConversation, ownWorkNow } = await import('../src/services/pass.ts')

type Faro = Awaited<ReturnType<typeof boot>>
const HOUR = 3_600_000
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
async function faro(t: Parameters<typeof boot>[0]) {
  const f = await boot(t)
  f.app.db.setSetting('rhythm.quiet', { start: hhmm(new Date(Date.now() + 6 * HOUR)), end: hhmm(new Date(Date.now() + 14 * HOUR)) })
  f.app.db.setSetting('round.horizonAt', new Date().toISOString())
  return f
}
function inHand(f: Faro, title: string, over: Partial<MatterNews> = {}): Matter {
  const chat = f.chat(title, [`${title}: estoy con ello`, 'Vale.'], { daysAgo: 1 })
  const m = f.app.conversations.messages(chat)[0]!
  f.app.matters.keep({ news: [{ id: null, title, state: '', turn: 'other', dueAt: null, status: 'open', evidence: m.content, seq: m.seq, newsAt: m.createdAt, category: null, ...over }], gone: [], dropped: [] }, { agentId: f.agent.id, conversationId: chat, tainted: false, bank: 0 })
  const kept = f.app.matters.all(f.agent.id).find((x) => x.title === title)!
  f.app.db.run('UPDATE matters SET created_at = ? WHERE id = ?', m.createdAt, kept.id)
  return f.app.matters.get(kept.id)
}

test('while it is on something the app knows what it is, and what it is doing', async (t) => {
  const f = await faro(t)
  const m = inHand(f, 'Hotel de Lisboa')
  const told: any[] = []
  t.after(bus.subscribe((e) => void (e.type === 'own.work' && told.push(e.work))) as any)
  const during: ReturnType<typeof ownWorkNow>[] = []
  model.reply = (r) => {
    if (!/\[Ronda/.test(sent(r))) return 'NADA'
    during.push(ownWorkNow(f.app))
    return during.length === 1 ? { calls: [{ name: 'memory_search', args: { query: 'hotel Lisboa' } }] } : 'APUNTE: El Memmo tiene sitio.\nVOLVER: en 5 horas'
  }
  await roundTick(f.app)
  const folder = f.app.folders.of(m.id)!
  assert.deepEqual({ ...during[0]!, since: '' }, { conversationId: backgroundConversation(f.app, f.agent.id), kind: 'look', folder: folder.id, of: 'matter', title: 'Hotel de Lisboa', since: '' })
  const step = during[1]!.step
  assert.match(step ?? '', /hotel Lisboa/, 'its last step stays while it thinks')
  assert.deepEqual(told.map((w) => w && [w.title, w.step]), [['Hotel de Lisboa', undefined], ['Hotel de Lisboa', step], null], 'as it begins, at each step and as it ends')
  const after = ownView(f.app)!
  assert.deepEqual([ownWorkNow(f.app), after.things, after.next?.title, after.next?.ref], [undefined, 1, 'Hotel de Lisboa', m.id])
  assert.equal(Math.round((Date.parse(after.next!.at) - Date.now()) / HOUR), 5)
})

test('what already waits is taken up as soon as there is room; with its work off, nothing is promised', async (t) => {
  const f = await faro(t)
  inHand(f, 'Pintar el salón')
  inHand(f, 'Resultados del médico', { category: 'salud' })
  f.app.db.setSetting('round.lastAt', new Date(Date.now() - 10_000).toISOString())
  const { next, things } = ownView(f.app)!
  assert.deepEqual([next!.title, things], ['Pintar el salón', 1], 'what is delicate is not looked after without her')
  // With a model of hers, a minute after the last one at the soonest.
  assert.equal(Math.round((Date.parse(next!.at) - Date.now()) / 60_000), 1)
  f.app.db.setSetting('proactivity', 'observe')
  assert.deepEqual([ownView(f.app)!.on, ownView(f.app)!.next, notebook(f.app, f.app.matters.all(f.agent.id)[0]!.id).on], [false, undefined, false])
})

test('each thing in hand says the last that was found out about it, until she has read it', async (t) => {
  const f = await faro(t)
  const m = inHand(f, 'Hotel de Lisboa')
  const none = inHand(f, 'Pintar el salón')
  const folder = f.app.folders.begin(m)
  f.app.folders.file(folder.id, { text: 'Sin sitio esos días.' })
  f.app.folders.file(folder.id, { text: 'El Memmo tiene sitio a 182 €.', ready: 'Memmo: 182 €\nPestana: 149 €', sources: [{ title: 'Memmo Alfama', url: 'https://memmo.example/alfama' }] })
  f.app.folders.asked(folder.id, '¿hay sitio en el Memmo?', true, m.conversationId)
  const row = () => handsOf(f.app).find((h) => h.id === m.id)!.folder!
  assert.deepEqual({ ...row().note, at: '' }, { text: 'El Memmo tiene sitio a 182 €.', at: '', ready: true, fresh: true })
  assert.equal(handsOf(f.app).find((h) => h.id === none.id)!.folder, undefined)

  const book = notebook(f.app, m.id)
  assert.deepEqual(book.notes.map((n) => [n.kind, n.text]), [['asked', '¿hay sitio en el Memmo?'], ['note', 'El Memmo tiene sitio a 182 €.'], ['note', 'Sin sitio esos días.']])
  assert.deepEqual([book.notes[0]!.had, book.notes[1]!.ready, book.notes[1]!.sources], [true, 'Memmo: 182 €\nPestana: 149 €', [{ title: 'Memmo Alfama', url: 'https://memmo.example/alfama' }]])
  assert.equal(book.matter!.conversationId, m.conversationId)
  assert.deepEqual(notebook(f.app, folder.id), book, 'a notice opens it by its folder')

  assert.equal(book.seen, 0)
  tellNotebook(f.app, m.id, { seen: book.notes[0]!.seq })
  assert.equal(row().note!.fresh, undefined)
  f.app.folders.file(folder.id, { text: 'Bajó a 170 €.' })
  assert.equal(row().note!.fresh, true)
  // One she has not looked at yet has a notebook too, with nothing in it.
  assert.deepEqual([notebook(f.app, none.id).folder, notebook(f.app, none.id).notes], [undefined, []])
  assert.throws(() => notebook(f.app, 'mat_nada'), /ya no está/)
})

test('she says to leave it: Faro does not go back to it by itself, and what it had planned about it goes; and she can take it up again', async (t) => {
  const f = await faro(t)
  const m = inHand(f, 'Hotel de Lisboa')
  const other = inHand(f, 'Pintar el salón')
  const soon = (h: number) => new Date(Date.now() + h * HOUR).toISOString()
  planCheck(f.app, { agentId: f.agent.id, conversationId: m.conversationId, when: soon(5), reason: 'Hotel de Lisboa', what: 'si baja el precio del hotel de Lisboa', private: true })
  assert.deepEqual(notebook(f.app, m.id).planned.map((c) => c.what), ['Hotel de Lisboa'])
  assert.deepEqual(notebook(f.app, other.id).planned, [])
  const left = tellNotebook(f.app, m.id, { status: 'rest' })
  assert.deepEqual([left.folder!.resting, left.planned], [true, []])
  assert.equal(ownView(f.app)!.next!.title, 'Pintar el salón')
  assert.equal(tellNotebook(f.app, m.id, { status: 'on' }).folder!.resting, false)
})

test('«míralo ya» goes first, when what it is on ends; never into what is delicate, nor while it is paused', async (t) => {
  const f = await faro(t)
  const first = inHand(f, 'Hotel de Lisboa')
  const mine = inHand(f, 'Pintar el salón')
  const health = inHand(f, 'Resultados del médico', { category: 'salud' })
  let go = () => {}
  const held = new Promise<void>((r) => (go = r))
  const looks: string[] = []
  model.reply = async (r) => {
    if (!/\[Ronda/.test(sent(r))) return 'NADA'
    looks.push(/^«Hotel de Lisboa»/m.test(sent(r)) ? 'hotel' : 'salón')
    if (looks.length === 1) await held
    return 'APUNTE: Visto.'
  }
  const on = lookNow(f.app, f.app.folders.begin(first))
  await until(() => looks.length === 1)
  assert.equal(lookFromNotebook(f.app, mine.id).waiting, true)
  go()
  await on
  await roundTick(f.app)
  assert.deepEqual(looks, ['hotel', 'salón'])
  assert.equal(notebook(f.app, mine.id).waiting, undefined)
  assert.equal(notebook(f.app, health.id).matter!.hersAlone, true)
  assert.throws(() => lookFromNotebook(f.app, health.id), /delicado/)
  f.app.db.setSetting('paused', true)
  assert.throws(() => lookFromNotebook(f.app, mine.id), /en pausa/)
  assert.equal(ownView(f.app)!.on, false)
})

test('what it keeps an eye on by itself, the newest found first; what is of no interest to her goes with its notes', async (t) => {
  const f = await faro(t)
  const watch = (title: string) => f.app.folders.watch(f.agent.id, { title, why: 'Le gusta', ref: 'r1', every: 1440, nextAt: new Date(Date.now() + HOUR).toISOString() })
  const flights = watch('Vuelos a Lisboa')
  const show = watch('Exposición de Sorolla')
  f.app.folders.file(show.id, { text: 'Abre el 3 de febrero.' })
  assert.deepEqual(ownView(f.app)!.watched.map((w) => [w.title, w.note?.text]), [['Exposición de Sorolla', 'Abre el 3 de febrero.'], ['Vuelos a Lisboa', undefined]])
  tellNotebook(f.app, flights.id, { status: 'no' })
  assert.deepEqual(ownView(f.app)!.watched.map((w) => w.title), ['Exposición de Sorolla'])
})

test('that something is of no interest to her stands when she says it while Faro is looking at it: nothing of that look is kept', async (t) => {
  const f = await faro(t)
  const flights = f.app.folders.watch(f.agent.id, { title: 'Vuelos a Lisboa', why: 'Le gusta', ref: 'r1', every: 1440, nextAt: new Date().toISOString() })
  model.reply = (r) => {
    if (!/\[Ronda/.test(sent(r))) return 'NADA'
    tellNotebook(f.app, flights.id, { status: 'no' })
    return 'APUNTE: Han bajado a 60 €.\nVOLVER: no'
  }
  await lookNow(f.app, flights)
  assert.deepEqual([f.app.folders.get(flights.id).status, f.app.folders.notes(flights.id), ownView(f.app)!.watched], ['no', [], []])
})

test('what it told her it would look at is said, with where it told her; what it planned by itself, or is about one thing in hand, is not', async (t) => {
  const f = await faro(t)
  inHand(f, 'Hotel de Lisboa')
  const chat = f.chat('Conciertos', ['Avísame cuando salgan las entradas del Liceu', 'Lo miro esta tarde.'])
  let hours = 0
  const plan = (reason: string, what: string, over: Partial<Parameters<typeof planCheck>[1]> = {}) =>
    planCheck(f.app, { agentId: f.agent.id, conversationId: chat, when: new Date(Date.now() + ++hours * HOUR).toISOString(), reason, what, private: false, ...over }).check
  const tickets = plan('Entradas para el Liceu', 'Mirar si han salido')
  plan('El precio del horno', 'Mirar si ha bajado', { private: true })
  const hotel = plan('El hotel de Lisboa', 'Mirar si el hotel de Lisboa tiene sitio')
  f.app.db.run('UPDATE checks SET bank = 2 WHERE id = ?', plan('El recibo del seguro', 'Mirar si se ha cobrado').id)
  assert.deepEqual(ownView(f.app)!.promised, [{ id: tickets.id, title: 'Entradas para el Liceu', what: 'Mirar si han salido', dueAt: tickets.dueAt, repeat: null, conversationId: chat, agentId: f.agent.id }])
  assert.deepEqual(notebook(f.app, f.app.matters.all(f.agent.id)[0]!.id).planned.map((p) => p.id), [hotel.id])
  // Its conversation gone, the promise stands and leads nowhere.
  f.app.db.run('UPDATE checks SET conversation_id = NULL WHERE id = ?', tickets.id)
  assert.equal(ownView(f.app)!.promised[0]!.conversationId, undefined)
})
