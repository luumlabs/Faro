import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Db, MIGRATIONS } from '../src/db.ts'
import { Notifications, Tasks, type ActivityItem } from '../src/services/basics.ts'
import { Agenda, Briefs, doneForYou, parseEvents, parseReminders, shortTopic, type AgendaRead } from '../src/services/today.ts'
import { localDay } from '../src/util.ts'
import type { App } from '../src/app.ts'
import { sayIn, setLanguage } from '../src/i18n/index.ts'

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'faro-today-'))
  const db = new Db(dir)
  const ts = new Date().toISOString()
  db.insert('agents', { id: 'agt_main', name: 'Faro', role: 'main', glyph: 'sun', color: '#000', provider: 'x', model: 'y', created_at: ts, updated_at: ts })
  const tasks = new Tasks(db)
  const remembered: { content: string; kind?: string; importance?: number }[] = []
  const app = {
    db,
    tasks,
    notifications: new Notifications(db),
    agents: { main: () => ({ id: 'agt_main' }) },
    memory: { remember: (m: any) => (remembered.push(m), m), list: () => remembered.map((m) => ({ ...m, content: m.content })) },
  } as unknown as App
  return { db, app, tasks, cleanup: () => (db.close(), rmSync(dir, { recursive: true, force: true })) }
}

test('brief: normalized, latest of today wins', () => {
  const { db, cleanup } = fresh()
  const briefs = new Briefs(db)
  assert.throws(() => briefs.publish({ agentId: 'agt_main', headline: '  ' }), /titular/)
  briefs.publish({ agentId: 'agt_main', headline: 'Primero' })
  const b = briefs.publish({
    agentId: 'agt_main',
    conversationId: 'cnv_1',
    runId: 'run_morning',
    headline: 'Tres citas y lluvia desde las 17 h',
    needs_you: ['¿Confirmas la comida con Luis?', '', 'a', 'b', 'c'],
  })
  assert.equal(briefs.today()!.id, b.id)
  assert.equal(b.needsYou.length, 3)
  // Only the first notice of the run that published it is the brief's own.
  assert.equal(briefs.claimNotice('cnv_other', 'run_morning'), false)
  assert.equal(briefs.claimNotice('cnv_1', 'run_followup'), false)
  assert.equal(briefs.claimNotice('cnv_1', 'run_morning'), true)
  assert.equal(briefs.claimNotice('cnv_1', 'run_morning'), false)
  cleanup()
})

test('a superseded or legacy brief cannot turn a later notification into a morning alert', t => {
  const { db, cleanup } = fresh()
  t.after(cleanup)
  const briefs = new Briefs(db)
  const first = { agentId: 'agt_main', conversationId: 'cnv_old', headline: 'Primer resumen', runId: 'run_old' }
  briefs.publish(first)
  briefs.publish({ agentId: first.agentId, conversationId: 'cnv_new', headline: 'Versión anterior sin identificador' })
  assert.equal(briefs.claimNotice('cnv_old', first.runId), false)
  assert.equal(briefs.claimNotice('cnv_new', 'run_new'), false)
  assert.equal(briefs.today()!.noticed, false)
})

test('notifications: 12 alerts a day, or the number she said', () => {
  const { db, app, cleanup } = fresh()
  const n = app.notifications
  assert.equal(n.budget(), 12)
  db.setSetting('attention.maxAlertsPerDay', 7)
  assert.equal(n.budget(), 7)
  cleanup()
})

test('how many a day was a word before it was a number: the word is kept as its number, never over one she gave; what nothing reads goes', (t) => {
  const settings = (before: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), 'faro-antes-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const version = MIGRATIONS.findIndex((m) => m.includes("'notifications.level'"))
    const raw = new DatabaseSync(join(dir, 'faro.db'))
    raw.exec('PRAGMA foreign_keys = ON; CREATE TABLE schema_version (version INTEGER NOT NULL)')
    for (const m of MIGRATIONS.slice(0, version)) raw.exec(m)
    raw.prepare('INSERT INTO schema_version (version) VALUES (?)').run(version)
    for (const [key, value] of Object.entries(before)) raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
    raw.close()
    const db = new Db(dir)
    const now = Object.fromEntries(db.all<{ key: string; value: string }>('SELECT key, value FROM settings').map((r) => [r.key, JSON.parse(r.value)]))
    const budget = new Notifications(db).budget()
    db.close()
    return { now, budget }
  }
  const few = settings({ 'notifications.level': 'pocos', 'ui.showReasoning': true, 'ui.showToolData': false, 'context.budgetTokens': 8000, 'memory.reflectDelayMs': 5000, 'person.name': 'Ana' })
  assert.equal(few.budget, 4)
  assert.deepEqual(Object.keys(few.now).filter((k) => /^(notifications|ui|context|memory|person)\./.test(k)), ['person.name'])
  assert.equal(settings({ 'notifications.level': 'muchos', 'attention.maxAlertsPerDay': null }).budget, 30)
  assert.equal(settings({ 'notifications.level': 'muchos', 'attention.maxAlertsPerDay': 6 }).budget, 6)
  assert.equal(settings({ 'notifications.level': 'normal' }).budget, 12)
})

test('done for you: human sentences, no plumbing, reflections of a day merged', () => {
  const at = (min: number) => new Date(2026, 1, 10, 12, -min).toISOString()
  const item = (kind: string, title: string, detail: Record<string, unknown> = {}, min = 0): ActivityItem => ({ id: `act_${title}`, agentId: null, kind, title, detail, createdAt: at(min) })
  const done = doneForYou([
    item('plugin', 'Creó el plugin «Dados»'),
    item('memory', 'Faro reflexionó: 2 recuerdo(s)', {}, 1),
    item('memory', 'Faro reflexionó: 1 recuerdo(s), perfil actualizado', { learned: 1 }, 2),
    item('action', 'Pulsar w0/0/1 en Calculator', { tool: 'mac_press' }, 3),
    item('delegation', 'Le pidió a Investigador: algo', {}, 4),
    item('task', 'Hizo «Resumen de la mañana»', {}, 5),
    item('action', 'Recordatorio «Comprar pan»', { tool: 'reminder_create' }, 6),
    item('task', 'Hizo «Revisar gastos»', {}, 7),
  ])
  assert.deepEqual(done.map((d) => d.text), ['Aprendí 3 cosas sobre ti', 'Te preparé el resumen de la mañana', 'Te puse el recordatorio «Comprar pan»'])
  assert.deepEqual(done.map((d) => d.kind), ['memory', 'task', 'reminder'])
  const midnight = [0, -1].map((min) => ({ ...item('memory', 'Faro reflexionó: 1 recuerdo(s)'),
    createdAt: new Date(2026, 1, 10, 0, min).toISOString() }))
  assert.deepEqual(doneForYou(midnight).map(row => row.text), ['Aprendí algo nuevo sobre ti', 'Aprendí algo nuevo sobre ti'])

  assert.equal(doneForYou([item('memory', 'Faro reflexionó: 1 recuerdo(s)')])[0]!.text, 'Aprendí algo nuevo sobre ti')
  // A send nobody could confirm (its app hung) is said as tried, in her language; one it cannot say so is left out.
  const unsure = [
    item('action', 'Enviar mensaje a Ana', { tool: 'imessage_send', uncertain: true }),
    item('action', 'Enviar correo a Luis: «Cena»', { tool: 'mail_send', uncertain: true }, 1),
    item('action', 'Usar «crear_tarea» en Linear', { tool: 'mcp__linear__crear_tarea', uncertain: true }, 2),
    item('action', 'Recordatorio «Pan»', { tool: 'reminder_create', uncertain: true }, 3),
  ]
  assert.deepEqual(doneForYou(unsure, 5).map((d) => d.text), ['Intenté escribirle a Ana, sin confirmar', 'Intenté enviarle un correo a Luis, sin confirmar', 'Intenté usar Linear: crear_tarea, sin confirmar'])
  setLanguage('en')
  try {
    assert.deepEqual(doneForYou([item('action', 'Send a message to Ana', { tool: 'imessage_send', uncertain: true })]).map((d) => d.text), ['I tried to message Ana, not confirmed'])
  } finally {
    setLanguage('auto')
  }
})

test('done for you in her language: a row says what was done in the language she reads now, whichever one wrote it', () => {
  const at = (min: number) => new Date(2026, 1, 10, 12, -min).toISOString()
  let k = 0
  const item = (kind: string, title: string, detail: Record<string, unknown> = {}): ActivityItem => ({ id: `act_${++k}`, agentId: null, kind, title, detail, createdAt: at(k) })
  // What the activity log keeps, as Faro wrote it in Spanish and in English (titles are stored once, in the language
  // of that moment: she may have changed it since).
  const written = (lang: 'es' | 'en') => {
    const es = lang === 'es'
    return [
      item('task', es ? 'Hizo «Buscar la maleta de cabina»' : 'Did “Buscar la maleta de cabina”'),
      item('task', es ? 'Hizo «Resumen de la mañana»' : 'Did “Resumen de la mañana”'),
      item('task', es ? 'Programó "Buscar la maleta de cabina"' : 'Scheduled “Buscar la maleta de cabina”'),
      // A payment leaves two rows, as tools/browser.ts writes them: the reservation (no payment yet, it says nothing)
      // and the press of the pay button. A row kept before it carried the amount names it only in its title.
      item('payment', sayIn(lang, 'browserTools.autorizadoTofixedCurrencyEn', { toFixed: '54.90', currency: 'EUR', domain: 'almacenesdelsur.example' }), { ledgerId: 'pay_1' }),
      item('payment', es ? 'Intento de pago de 54.90 EUR en Almacenes del Sur: resultado por comprobar' : 'Payment attempt of 54.90 EUR at Almacenes del Sur: outcome to be checked', { ledgerId: 'pay_1' }),
      // One written now carries what was paid and where: the site she paid, not the name the agent gave the shop.
      item('payment', sayIn(lang, 'browserTools.pagoEnviado', { amount: '12.00 USD', merchant: 'Tienda del Puerto' }), { ledgerId: 'pay_2', status: 'confirmed', amountCents: 1200, currency: 'USD', merchant: 'Tienda del Puerto', domain: 'tiendadelpuerto.example' }),
      item('credentials', es ? 'Usó la cuenta Banco Sur en banco.example' : 'Used the account Banco Sur on banco.example'),
      item('action', es ? 'Crear el evento «Cena con Ana»' : 'Create the event “Cena con Ana”', { tool: 'calendar_create_event' }),
      item('action', es ? 'Crear el recordatorio «Comprar pan»' : 'Create the reminder “Comprar pan”', { tool: 'reminder_create' }),
      item('action', es ? 'Enviar mensaje a Ana' : 'Send a message to Ana', { tool: 'imessage_send' }),
      item('action', es ? 'Crear una imagen' : 'Create an image', { tool: 'image_generate' }),
      item('action', es ? 'Enviar correo a Luis: «Cena»' : 'Send an email to Luis: “Cena”', { tool: 'mail_send' }),
      item('action', es ? 'Borrador para Luis: «Cena»' : 'Draft for Luis: “Cena”', { tool: 'mail_draft' }),
      item('action', es ? 'Crear nota «Ideas»' : 'Create note “Ideas”', { tool: 'notes_create' }),
      item('action', es ? 'Ejecutar el atajo «Luces»' : 'Run the shortcut “Luces”', { tool: 'shortcuts_run' }),
      item('action', es ? 'Usar «crear_tarea» en Linear' : 'Use “crear_tarea” on Linear', { tool: 'mcp__linear__crear_tarea' }),
    ]
  }
  const english = [
    'I did “Buscar la maleta de cabina”',
    'I prepared your morning summary',
    'I scheduled “Buscar la maleta de cabina”',
    'I sent the payment of €54.90 at Almacenes del Sur, not confirmed',
    'I paid $12.00 at tiendadelpuerto.example',
    'I signed in to banco.example with your account',
    'I added “Cena con Ana” to your calendar',
    'I set the reminder “Comprar pan” for you',
    'I messaged Ana',
    'I made you an image',
    'I emailed Luis',
    'I left you a draft for Luis',
    'I created the note “Ideas”',
    'I ran the shortcut “Luces”',
    'I used Linear: crear_tarea',
  ]
  const spanish = [
    'Hice «Buscar la maleta de cabina»',
    'Te preparé el resumen de la mañana',
    'Programé «Buscar la maleta de cabina»',
    'Envié el pago de 54,90\u00a0€ en Almacenes del Sur, sin confirmar',
    'Pagué 12,00\u00a0US$ en tiendadelpuerto.example',
    'Entré en banco.example con tu cuenta',
    'Añadí «Cena con Ana» a tu calendario',
    'Te puse el recordatorio «Comprar pan»',
    'Le escribí a Ana',
    'Te hice una imagen',
    'Le envié un correo a Luis',
    'Te dejé un borrador para Luis',
    'Creé la nota «Ideas»',
    'Ejecuté el atajo «Luces»',
    'Usé Linear: crear_tarea',
  ]
  const learned = (n: number, profile = false) => item('memory', 'Faro reflexionó', { learned: n, profile })
  setLanguage('en')
  try {
    for (const lang of ['es', 'en'] as const) assert.deepEqual(doneForYou(written(lang), 20).map((d) => d.text), english, `written in ${lang}, read in English`)
    assert.equal(doneForYou([learned(1)])[0]!.text, 'I learned something new about you')
    assert.equal(doneForYou([learned(3)])[0]!.text, 'I learned 3 things about you')
    assert.equal(doneForYou([learned(0, true)])[0]!.text, 'I updated what I know about you')
    // What has no name falls back to plain words in her language too.
    assert.deepEqual(doneForYou([item('action', 'Evento', { tool: 'calendar_create_event' }), item('action', 'Borrador', { tool: 'mail_draft' }), item('action', 'Nota', { tool: 'notes_create' })]).map((d) => d.text), ['I added an event to your calendar', 'I left you a draft for your email', 'I created a note'])
  } finally {
    setLanguage('auto')
  }
  for (const lang of ['es', 'en'] as const) assert.deepEqual(doneForYou(written(lang), 20).map((d) => d.text), spanish, `written in ${lang}, read in Spanish`)
  assert.equal(doneForYou([learned(3)])[0]!.text, 'Aprendí 3 cosas sobre ti')
  assert.equal(doneForYou([learned(0, true)])[0]!.text, 'Puse al día lo que sé de ti')
  assert.deepEqual(doneForYou([item('action', 'Evento', { tool: 'calendar_create_event' }), item('action', 'Nota', { tool: 'notes_create' })]).map((d) => d.text), ['Añadí un evento a tu calendario', 'Creé una nota'])
})

test('working line: a short topic from what the person asked, whole words, no ellipsis', () => {
  assert.equal(shortTopic('¿Cuál es el precio de la onza de oro hoy?'), 'Precio de la onza de oro')
  assert.equal(shortTopic('busca el precio del oro'), 'Precio del oro')
  assert.equal(shortTopic('¿Qué tengo mañana?'), 'Mañana')
  assert.equal(shortTopic('¿Cuánta luz he gastado este año?'), 'Cuánta luz he gastado este año')
  assert.equal(shortTopic('¿Cómo va la reforma del baño?'), 'Cómo va la reforma del baño')
  assert.equal(shortTopic('Oye, ¿qué me falta para el viaje?'), 'Qué me falta para el viaje')
  assert.equal(shortTopic('Oye, ¿me puedes buscar vuelos baratos a Lima para diciembre?'), 'Vuelos baratos a Lima')
  assert.equal(shortTopic('Recuérdame mañana a las 9 llamar al dentista'), 'Recuérdame mañana a las 9 llamar')
  // A bracket the name opened keeps its closing one; a stray one goes, and a name cut inside a bracket ends before it.
  assert.equal(shortTopic('Casa (tablero)'), 'Casa (tablero)')
  assert.equal(shortTopic('Precio del oro (hoy).'), 'Precio del oro (hoy)')
  assert.equal(shortTopic('Vuelos a Lima)'), 'Vuelos a Lima')
  assert.equal(shortTopic('Reunión del equipo de diseño (producto y marketing)'), 'Reunión del equipo de diseño')
  assert.equal(shortTopic('f…'), undefined)
  assert.equal(shortTopic('https://fortune.com/2026/11/02/gold'), undefined)
  for (const t of ['Dime qué tiempo hará el fin de semana en Madrid y si conviene llevar paraguas', 'Resume este artículo larguísimo sobre economía']) {
    const topic = shortTopic(t)!
    assert.ok(topic.length <= 32 && !topic.includes('…'), topic)
    assert.ok(t.toLowerCase().includes(topic.toLowerCase()), topic)
  }
})

test('agenda: calendar and reminder output, overdue collapsed, cached five minutes', async () => {
  const day = localDay()
  const events = parseEvents(`${day}T10:00:00 | Dentista | Casa | Calle Mayor 3\n${day}T00:00:00 | Cumple de Ana | Casa | missing value\nbasura`)
  assert.equal(events.length, 2)
  assert.equal(events[0]!.where, 'Calle Mayor 3')
  assert.equal(events[1]!.allDay, true)
  assert.equal(events[1]!.where, undefined)
  const reminders = parseReminders(`2020-01-01T09:00:00 | Viejo\n2020-01-02T09:00:00 | Más viejo\n${day}T18:00:00 | Comprar pan`)
  assert.equal(reminders[0]!.overdue, true)
  assert.equal(reminders[0]!.title, '2 recordatorios vencidos')
  assert.equal(reminders[1]!.title, 'Comprar pan')

  let calls = 0
  const value: AgendaRead = { items: events, permission: 'granted' }
  const cached = new Agenda(async () => (calls++, value))
  assert.equal((await cached.read()).value, value)
  await cached.read()
  assert.equal(calls, 1)
  await cached.read({ refresh: true })
  assert.equal(calls, 2)

  // A slow Calendar answers "pending" instead of holding the screen.
  let release!: () => void
  const slow = new Agenda(() => new Promise((r) => (release = () => r(value))))
  const first = await slow.read({ waitMs: 10 })
  assert.equal(first.pending, true)
  release()
  await new Promise((r) => setTimeout(r, 5))
  assert.equal((await slow.read({ waitMs: 10 })).value, value)
})
