// The round (services/round.ts): what Faro looks into by itself, one thing at a time, when it comes back and what it
// does with what it finds. Real App, a model that answers what the test says, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent, type Reply } from './support/faro.ts'
import type { ChatRequest } from '../src/providers/types.ts'
import type { Matter, MatterNews } from '../src/memory/matters.ts'

const { gap, lookNow, noteWhetherReady, roundTick, waiting } = await import('../src/services/round.ts')
const { backgroundConversation } = await import('../src/services/pass.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { bus } = await import('../src/bus.ts')
PROVIDERS.push({ ...PROVIDERS.find((p) => p.id === 'fake-faro')!, id: 'fake-pago', auth: 'api-key', defaultBaseUrl: 'https://pago.invalid/v1' } as any)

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
  // It has looked at the horizon today: these tests are about the rest.
  f.app.db.setSetting('round.horizonAt', new Date().toISOString())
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
/** What the round does now, or that much later. */
const go = async (f: Faro, laterMs = 0) => roundTick(f.app, new Date(Date.now() + laterMs))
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
  assert.match(second, /Tus apuntes de esto:\n- .*\(dejaste algo listo\): El Memmo tiene sitio/)
  assert.match(second, /Ahora querías mirar: si el Pestana baja de precio/)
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
  assert.deepEqual(waits, [12, 24, 48, 96])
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

test('something it watches by itself and gives nothing is left', async (t) => {
  const f = await faro(t)
  const w = f.app.folders.watch(f.agent.id, { title: 'Vuelos a Lisboa en febrero', why: 'Quieres ir en carnaval', ref: 'r1', every: 1440, nextAt: new Date().toISOString() })
  model.reply = after([], 'NADA')
  let at = 0
  for (let i = 0; i < 5; i++) {
    await next(f, () => w.id, at)
    at = Date.parse(f.app.folders.get(w.id).nextAt ?? '') - Date.now() + MIN
  }
  assert.equal(f.app.folders.get(w.id).status, 'rest')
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

test('how often, by what her model costs her: all the time when it is free, within the part of the day’s money that has come round when it is paid', async (t) => {
  const f = await faro(t)
  const ten = new Date(2026, 11, 28, 10, 0)
  assert.equal(gap(f.app, f.agent, ten), 3 * MIN)
  await f.app.providers.configure('fake-pago', { apiKey: 'clave-inventada', enabled: true })
  const paid = f.app.agents.update(f.agent.id, { provider: 'fake-pago', model: 'm' })
  const { budget } = f.app.providers
  assert.equal(gap(f.app, paid, ten), 3 * HOUR, 'nobody knows its price')
  budget.price = () => ({ input: 2, output: 10 }) as any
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
  f.app.db.setSetting('round.lastAt', new Date(Date.now() - 2 * MIN).toISOString())
  f.app.agents.update(f.agent.id, { provider: 'fake-faro', model: 'm' })
  model.reply = after([], 'NADA')
  assert.equal(await go(f), undefined)
  assert.ok(await go(f, 2 * MIN))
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
