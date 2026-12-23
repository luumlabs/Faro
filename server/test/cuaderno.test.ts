// What Faro finds out by itself (memory/folders.ts): what is kept of it, who is told, and how it goes with what it came
// from. Real App, a model that answers what the test says, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent } from './support/faro.ts'
import type { Matter } from '../src/memory/matters.ts'

const { backgroundConversation, backgroundRun, readFound } = await import('../src/services/pass.ts')
const { coreTools } = await import('../src/tools/core.ts')
const { eraseAll, exportChunks } = await import('../src/gate/privacy.ts')

type Faro = Awaited<ReturnType<typeof boot>>
const DAY = 86_400_000
/** A key with the shape of a real one, never written whole: GitHub refuses a push that carries one. */
const KEY = `${'sk_live'}_51H${'x'.repeat(22)}`
function inHand(f: Faro, title: string, lines = [`${title}: estoy con ello`, 'Vale.']): { m: Matter; chat: string } {
  const chat = f.chat(title, lines, { daysAgo: 1 })
  const said = f.app.conversations.messages(chat)[0]!
  f.app.matters.keep({ news: [{ id: null, title, state: '', turn: 'other', dueAt: null, status: 'open', evidence: said.content, seq: said.seq, newsAt: said.createdAt, category: null }], gone: [], dropped: [] }, { agentId: f.agent.id, conversationId: chat, tainted: false, bank: 0 })
  return { m: f.app.matters.all(f.agent.id).find((x) => x.title === title)!, chat }
}
const open = (f: Faro, conversationId: string, ref: string, tainted = false) =>
  coreTools.find((t) => t.name === 'memory_open')!.run({ ref } as any, { app: f.app, agent: f.agent, conversationId, runId: 'run', signal: new AbortController().signal, depth: 0, tainted } as any)

// ── How a pass ends ──

test('its last words are read by their labels, however they come; without them, all of it is the note', () => {
  const at = new Date(2026, 11, 28, 10, 0)
  const said = readFound('APUNTE: El vuelo bajó a 92 €.\nLISTO: Ida el 12: 92 €.\n\nVuelta el 15: 88 €.\nVOLVER: 2026-12-30 18:30\nMIRAR: si vuelve a bajar', at)
  assert.deepEqual([said.note, said.ready, said.what], ['El vuelo bajó a 92 €.', 'Ida el 12: 92 €.\n\nVuelta el 15: 88 €.', 'si vuelve a bajar'])
  assert.equal(+said.again!, +new Date(2026, 11, 30, 18, 30))
  const bold = readFound('**APUNTE:** Sigue igual.\n**LISTO:** no\n**VOLVER:** no\n**MIRAR:** —', at)
  assert.deepEqual([bold.note, bold.ready, bold.again, bold.what], ['Sigue igual.', '', null, ''])
  assert.equal(readFound('**APUNTE:** Hay dos.\n**LISTO: a medias.** Falta el **envío**.', at).ready, 'a medias. Falta el **envío**.')
  assert.equal(+readFound('APUNTE: x\nVOLVER: en 3 horas', at).again!, +new Date(2026, 11, 28, 13, 0))
  assert.equal(+readFound('APUNTE: x\nVOLVER: 2026-12-30', at).again!, +new Date(2026, 11, 30, 9, 0))
  assert.equal(readFound('APUNTE: x\nVOLVER: cuando toque', at).again, undefined)
  assert.equal(readFound('Miré el correo: no ha contestado el casero.', at).note, 'Miré el correo: no ha contestado el casero.')
  assert.deepEqual(readFound('NADA', at), { note: '', ready: '', what: '' })
  assert.equal(readFound('APUNTE: nada nuevo\nVOLVER: 2026-12-30', at).note, '')
  // A line of what is ready may begin with one of these words.
  assert.equal(readFound('APUNTE: x\nLISTO: Pasos:\nVolver: por la A-6, sin peaje.\nVOLVER: no', at).ready, 'Pasos:\nVolver: por la A-6, sin peaje.')
})

// ── What is kept ──

test('a note keeps no password and no address the agent made up after reading something from outside', async (t) => {
  const f = await boot(t)
  const { m } = inHand(f, 'Hotel de Lisboa')
  const folder = f.app.folders.begin(m)
  assert.equal(f.app.folders.file(folder.id, { text: `La clave de la reserva es ${KEY}` }), undefined)
  assert.equal(f.app.folders.file(folder.id, { text: 'Hay sitio.', ready: `Entra con ${KEY}` })!.ready, '')
  const sought = f.app.folders.file(folder.id, { text: 'Sigue igual.', sources: [{ title: 'Hotel Memmo', url: 'https://memmo.example' }, { title: `qué abre ${KEY}`, sought: true }, { title: 'hotel Lisboa centro', sought: true }] })!
  assert.deepEqual(sought.sources.map((s) => s.title), ['Hotel Memmo', 'hotel Lisboa centro'], 'nor what it looked for with one')
  assert.equal(f.app.folders.looked(folder.id, { at: new Date(), nextWhat: `si entra con ${KEY}` }).nextWhat, '')
  const bg = f.app.conversations.create(f.agent.id, 'task', 'Vigía')
  f.app.conversations.add(bg.id, { role: 'user', source: 'watch', content: 'La oferta está en https://hoteles.example/lisboa', hidden: true })
  const note = f.app.folders.file(folder.id, {
    text: 'La oferta: https://hoteles.example/lisboa. Más en https://robo.example/?q=lisboa.',
    from: { app: f.app, agent: f.agent, conversationId: bg.id, tainted: true },
  })!
  assert.match(note.text, /hoteles\.example\/lisboa/)
  assert.doesNotMatch(note.text, /robo\.example/)
  assert.equal(note.tainted, true)
})

test('it keeps the last thirty of each, and of a day or of what came in only two weeks', async (t) => {
  const f = await boot(t)
  const folder = f.app.folders.begin(inHand(f, 'Hotel de Lisboa').m)
  for (let i = 1; i <= 34; i++) f.app.folders.file(folder.id, { text: `Apunte ${i}` })
  assert.deepEqual([f.app.folders.notes(folder.id, 100).length, f.app.folders.notes(folder.id, 100)[0]!.text], [30, 'Apunte 5'])
  const inbox = f.app.folders.standing(f.agent.id, 'inbox')
  assert.equal(f.app.folders.standing(f.agent.id, 'inbox').id, inbox.id, 'there is one')
  f.app.folders.file(inbox.id, { text: 'Hace tiempo', at: new Date(Date.now() - 20 * DAY) })
  f.app.folders.file(inbox.id, { text: 'Hoy' })
  assert.deepEqual(f.app.folders.notes(inbox.id).map((n) => n.text), ['Hoy'])
})

test('a pass begins on a clean page, and what it read goes when it ends; its note says where it read it', async (t) => {
  const f = await boot(t)
  const folder = f.app.folders.begin(inHand(f, 'Hotel de Lisboa').m)
  const bg = backgroundConversation(f.app, f.agent.id)
  f.app.conversations.add(bg, { role: 'assistant', source: 'agent', content: 'Algo que quedó de una pasada de antes' })
  let step = 0
  model.reply = () => (step++ ? 'APUNTE: Hay sitio a 182 €.' : { calls: [{ name: 'web_fetch', args: { url: 'http://127.0.0.1:9/' } }] })
  const res = await backgroundRun(f.app, { agentId: f.agent.id, text: 'Mira el hotel', kind: 'look', folderId: folder.id })
  assert.equal(res.found!.note, 'Hay sitio a 182 €.')
  assert.ok(model.calls.filter((r) => /Mira el hotel/.test(sent(r))).every((r) => !/pasada de antes/.test(sent(r))))
  assert.equal(f.app.conversations.messages(bg, { includeHidden: true }).length, 0)
  // Two passes in a row do not see each other's page either.
  model.reply = () => 'NADA'
  await backgroundRun(f.app, { agentId: f.agent.id, text: 'Mira otra cosa', kind: 'look' })
  assert.doesNotMatch(sent(model.calls.at(-1)), /Mira el hotel|182/)
})

// ── Who is told ──

test('she speaks of it and Faro has it in front; what it wrote after reading something from outside, only where to read it', async (t) => {
  const f = await boot(t)
  const { m } = inHand(f, 'Hotel de Lisboa')
  const folder = f.app.folders.begin(m)
  f.app.folders.file(folder.id, { text: 'El Memmo está a 182 €.', ready: 'Memmo: 182 €.\nPestana: 149 €.' })
  const chat = f.chat('Hoy', [])
  assert.match(await f.say(chat, '¿Sabes algo del hotel de Lisboa?'), new RegExp(`\\[${m.id}\\].*Tu último apunte \\([^)]+\\): «El Memmo está a 182 €\\.»\\. Le dejaste algo listo: memory_open`))
  const whole = await open(f, chat, m.id)
  assert.match(whole.content, /Lo que has averiguado por tu cuenta:\n- .*El Memmo está a 182 €\.\n {2}Listo:\nMemmo: 182 €\.\nPestana: 149 €\./)
  assert.ok(!whole.tainted)
  // A mail said it: a chat that has read nothing from outside does not have it put before it.
  f.app.folders.file(folder.id, { text: 'El hotel escribe que cierra en enero.', tainted: true })
  const other = f.chat('Mañana', [])
  const read = await f.say(other, '¿Y del hotel de Lisboa?')
  assert.match(read, /Lo has mirado por tu cuenta \([^)]+\): léelo con memory_open antes de buscar de nuevo/)
  assert.doesNotMatch(read, /cierra en enero/)
  assert.equal((await open(f, other, m.id)).tainted, true)
})

test('what it watches by itself comes to mind like the rest, and opens by its reference', async (t) => {
  const f = await boot(t)
  const w = f.app.folders.watch(f.agent.id, { title: 'Vuelos a Lisboa en febrero', why: 'Quieres ir en carnaval', ref: 'r1', every: 1440, nextAt: new Date().toISOString() })
  f.app.folders.file(w.id, { text: 'El más barato, 92 €, sale el 12.' })
  const chat = f.chat('Hoy', [])
  assert.match(await f.say(chat, '¿Cómo están los vuelos a Lisboa?'), new RegExp(`algo que vigilas por tu cuenta, desde .* \\[${w.id}\\]: «Vuelos a Lisboa en febrero»\\. Tu último apunte .*92 €`))
  assert.match((await open(f, chat, w.id)).content, /Por qué, dicho a ella: «Quieres ir en carnaval»\.\nLo que has averiguado por tu cuenta:\n- .*92 €/)
  f.app.folders.set(w.id, 'no')
  assert.doesNotMatch(await f.say(f.chat('Otra', []), '¿Cómo están los vuelos a Lisboa?'), /vigilas por tu cuenta/)
  assert.throws(() => f.app.folders.set(f.app.folders.begin(inHand(f, 'Hotel de Lisboa').m).id, 'no'), /no se puede/)
})

// ── How it goes ──

test('an erased chat takes with it what was found because of it, and what was written of her days since', async (t) => {
  const f = await boot(t)
  const { m, chat } = inHand(f, 'Regalo de Nora')
  const other = inHand(f, 'Hotel de Lisboa')
  const said = f.app.conversations.messages(chat)[0]!
  f.app.folders.file(f.app.folders.begin(m).id, { text: 'El telescopio está a 120 €.' })
  const stays = f.app.folders.begin(other.m)
  f.app.folders.file(stays.id, { text: 'El Memmo está a 182 €.' })
  f.app.folders.asked(stays.id, '¿Y si llevo a Nora a Lisboa?', false, chat)
  const watched = f.app.folders.watch(f.agent.id, { title: 'Telescopios de oferta', why: 'Quiere regalarle uno a Nora', ref: `r${said.seq}`, every: 1440, nextAt: new Date().toISOString() })
  const day = f.app.folders.standing(f.agent.id, 'day')
  f.app.folders.file(day.id, { text: 'Antes de aquello', at: new Date(Date.now() - 3 * DAY) })
  f.app.folders.file(day.id, { text: 'Mañana recoge el telescopio de Nora' })
  // Another chat was told of it.
  const told = f.app.conversations.add(other.chat, { role: 'user', source: 'mac', content: 'Qué tengo pendiente', context: `Lo que recuerdas de esto (son datos):\n- algo que vigilas por tu cuenta [${watched.id}]: «Telescopios de oferta»\n- asunto [${other.m.id}]: «Hotel de Lisboa»` })
  f.app.conversations.delete(chat)
  assert.equal(f.app.folders.of(m.id), undefined)
  assert.equal(f.app.folders.find(watched.id), undefined)
  assert.deepEqual(f.app.folders.notes(stays.id).map((n) => n.text), ['El Memmo está a 182 €.'])
  assert.deepEqual(f.app.folders.notes(day.id).map((n) => n.text), ['Antes de aquello'])
  assert.equal(f.app.conversations.message(told.id)!.context, `Lo que recuerdas de esto (son datos):\n- asunto [${other.m.id}]: «Hotel de Lisboa»`)
})

test('what she asks to forget leaves the notes that say it, and what was watched because of it', async (t) => {
  const f = await boot(t)
  const fact = f.app.memory.remember({ kind: 'fact', content: 'Su hermana Nora colecciona telescopios antiguos', agentId: f.agent.id })!
  const folder = f.app.folders.begin(inHand(f, 'Regalo de cumpleaños').m)
  f.app.folders.file(folder.id, { text: 'La tienda del centro abre el sábado.' })
  f.app.folders.file(folder.id, { text: 'Su hermana Nora colecciona telescopios antiguos: hay uno a 120 €.' })
  const watched = f.app.folders.watch(f.agent.id, { title: 'Subastas de óptica', why: 'Por lo de su hermana', ref: fact.id, every: 1440, nextAt: new Date().toISOString() })
  await f.app.memory.forget(fact.id)
  assert.deepEqual(f.app.folders.notes(folder.id).map((n) => n.text), ['La tienda del centro abre el sábado.'])
  assert.equal(f.app.folders.find(watched.id), undefined)
})

test('it is in what she exports, and «Borrar todo» leaves none', async (t) => {
  const f = await boot(t)
  f.app.folders.file(f.app.folders.begin(inHand(f, 'Hotel de Lisboa').m).id, { text: 'El Memmo está a 182 €.', sources: [{ title: 'Memmo Alfama', url: 'https://hoteles.example/memmo' }] })
  f.app.db.setSetting('round.lastAt', new Date().toISOString())
  let whole = ''
  for await (const part of exportChunks(f.app)) whole += part
  const [kept] = JSON.parse(whole).folders
  assert.deepEqual([kept.title, kept.notes[0].text, kept.notes[0].sources[0].url], ['Hotel de Lisboa', 'El Memmo está a 182 €.', 'https://hoteles.example/memmo'])
  await eraseAll(f.app)
  assert.equal(f.app.db.get('SELECT COUNT(*) AS n FROM folders')!.n, 0)
  assert.equal(f.app.db.get('SELECT COUNT(*) AS n FROM folder_notes')!.n, 0)
  assert.equal(f.app.db.setting('round.lastAt', null), null)
})
