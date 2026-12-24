// Marta's week: what she and Faro have in hand, what it found out by itself, her calendar and what is in her Cofre.
// Marta does not exist, and neither do the shops, the people nor the prices.
import { randomUUID } from 'node:crypto'
import type { App } from '../../server/src/app.ts'
import { internalCalendar } from '../../server/src/services/internal-calendar.ts'
import { settlePayment, tellPayment } from '../../server/src/services/paid.ts'
import { planCheck } from '../../server/src/services/vigia.ts'
import { say } from '../../server/src/i18n/index.ts'
import { FARO_CALENDAR_ID } from '../../shared/calendar.ts'
import { ago, earlier, L, on, weekday } from './words.ts'

const day = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

export async function live(app: App): Promise<void> {
  const faro = app.agents.main()!
  app.db.setSetting('user.name', 'Marta')
  app.db.setSetting('user.city', 'Madrid')
  app.db.setSetting('onboarding', 'done')
  app.db.setSetting('reminders.consent', true)

  // ── Her calendar ──
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const event = (title: string, days: number, hour: number, minute = 0, location = '') => internalCalendar(app).create(
    { calendarId: FARO_CALENDAR_ID, title, start: on(days, hour, minute).toISOString(), end: on(days, hour + 1, minute).toISOString(), allDay: false, timeZone, location }, randomUUID(),
  )
  event(L('Lunch with Lucía', 'Comida con Lucía'), 0, 14, 0, 'La Lonja')
  event(L('Pottery class', 'Clase de cerámica'), 0, 18, 30)
  event(L('Flight to Tenerife', 'Vuelo a Tenerife'), 1, 9, 40, 'Barajas T4')
  event(L('Dinner with Ana and Pablo', 'Cena con Ana y Pablo'), 1, 21)
  event(L('Dentist', 'Dentista'), 5, 16, 30, 'Dr. Marín')
  event(L('Mom’s birthday', 'Cumpleaños de mamá'), 8, 13)

  // ── What could not wait, and what Faro has done today ──
  const flight = app.notifications.send({ agentId: faro.id, urgency: 'normal', title: L('Your flight to Tenerife leaves tomorrow at 9:40', 'Tu vuelo a Tenerife sale mañana a las 9:40'), body: L('Leave home around 7:30: there’s road work on the M-40.', 'Sal de casa hacia las 7:30: hay obras en la M-40.') })
  app.db.run('UPDATE notifications SET created_at = ? WHERE id = ?', earlier(8, 5).toISOString(), flight.id)
  const did = (at: Date, kind: string, title: string, detail: Record<string, unknown> = {}) => app.db.run('UPDATE activity SET created_at = ? WHERE id = ?', at.toISOString(), app.activity.add(faro.id, kind, title, detail).id)
  did(earlier(7, 30), 'task', say('runtime.hizoTitle', { title: L('Check the morning mail', 'Revisar el correo de la mañana') }))
  did(earlier(7, 52), 'action', L('Draft for Lucía: “Lunch at La Lonja”', 'Borrador para Lucía: «Comida en La Lonja»'), { tool: 'mail_draft' })
  did(earlier(8, 2), 'action', L('Create the event “Dinner with Ana and Pablo”', 'Crear el evento «Cena con Ana y Pablo»'), { tool: 'calendar_create_event' })
  app.tasks.create({ agentId: faro.id, title: L('Your week in review', 'Resumen de la semana'), instructions: L('Sum up my week.', 'Resume mi semana.'), schedule: { type: 'daily', time: '09:00', days: [1] }, createdBy: 'agent' })

  // ── Her Cofre: passwords that open nothing, a test card, and what was paid with it ──
  await app.vault.addLogin({ label: 'Banco del Puerto', domain: 'bancodelpuerto.example', username: 'marta.rios', password: 'opens-nothing-1' })
  await app.vault.addLogin({ label: 'Aerolíneas Alisios', domain: 'alisios.example', username: 'marta@correo.example', password: 'opens-nothing-2' })
  const card = await app.vault.addCard({ label: L('Everyday card', 'Tarjeta de diario'), number: '4242424242424242', expMonth: '08', expYear: '2031', cvc: '123', name: 'MARTA RIOS' })
  const ferry = app.vault.authorize({ agentId: faro.id, conversationId: 'demo', approvalId: null, ruleId: null, merchant: 'Naviera del Norte', domain: 'naviera.example', amountCents: 8640, currency: 'EUR', description: L('Ferry for two', 'Ferri para dos'), vaultItem: card.id })
  app.vault.mark(ferry.id, 'submitted')
  tellPayment(app, { ...ferry, status: 'submitted' }, 'demo')
  settlePayment(app, app.vault.entry(ferry.id)!, 'demo', 'confirmed', 'NN-48213')

  // ── What it remembers of her, looked up by its words: the model that finds it by meaning is a download ──
  app.memoryEmbedder = async () => undefined
  for (const [content, kind] of [
    [L('Prefers a window seat and morning flights.', 'Prefiere ventanilla y volar por la mañana.'), 'preference'],
    [L('Her mom loves peonies.', 'A su madre le gustan las peonías.'), 'fact'],
    [L('No coffee after five.', 'No toma café después de las cinco.'), 'preference'],
  ] as const) app.memory.remember({ content, kind, importance: 4, source: 'user' })

  // ── What they have in hand, each thing with the conversation it came from ──
  const matter = (hours: number, title: string, asked: string, answered: string, about: { state: string; turn: 'person' | 'faro' | 'other'; dueAt: string | null }) => {
    const at = ago(hours).toISOString(), chat = app.conversations.create(faro.id, 'chat', title)
    const { seq } = app.conversations.add(chat.id, { role: 'user', source: 'mac', content: asked })
    app.conversations.add(chat.id, { role: 'assistant', source: 'agent', content: answered })
    app.conversations.seen(chat.id)
    app.db.run('UPDATE messages SET created_at = ? WHERE conversation_id = ?', at, chat.id)
    app.db.run('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?', at, at, chat.id)
    app.matters.keep({ news: [{ id: null, status: 'open', evidence: asked, seq, newsAt: at, category: null, title, ...about }], gone: [], dropped: [] }, { agentId: faro.id, conversationId: chat.id, tainted: false, bank: 0 })
    return app.matters.all(faro.id).find((one) => one.title === title)!
  }
  const present = matter(20, L('Mom’s present', 'Regalo de mamá'), L('We need to think about Mom’s present: peonies or the pottery class for two', 'Hay que pensar el regalo de mamá: peonías o la clase de cerámica para dos'), L('She’d love either. The class has to be booked a few days ahead.', 'Las dos le van a gustar. La clase hay que reservarla con unos días.'),
    { state: L('Peonies or the pottery class for two; still to choose', 'Peonías o la clase de cerámica para dos; falta elegir'), turn: 'person', dueAt: day(on(4)) })
  const car = matter(3, L('Car in Tenerife', 'Coche en Tenerife'), L('Find me a small car for Tenerife, picked up at the airport', 'Búscame un coche pequeño para Tenerife, con recogida en el aeropuerto'), L('I’ll compare three and show you the best one.', 'Voy a comparar tres y te enseño el mejor.'),
    { state: L('Comparing three with airport pick-up', 'Compara tres con recogida en el aeropuerto'), turn: 'faro', dueAt: day(on(1)) })
  matter(46, L('Bathroom quote', 'Presupuesto del baño'), L('Has the plumber sent the bathroom quote?', '¿Ha mandado el fontanero el presupuesto del baño?'), L('Not yet. I’ll tell you as soon as it’s here.', 'Todavía no. Te aviso en cuanto llegue.'),
    { state: L('The plumber said he’d send it this week', 'El fontanero quedó en mandarlo esta semana'), turn: 'other', dueAt: null })

  // ── What it has found out about them by itself, and what it keeps an eye on ──
  const looked = (folder: string, hours: number, next: number, nextWhat: string) => app.folders.looked(folder, { at: ago(hours), nextAt: ago(-next), nextWhat, found: true, bank: 0 })
  const read = (folder: string) => app.folders.read(folder, app.folders.notes(folder, 1)[0]!.seq)
  const gift = app.folders.begin(present).id, drive = app.folders.begin(car).id
  app.folders.file(gift, { at: ago(26), text: L('Peonies are out of season: in December they come from Chile, at about €6 each.', 'Las peonías están fuera de temporada: en diciembre vienen de Chile y salen a unos 6 € cada una.'), sources: [{ title: 'Flores del Prado', url: 'https://floresdelprado.example/peonias' }] })
  read(gift)
  app.folders.file(gift, {
    at: ago(1.2),
    text: L(`Taller Barro has the class for two on ${weekday(4)} at 11 am, for €68. Three places left, and they hold one without paying until ${weekday(3)}.`, `Taller Barro tiene la clase para dos el ${weekday(4)} a las 11:00, por 68 €. Quedan tres plazas y guardan el sitio sin pagar hasta el ${weekday(3)}.`),
    ready: L(`**The class**: ${weekday(4)} at 11 am, two and a half hours, €68 for two, firing included.\n\n**To book**: an email with both names is enough. Here it is, ready:\n\n> Hello: I’d like to book the class for two on ${weekday(4)} at 11 am, for Marta and Elena Ríos. I’ll pay on arrival. Thank you.`, `**La clase**: ${weekday(4)} a las 11:00, dos horas y media, 68 € para dos, con el horno incluido.\n\n**Para reservar**: basta un correo con los dos nombres. Te lo dejo escrito:\n\n> Hola: quiero reservar la clase para dos del ${weekday(4)} a las 11:00, a nombre de Marta y Elena Ríos. Pago al llegar. Gracias.`),
    sources: [{ title: 'Taller Barro', url: 'https://tallerbarro.example/clases' }],
  })
  looked(gift, 1, 21, L('whether there are places left', 'si siguen quedando plazas'))
  app.folders.file(drive, { at: ago(3), text: L('The cheapest with airport pick-up is Isla Rent: €31 a day, with full cover.', 'El más barato con recogida en el aeropuerto es Isla Rent: 31 € al día, con seguro sin franquicia.'), sources: [{ title: 'Isla Rent', url: 'https://islarent.example/tenerife' }] })
  read(drive)
  looked(drive, 3, 5, L('whether the price drops', 'si baja el precio'))
  const watch = (title: string, why: string, days: number, next: number) => app.folders.watch(faro.id, { title, why, ref: 'r1', every: days * 1440, nextAt: ago(-next).toISOString() }).id
  const lisbon = watch(L('Flights to Lisbon in February', 'Vuelos a Lisboa en febrero'), L('You told me you’d go if they drop below €100', 'Me dijiste que irías si bajan de 100 €'), 1, 9)
  app.folders.file(lisbon, { at: ago(5), text: L('The cheapest is still €118, out on the 5th and back on the 9th.', 'El más barato sigue en 118 €, ida el 5 y vuelta el 9.') })
  read(lisbon)
  const sorolla = watch(L('The Sorolla exhibition', 'La exposición de Sorolla'), L('You told me you wanted to see it with your mom', 'Me contaste que querías verla con tu madre'), 7, 60)
  app.folders.file(sorolla, { at: ago(8), text: L('There are dates: it opens on February 3. Tickets go on sale on January 10 at 10 am and usually sell out that day.', 'Ya hay fechas: abre el 3 de febrero. Las entradas salen el 10 de enero a las 10:00 y suelen agotarse ese mismo día.'), sources: [{ title: L('Museum', 'Museo'), url: 'https://museo.example/sorolla' }] })
  const conversationId = car.conversationId
  planCheck(app, { agentId: faro.id, conversationId, when: on(1, 10).toISOString(), reason: L('Tickets for the Liceu', 'Entradas para el Liceu'), what: L('See whether tickets are out', 'Mirar si han salido las entradas'), private: false })
  planCheck(app, { agentId: faro.id, conversationId, when: on(2, 9).toISOString(), reason: L('The price of the oven', 'El precio del horno'), what: L('See whether it dropped', 'Mirar si ha bajado'), private: false })
}
