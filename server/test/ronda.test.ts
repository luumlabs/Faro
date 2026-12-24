// The round (services/round.ts): what Faro looks into by itself, one thing at a time, when it comes back and what it
// does with what it finds. Real App, a model that answers what the test says, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent, type Reply } from './support/faro.ts'
import { until } from './support/wait.ts'
import type { ChatRequest } from '../src/providers/types.ts'
import type { Matter, MatterNews } from '../src/memory/matters.ts'

const { gap, lookNow, nextLook, noteWhetherReady, roundTick, waiting } = await import('../src/services/round.ts')
const { createAsk } = await import('../src/services/attention.ts')
const { heldBack, savesBattery } = await import('../src/services/means.ts')
const { reportAvailability } = await import('../src/services/availability.ts')
const { backgroundConversation } = await import('../src/services/pass.ts')
const { markWoke } = await import('../src/services/rhythm.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { bus } = await import('../src/bus.ts')
PROVIDERS.push({
  ...PROVIDERS.find((p) => p.id === 'fake-faro')!, id: 'fake-pago', auth: 'api-key', defaultBaseUrl: 'https://pago.invalid/v1',
  models: async () => [{ id: 'm', tools: true, vision: false, pricing: { input: 2, output: 10 } }],
} as any)

type Faro = Awaited<ReturnType<typeof boot>>
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const localDay = (inMs: number) => {
  const d = new Date(Date.now() + inMs)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/** Her quiet hours, from now: she is up unless they have begun. */
const quiet = (f: Faro, fromMs: number, toMs: number) => f.app.db.setSetting('rhythm.quiet', { start: hhmm(new Date(Date.now() + fromMs)), end: hhmm(new Date(Date.now() + toMs)) })

async function faro(t: Parameters<typeof boot>[0]) {
  const f = await boot(t)
  quiet(f, 6 * HOUR, 14 * HOUR)
  return f
}

/** Something in hand since a chat of some time ago. */
function inHand(f: Faro, title: string, over: Partial<MatterNews> & { hours?: number } = {}): Matter {
  const { hours = 2, ...rest } = over
  const chat = f.chat(title, [`${title}: estoy con ello`, 'Vale.'], { daysAgo: hours / 24 })
  const m = f.app.conversations.messages(chat)[0]!
  f.app.matters.keep({ news: [{ id: null, title, state: '', turn: 'other', dueAt: null, status: 'open', evidence: m.content, seq: m.seq, newsAt: m.createdAt, category: null, ...rest }], gone: [], dropped: [] }, { agentId: f.agent.id, conversationId: chat, tainted: false, bank: 0 })
  const kept = f.app.matters.all(f.agent.id).find((x) => x.title === title)!
  f.app.db.run('UPDATE matters SET created_at = ? WHERE id = ?', m.createdAt, kept.id)
  return f.app.matters.get(kept.id)
}
const looks = () => model.calls.filter((r) => /\[Ronda/.test(sent(r)))
/** What the round does now, or that much later. It has just looked at the horizon: these tests are about the rest. */
const go = async (f: Faro, laterMs = 0) => {
  const at = new Date(Date.now() + laterMs)
  f.app.db.setSetting('round.horizonAt', at.toISOString())
  return roundTick(f.app, at)
}
const names = (f: Faro, at = new Date()) => waiting(f.app, f.agent.id, at).map((s) => s.matter?.title ?? s.folder?.title ?? s.kind)
/** Its next look at this, from then on: her tomorrow is prepared before it at night. Returns when it was. */
async function next(f: Faro, folderId: () => string, laterMs: number): Promise<number> {
  const tried = () => { const x = f.app.folders.find(folderId()); return x ? x.looks + x.failures : 0 }
  for (const before = tried(); tried() === before; laterMs += 5 * MIN) await go(f, laterMs)
  return laterMs - 5 * MIN
}
/** What the model says once it has used these tools, one per step. */
const after = (calls: { name: string; args?: unknown }[], text: string) => {
  let step = 0
  return (r: ChatRequest): Reply => (!/\[Ronda/.test(sent(r)) ? 'NADA' : step < calls.length ? { calls: [calls[step++]!] } : text)
}

test('with nothing to answer to, it takes up what the two have in hand, keeps what it finds and comes back when it said', async (t) => {
  const f = await faro(t)
  const m = inHand(f, 'Hotel de Lisboa', { state: 'Duda entre el Memmo y el Pestana', turn: 'person', dueAt: localDay(5 * DAY) })
  const events: string[] = []
  t.after(bus.subscribe((e) => void (e.type === 'folders.updated' && events.push(e.type))) as any)
  const back = new Date(Date.now() + 3 * HOUR)
  model.reply = after([{ name: 'memory_search', args: { query: 'hotel Lisboa' } }], [
    'APUNTE: El Memmo tiene sitio esos días a 182 € la noche; el Pestana, a 149 €. Falta que elija.',
    'LISTO: Memmo Alfama: 182 €, con desayuno.',
    'Pestana Palace: 149 €, sin él.',
    `VOLVER: ${localDay(3 * HOUR)} ${hhmm(back)}`,
    'MIRAR: si el Pestana baja de precio',
  ].join('\n'))
  const res = await go(f)
  assert.equal(res!.status, 'acted')
  const order = sent(looks()[0])
  assert.match(order, /\[Ronda · algo que tenéis entre manos\]/)
  assert.match(order, /«Hotel de Lisboa»: «Duda entre el Memmo y el Pestana»/)
  assert.match(order, /solo mira: no borras, no envías/)
  const folder = f.app.folders.of(m.id)!
  assert.deepEqual([folder.looks, folder.empty, folder.nextWhat], [1, 0, 'si el Pestana baja de precio'])
  assert.equal(hhmm(new Date(folder.nextAt!)), hhmm(back))
  const [note] = f.app.folders.notes(folder.id)
  assert.equal(note!.text, 'El Memmo tiene sitio esos días a 182 € la noche; el Pestana, a 149 €. Falta que elija.')
  assert.equal(note!.ready, 'Memmo Alfama: 182 €, con desayuno.\nPestana Palace: 149 €, sin él.')
  assert.equal(f.app.notifications.list().length, 0, 'it found out, and there was no need to call')
  assert.equal(f.app.conversations.messages(backgroundConversation(f.app, f.agent.id), { includeHidden: true }).length, 0, 'its page is clean')
  assert.ok(events.length >= 2, 'whoever shows it knows it began and ended')

  // Nothing else waits until then; then it has in front what it left.
  assert.equal(await go(f, HOUR), undefined)
  model.reply = after([], 'NADA')
  assert.equal((await go(f, 3 * HOUR + MIN))!.status, 'quiet')
  const second = sent(looks().at(-1))
  assert.match(second, /Tus apuntes de esto:\n- [^\n]*: El Memmo tiene sitio[^\n]*\n  Listo:\nMemmo Alfama: 182 €, con desayuno\.\nPestana Palace/, 'with what it left ready, to go on from there')
  assert.match(second, /Ahora querías mirar: si el Pestana baja de precio/)
})

test('a look has in mind all that her memory says of it, and what else the two have in hand', async (t) => {
  const f = await faro(t)
  const m = inHand(f, 'Viaje a Lisboa', { state: 'Falta el hotel', dueAt: localDay(20 * DAY) })
  const flight = inHand(f, 'Cambiar el vuelo de vuelta', { state: 'Espera a su jefa', dueAt: localDay(3 * DAY) })
  inHand(f, 'Resultados del análisis', { category: 'salud' })
  const said = ['prefiere hoteles pequeños', 'va con su hermana Nuria', 'no quiere alquilar coche', 'llega el jueves por la noche', 'quiere cenar pescado junto al río', 'le interesa el museo del azulejo', 'paga con la tarjeta azul', 'necesita estar cerca del metro']
  for (const what of said) f.app.memory.remember({ kind: 'preference', content: `En el viaje a Lisboa ${what}`, agentId: f.agent.id, importance: 2, confidence: 1 } as any)
  model.reply = () => 'NADA'
  lookNow(f.app, f.app.folders.begin(m))
  await until(() => looks().length > 0)
  const order = sent(looks()[0])
  assert.match(order, new RegExp(`tiene las suyas; .* sigue: «Cambiar el vuelo de vuelta» \\(${flight.id}, para el [^)]+\\)\\.`), 'by name, and never what is delicate')
  assert.ok(said.filter((what) => order.includes(what)).length >= 7, order)
  // In a chat with her, only what comes to mind first.
  const talk = await f.say(f.chat('Otra cosa', ['Hola', 'Hola']), 'Cuéntame del viaje a Lisboa')
  assert.ok(said.filter((what) => talk.includes(what)).length <= 5, talk)
})

test('it does not ask her how it went, nor again what she has not answered yet', async (t) => {
  const f = await faro(t)
  inHand(f, 'Cita del dentista', { dueAt: localDay(-DAY), hours: 72 })
  createAsk(f.app, { agentId: f.agent.id, conversationId: null, originConversationId: null, question: '¿Te vale el martes para la revisión?', options: [{ label: 'Sí', then: 'Apúntala' }, { label: 'No', then: 'Busca otro día' }], origin: 'background', tainted: false, foreground: false })
  model.reply = after([], 'APUNTE: nada nuevo')
  await go(f)
  const told = sent(looks()[0]!)
  assert.match(told, /Su fecha ya pasó: [^\n]*sin preguntárselo/)
  assert.match(told, /Preguntas suyas aún abiertas \(no las repitas[^\n]*\n- «¿Te vale el martes para la revisión\?»/)
})

test('what cannot wait rings, and opens what was found; the note knows it was told', async (t) => {
  const f = await faro(t)
  const m = inHand(f, 'Entradas del concierto')
  model.reply = after([{ name: 'notify_user', args: { title: 'Ya hay entradas', body: 'Salieron hoy y quedan pocas.', nivel: 'ahora', por_que_ahora: 'Se agotan hoy' } }], 'APUNTE: Salieron las entradas y se lo dije.')
  await go(f)
  const [notice] = f.app.notifications.list()
  const folder = f.app.folders.of(m.id)!
  assert.deepEqual([notice!.title, notice!.alert, notice!.folder], ['Ya hay entradas', true, folder.id])
  assert.equal(f.app.folders.notes(folder.id)[0]!.told, notice!.id)
  // The next look knows that she has it, and what she did with it.
  f.app.notifications.replace([], '')
  f.app.db.run("UPDATE notifications SET seen_at = ?, read = 1 WHERE id = ?", new Date().toISOString(), notice!.id)
  model.reply = after([], 'NADA')
  await go(f, DAY)
  assert.match(sent(looks().at(-1)), /ya se lo contaste.*Salieron las entradas/)
})

test('at night it goes on, and lets her sleep', async (t) => {
  const f = await faro(t)
  quiet(f, -3 * HOUR, 5 * HOUR)
  inHand(f, 'Entradas del concierto')
  // Her tomorrow comes first: it is prepared once a night.
  model.reply = after([], 'APUNTE: Tienes el dentista a las 9:30 y va a llover: sal a las 9:05.\nLISTO: 9:05 salir con paraguas.')
  assert.deepEqual(names(f), ['day', 'Entradas del concierto'])
  await go(f)
  assert.match(sent(looks()[0]), /\[Ronda · el día que viene\].*Tu persona duerme/)
  assert.deepEqual(names(f, new Date(Date.now() + 10 * MIN)), ['Entradas del concierto'], 'once a night')
  model.reply = after([{ name: 'notify_user', args: { title: 'Ya hay entradas', body: 'Salieron hoy.', nivel: 'ahora', por_que_ahora: 'Se agotan' } }], 'APUNTE: Salieron las entradas.')
  await go(f, 10 * MIN)
  const [notice] = f.app.notifications.list()
  assert.deepEqual([notice!.alert, notice!.held], [false, 'horas tranquilas'])
  // Up before her hour, her day has begun.
  markWoke(f.app.db, new Date())
  inHand(f, 'Comparar seguros')
  await go(f, 20 * MIN)
  assert.match(sent(looks().at(-1)), /\[Ronda · algo que tenéis entre manos\].*Tu persona está despierta/)
})

test('which one is next: what has a date near, what is on Faro, what moved; not what she is talking about now, nor what is delicate or carries her bank data', async (t) => {
  const f = await faro(t)
  inHand(f, 'Pintar el salón', { turn: 'person' })
  inHand(f, 'Comparar seguros', { turn: 'faro' })
  inHand(f, 'Renovar el pasaporte', { turn: 'person', dueAt: localDay(DAY) })
  const health = inHand(f, 'Resultados del médico', { category: 'salud' })
  const bank = inHand(f, 'Hipoteca')
  f.app.db.run('UPDATE matters SET bank = 1 WHERE id = ?', bank.id)
  const old = inHand(f, 'Clases de cerámica', { hours: 40 * 24 })
  assert.deepEqual(names(f), ['Renovar el pasaporte', 'Comparar seguros', 'Pintar el salón'])
  // She is on it: it waits until they have finished.
  const now = f.app.matters.all(f.agent.id).find((m) => m.title === 'Comparar seguros')!
  f.app.conversations.add(now.conversationId, { role: 'user', source: 'mac', content: 'mira también el del coche' })
  assert.deepEqual(names(f), ['Renovar el pasaporte', 'Pintar el salón'])
  // What she left alone, or asked it to leave, only when she says.
  for (const m of [health, bank, old]) assert.equal(names(f).includes(m.title), false)
  const kept = f.app.folders.begin(f.app.matters.all(f.agent.id).find((m) => m.title === 'Pintar el salón')!)
  f.app.folders.set(kept.id, 'rest')
  assert.deepEqual(names(f), ['Renovar el pasaporte'])
})

test('with more in hand than there is room for, everything has its turn: what has waited longest goes before what weighs more', async (t) => {
  const f = await faro(t)
  inHand(f, 'Pintar el salón', { turn: 'person', hours: 40 })
  inHand(f, 'Comparar seguros', { turn: 'faro', hours: 3 })
  const watched = f.app.folders.watch(f.agent.id, { title: 'Exposición de Sorolla', why: 'te apetecía verla', ref: 'calendar', every: 2880, nextAt: new Date(Date.now() - 47 * HOUR).toISOString() })
  assert.ok(watched)
  assert.deepEqual(names(f), ['Pintar el salón', 'Exposición de Sorolla', 'Comparar seguros'])
  // A date near goes first, whatever waits.
  inHand(f, 'Renovar el pasaporte', { turn: 'person', dueAt: localDay(DAY) })
  f.app.db.run('UPDATE matters SET created_at = ? WHERE title = ?', new Date(Date.now() - 20 * DAY).toISOString(), 'Comparar seguros')
  assert.deepEqual(names(f), ['Renovar el pasaporte', 'Comparar seguros', 'Pintar el salón', 'Exposición de Sorolla'])
})

/** The hour it says for the next look, as the model writes it. */
const back = (inMs: number) => `VOLVER: ${localDay(inMs)} ${hhmm(new Date(Date.now() + inMs))}`
/** Pays by use, with a price and money to spare: what a look says of the next one is what counts. */
async function paidByUse(f: Faro) {
  await f.app.providers.configure('fake-pago', { apiKey: 'clave-inventada', enabled: true })
  await f.app.providers.models('fake-pago')
  return f.app.agents.update(f.agent.id, { provider: 'fake-pago', model: 'm' })
}
const theirs = (f: Faro, laterMs: number) => names(f, new Date(Date.now() + laterMs)).filter((n) => n !== 'day')

test('near its date it is looked at several times, however far the last look left the next one', async (t) => {
  const f = await faro(t)
  await paidByUse(f)
  const due = new Date(Date.now() + 30 * HOUR)
  inHand(f, 'Vuelo a Tenerife', { dueAt: `${localDay(30 * HOUR)}T${hhmm(due)}` })
  inHand(f, 'Curso de cerámica', { dueAt: localDay(20 * DAY) })
  model.reply = after([], `APUNTE: Sigue a su hora.\n${back(10 * DAY)}`)
  await go(f)
  await go(f, 15 * MIN)
  assert.deepEqual([theirs(f, 5 * HOUR), theirs(f, 6 * HOUR + 30 * MIN)], [[], ['Vuelo a Tenerife']])
  // With a model of hers, twice as often.
  f.app.agents.update(f.agent.id, { provider: 'fake-faro' })
  assert.deepEqual([theirs(f, 2 * HOUR), theirs(f, 3 * HOUR + 30 * MIN)], [[], ['Vuelo a Tenerife']])
  // It is told how far it can go, and nothing of what looking costs.
  assert.match(sent(looks()[0]), /Tienes 12 pasos\./)
  assert.doesNotMatch(sent(looks()[0]), /cuesta|gasta|tope|por uso|\$/)
})

test('what falls as her day begins is looked at while she sleeps, in the second half of her night; what falls later, at its hour', async (t) => {
  const f = await faro(t)
  await paidByUse(f)
  quiet(f, 2 * HOUR, 10 * HOUR)
  inHand(f, 'Citas del DNI')
  model.reply = after([], `APUNTE: Todavía no hay.\n${back(11 * HOUR)}`)
  await go(f)
  assert.deepEqual([theirs(f, 5 * HOUR + 50 * MIN), theirs(f, 6 * HOUR + 10 * MIN)], [[], ['Citas del DNI']])
  // What she reads of it is the hour it will really be.
  assert.ok(Math.abs(Date.parse(nextLook(f.app)!.at) - (Date.now() + 6 * HOUR)) < 2 * MIN)
  // Looked at in the night and told to come back at that hour again: at that hour.
  await next(f, () => f.app.folders.all(f.agent.id, 'matter')[0]!.id, 6 * HOUR + 10 * MIN)
  assert.deepEqual([theirs(f, 10 * HOUR + 50 * MIN), theirs(f, 11 * HOUR + 5 * MIN)], [[], ['Citas del DNI']])

  const g = await faro(t)
  await paidByUse(g)
  quiet(g, 2 * HOUR, 10 * HOUR)
  inHand(g, 'Citas del DNI')
  model.reply = after([], `APUNTE: Todavía no hay.\n${back(13 * HOUR)}`)
  await go(g)
  assert.deepEqual([theirs(g, 12 * HOUR + 50 * MIN), theirs(g, 13 * HOUR + 5 * MIN)], [[], ['Citas del DNI']])
})

test('with a model of hers, what is in hand does not wait for days, unless there is nothing to see', async (t) => {
  const f = await faro(t)
  quiet(f, 20 * HOUR, 23 * HOUR)
  inHand(f, 'Cambiar de compañía de luz')
  model.reply = after([], `APUNTE: La tarifa más barata es otra desde hoy.\n${back(6 * DAY)}`)
  await go(f)
  assert.deepEqual([theirs(f, 5 * HOUR), theirs(f, 6 * HOUR + 5 * MIN)], [[], ['Cambiar de compañía de luz']])
  assert.match(sent(looks()[0]), /Tienes 40 pasos\./)
  model.reply = after([], `APUNTE: nada nuevo\n${back(6 * DAY)}`)
  const id = f.app.folders.all(f.agent.id, 'matter')[0]!.id
  const at = await next(f, () => id, 6 * HOUR + 5 * MIN)
  const wait = (Date.parse(f.app.folders.find(id)!.nextAt!) - Date.now() - at) / HOUR
  assert.ok(Math.abs(wait - 12) < 0.2, String(wait))
})

test('what it watches by itself waits for the day it said, whatever her model', async (t) => {
  const f = await faro(t)
  const w = f.app.folders.watch(f.agent.id, { title: 'Entradas del festival', why: 'fuiste el año pasado', ref: 'r1', nextAt: new Date().toISOString() })
  model.reply = after([], `APUNTE: Salen a la venta dentro de nueve días, a las diez.\n${back(9 * DAY)}\nMIRAR: si ya están`)
  await go(f)
  const wait = Date.parse(f.app.folders.get(w.id).nextAt!) - Date.now()
  assert.ok(Math.abs(wait - 9 * DAY) < 2 * MIN, String(wait / DAY))
})

test('how often is too often counts what its looks have been costing, those of its round too', async (t) => {
  const f = await faro(t)
  await paidByUse(f)
  inHand(f, 'Paquete perdido')
  model.reply = after([], `APUNTE: Sigue en aduanas.\n${back(DAY)}`)
  await go(f)
  f.app.db.run('UPDATE background_runs SET cost_usd = 0.03')
  assert.equal(heldBack(f.app, f.agent.id, 180), '')
  assert.match(heldBack(f.app, f.agent.id, 60), /no quedaría sitio en el día/)
})

test('she asks it to look now: it does not wait its turn nor its hour', async (t) => {
  const f = await faro(t)
  inHand(f, 'Renovar el pasaporte', { dueAt: localDay(DAY) })
  const mine = inHand(f, 'Pintar el salón', { turn: 'person' })
  model.reply = after([], 'APUNTE: Listo.')
  await go(f)
  assert.match(sent(looks()[0]), /Renovar el pasaporte/)
  await f.idle()
  await lookNow(f.app, f.app.folders.begin(mine))
  assert.match(sent(looks().at(-1)), /Pintar el salón/)
})

test('only what she asked for goes ahead: what the round does not go over any more lets nothing else through', async (t) => {
  const f = await faro(t)
  const mine = inHand(f, 'Hotel de Lisboa')
  inHand(f, 'Paquete perdido')
  model.reply = after([], 'NADA')
  f.app.db.setSetting('proactivity', 'off')
  // It could not begin at once, and that matter was closed meanwhile.
  f.app.db.setSetting('paused', true)
  lookNow(f.app, f.app.folders.begin(mine))
  f.app.db.setSetting('paused', false)
  f.app.matters.set(mine.id, { status: 'done' })
  assert.equal(await go(f), undefined)
  // Her tomorrow is only prepared at night.
  assert.equal(await lookNow(f.app, f.app.folders.standing(f.agent.id, 'day')), undefined)
  assert.equal(await go(f, HOUR), undefined)
  assert.equal(looks().length, 0)
})

test('what gives nothing is looked at less and less; what cannot be looked at is tried again, later each time', async (t) => {
  const f = await faro(t)
  const m = inHand(f, 'Paquete perdido')
  model.reply = after([], 'NADA')
  const folder = () => f.app.folders.of(m.id)?.id ?? ''
  const due = () => Date.parse(f.app.folders.get(folder()).nextAt!) - Date.now()
  let at = 0
  const waits: number[] = []
  for (let i = 0; i < 4; i++) {
    at = await next(f, folder, at)
    waits.push(Math.round((due() - at) / HOUR))
    at = due() + MIN
  }
  assert.deepEqual(waits, [12, 24, 48, 48])
  // Something new of it brings it back at once.
  const fresh = new Date(Date.now() + at).toISOString()
  f.app.db.run('UPDATE matters SET news_at = ? WHERE id = ?', fresh, m.id)
  model.reply = () => { throw new Error('el modelo no contesta') }
  const failures: number[] = []
  at += 2 * HOUR
  for (let i = 0; i < 3; i++) {
    at = await next(f, folder, at)
    failures.push(Math.round((due() - at) / MIN))
    assert.equal(names(f, new Date(Date.now() + due() - MIN)).includes('Paquete perdido'), false, 'it waits for its next try, though it has news')
    at = due() + MIN
  }
  assert.deepEqual(failures, [30, 60, 120])
})

test('something it watches by itself and gives nothing for three weeks is left, however often it was looked at', async (t) => {
  const f = await faro(t)
  const w = f.app.folders.watch(f.agent.id, { title: 'Vuelos a Lisboa en febrero', why: 'Quieres ir en carnaval', ref: 'r1', every: 1440, nextAt: new Date().toISOString() })
  model.reply = after([], 'NADA')
  let at = 0
  let last = 0
  while (f.app.folders.get(w.id).status === 'on') {
    last = await next(f, () => w.id, at)
    at = Date.parse(f.app.folders.get(w.id).nextAt ?? '') - Date.now() + MIN
  }
  assert.ok(last >= 21 * DAY && last < 27 * DAY, String(last / DAY))
  assert.equal(f.app.folders.get(w.id).looks, 7)
  assert.match(sent(looks()[0]), /Vigilas «Vuelos a Lisboa en febrero»\. Por qué, dicho a ella: «Quieres ir en carnaval»/)
  assert.ok(!names(f, new Date(Date.now() + 40 * DAY)).includes('Vuelos a Lisboa en febrero'))
  f.app.folders.set(w.id, 'on')
  assert.ok(names(f, new Date(Date.now() + MIN)).includes('Vuelos a Lisboa en febrero'), 'she said to go on with it: it does')
})

test('not with her proactivity off or on observing, nor paused, nor with the vigía off', async (t) => {
  const f = await faro(t)
  inHand(f, 'Paquete perdido')
  model.reply = after([], 'NADA')
  for (const [key, value] of [['proactivity', 'off'], ['proactivity', 'observe'], ['paused', true], ['vigia.enabled', false]] as const) {
    f.app.db.setSetting(key, value)
    assert.equal(await go(f), undefined, `${key}: ${value}`)
    f.app.db.run('DELETE FROM settings WHERE key = ?', key)
  }
  assert.ok(await go(f))
})

test('how often: one of hers rests as long as it worked, within the part of the day’s money that has come round when it is paid by use', async (t) => {
  const f = await faro(t)
  const ten = new Date(2026, 11, 28, 10, 0)
  assert.equal(gap(f.app, f.agent, ten), MIN)
  // From the start of one look to the start of the next: what it took, and as long again; never more than twenty minutes.
  const lasted = (from: Date, minutes: number, kind = 'look') => {
    if (kind === 'look') f.app.db.setSetting('round.lastAt', from.toISOString())
    f.app.db.insert('background_runs', { id: `bgr_${minutes}`, kind, agent_id: f.agent.id, started_at: from.toISOString(), ended_at: new Date(from.getTime() + minutes * MIN).toISOString(), status: 'quiet' })
  }
  lasted(new Date(2026, 11, 28, 8, 0), 5)
  assert.equal(gap(f.app, f.agent, ten), 10 * MIN)
  lasted(new Date(2026, 11, 28, 8, 30), 45)
  assert.equal(gap(f.app, f.agent, ten), 65 * MIN)
  lasted(new Date(2026, 11, 28, 9, 40), 10, 'vigia')
  assert.equal(gap(f.app, f.agent, ten), 90 * MIN, 'and it rests from a review as from a look')
  f.app.db.run('DELETE FROM background_runs')
  await f.app.providers.configure('fake-pago', { apiKey: 'clave-inventada', enabled: true })
  const paid = f.app.agents.update(f.agent.id, { provider: 'fake-pago', model: 'm' })
  const { budget } = f.app.providers
  assert.equal(gap(f.app, paid, ten), 3 * HOUR, 'nobody knows its price')
  await f.app.providers.models('fake-pago')
  let spent = 0
  budget.aloneSpent = () => spent
  assert.equal(gap(f.app, paid, ten), 15 * MIN)
  // Two dollars a day: by ten in the morning, some 0.67 may be gone in looks of its own.
  spent = 0.66
  assert.equal(gap(f.app, paid, ten), 15 * MIN)
  spent = 0.7
  assert.equal(gap(f.app, paid, ten), undefined)
  assert.equal(gap(f.app, paid, new Date(2026, 11, 28, 22, 0)), 15 * MIN)
  spent = 1.25
  assert.equal(gap(f.app, paid, new Date(2026, 11, 28, 23, 0)), undefined, 'the rest is for what comes in and what was planned')
  // Too soon after the last one.
  inHand(f, 'Paquete perdido')
  f.app.db.setSetting('round.lastAt', new Date(Date.now() - 30_000).toISOString())
  f.app.agents.update(f.agent.id, { provider: 'fake-faro', model: 'm' })
  model.reply = after([], 'NADA')
  assert.equal(await go(f), undefined)
  assert.ok(await go(f, MIN))
})

test('a look goes as far as her model allows: with one of hers forty steps, whatever it reads; with one that is counted twelve, and fewer when it reads a lot', async (t) => {
  const f = await faro(t)
  let step = 0
  const endless = (input: number) => () => ({ calls: [{ name: 'memory_search', args: { query: `paquete ${++step}` } }], input })
  const steps = async (title: string, input: number) => {
    inHand(f, title)
    step = 0
    model.reply = endless(input)
    assert.equal((await lookNow(f.app, f.app.folders.begin(f.app.matters.all(f.agent.id).find((m) => m.title === title)!)))!.status, 'incomplete')
    return step
  }
  assert.equal(await steps('Paquete perdido', 60_000), 40)
  await paidByUse(f)
  assert.equal(await steps('Seguro del coche', 1000), 12)
  // Past two hundred thousand tokens read, two more steps to close.
  assert.equal(await steps('Goteras del baño', 60_000), 6)
})

test('a laptop on its battery that is also what the model runs on: only what presses', async (t) => {
  const f = await faro(t)
  await f.app.providers.configure('fake-faro', { baseUrl: 'http://127.0.0.1:9/v1', enabled: true })
  inHand(f, 'Paquete perdido')
  model.reply = after([], 'NADA')
  const power = (onBattery: boolean, n: number) => reportAvailability(f.app, f, n, { mode: 'working', holding: false, suspended: false, error: false, onBattery })
  assert.ok(power(true, 1))
  assert.equal(savesBattery(f.app, f.agent), true)
  assert.equal(await go(f), undefined)
  inHand(f, 'Renovar el pasaporte', { dueAt: localDay(DAY) })
  assert.ok(await go(f))
  assert.match(sent(looks()[0]), /Renovar el pasaporte/)
  power(false, 2)
  assert.ok(await go(f, 5 * MIN), 'plugged in, the rest')
  // Her model is on another machine of hers: this one's battery says nothing about it.
  await f.app.providers.configure('fake-faro', { baseUrl: 'http://estudio.casa.invalid:1234/v1', enabled: true })
  power(true, 3)
  assert.equal(savesBattery(f.app, f.agent), false)
})

test('what she asks about it and Faro did not have is in front of it the next time; what it had, too', async (t) => {
  const f = await faro(t)
  const m = inHand(f, 'Hotel de Lisboa')
  const folder = f.app.folders.begin(m)
  f.app.folders.file(folder.id, { text: 'El Memmo está a 182 €.' })
  const chat = f.chat('Hoy', [])
  // It had to look.
  let step = 0
  model.reply = () => (step++ ? 'Está a 182 €.' : { calls: [{ name: 'web_fetch', args: { url: 'http://127.0.0.1:9/' } }] })
  const read = await f.say(chat, '¿A cuánto está el hotel de Lisboa?')
  assert.match(read, /Tu último apunte \([^)]+\): «El Memmo está a 182 €\.»/)
  noteWhetherReady(f.app, chat)
  // It had it.
  model.reply = () => 'A 182 €.'
  await f.say(chat, '¿Y el hotel de Lisboa que dijimos a cuánto estaba?')
  noteWhetherReady(f.app, chat)
  // What is ordered is no question, and what is only told says nothing.
  model.reply = (r) => (r.messages.at(-1)!.role === 'tool' ? 'Hecho.' : { calls: [{ name: 'memory_remember', args: { kind: 'fact', content: 'Va a Lisboa en febrero' } }] })
  await f.say(chat, 'Apunta que lo del hotel de Lisboa es para febrero')
  noteWhetherReady(f.app, chat)
  const asked = f.app.folders.notes(folder.id).filter((n) => n.kind === 'asked')
  assert.deepEqual(asked.map((n) => [n.text, n.had]), [['¿A cuánto está el hotel de Lisboa?', false], ['¿Y el hotel de Lisboa que dijimos a cuánto estaba?', true]])
  assert.deepEqual(f.app.folders.missed(f.agent.id, new Date(Date.now() - DAY)).map((n) => n.text), ['¿A cuánto está el hotel de Lisboa?'])
  model.reply = after([], 'NADA')
  await go(f, HOUR)
  assert.match(sent(looks().at(-1)), /te preguntó: «¿A cuánto está el hotel de Lisboa\?» \(no lo tenías\)/)
})
