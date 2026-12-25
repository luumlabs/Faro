// The changes that are hers (settings/registry.ts whoFor 'confirm'): Faro puts one question, in the code's words, and
// her yes makes the change (services/setting-asks.ts). Real App, a model that does what the test says, invented data.
import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent, turns, type Reply } from './support/faro.ts'
import type { ChatRequest } from '../src/providers/types.ts'
import type { Principal } from '../src/api/auth.ts'

const { answerAsk, listAsks, withdrawAsk } = await import('../src/services/attention.ts')
const { askSetting } = await import('../src/services/setting-asks.ts')
const { readSettings, settingsHistory, SETTINGS, herQuestion } = await import('../src/settings/registry.ts')
const { agrees, asksFor, saysNo } = await import('../src/services/her-yes.ts')
const { sentencesOf } = await import('../src/memory/roots.ts')
const { setLanguage } = await import('../src/i18n/index.ts')

type Faro = Awaited<ReturnType<typeof boot>>
const MAC: Principal = { kind: 'desktop', strong: false }
const PHONE: Principal = { kind: 'device', deviceId: 'dev_1', name: 'iPhone', publicKey: 'k' }
const said = (r: ChatRequest) => r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content))

beforeEach(() => void setLanguage('es'))
after(() => void setLanguage('auto'))

/** She writes; Faro uses these tools, one after another, and then says this. The requests of that turn come back. */
async function says(f: Faro, chat: string, text: string, calls: { name: string; args?: unknown }[] = [], o: { source?: 'mac' | 'iphone'; then?: string } = {}) {
  let step = 0
  model.calls.length = 0
  model.reply = (r): Reply => (!r.tools.length ? (o.then ?? 'Vale.') : step < calls.length ? { calls: [calls[step++]!] } : (o.then ?? 'Vale.'))
  f.app.runtime.send(chat, { text, source: o.source ?? 'mac' })
  await f.idle()
  return turns()
}
const open = (f: Faro) => listAsks(f.app.db, 'open')
const plain = (s: string) => s.replace(/\u00a0/g, ' ')
const SPEND = { name: 'faro_configure', args: { name: 'aloneDailyUsd', value: '5' } }

test('she asks for it, one tap changes it, and Faro says so in a line', async (t) => {
  const f = await boot(t)
  const chat = f.chat('Gasto', ['Hola', 'Hola.'])
  const went = await says(f, chat, 'Sube a 5 dólares al día lo que puedes gastar solo', [SPEND, SPEND])
  const [ask] = open(f)
  assert.equal(plain(ask!.question), '¿Subo a 5 $ al día lo que puedo gastar trabajando por mi cuenta? Ahora son 2 $.')
  assert.deepEqual(ask!.options.map((o) => o.label), ['Sí', 'No'])
  assert.equal(readSettings(f.app).aloneDailyUsd, 2, 'nothing changes until she says so')
  // The turn is over with the question on her screen: nothing else is done after it.
  assert.match(said(went.at(-1)!).at(-1)!, /Eso lo decide ella: ya tiene en pantalla la pregunta/)
  assert.equal(open(f).length, 1)

  model.calls.length = 0
  model.reply = () => 'Listo: hasta 5 $ al día.'
  answerAsk(f.app, ask!.id, { option: ask!.options[0]!.id }, new Date(), MAC)
  assert.equal(readSettings(f.app).aloneDailyUsd, 5)
  assert.deepEqual(settingsHistory(f.app).map((r) => [r.name, r.old, r.value, r.origin]), [['aloneDailyUsd', 2, 5, { by: 'api', kind: 'desktop' }]])
  await f.idle()
  assert.match(sent(turns().at(-1)), /Ya está cambiado: «aloneDailyUsd» es 5/)
  assert.equal(f.app.conversations.messages(chat).at(-1)!.content, 'Listo: hasta 5 $ al día.')
  assert.equal(open(f).length, 0)
})

test('a no leaves it as it was; asked for again, it is put again', async (t) => {
  const f = await boot(t)
  const chat = f.chat('Gasto', ['Hola', 'Hola.'])
  await says(f, chat, 'Sube a 5 dólares al día lo que puedes gastar solo', [SPEND])
  model.reply = () => 'Se queda como está.'
  answerAsk(f.app, open(f)[0]!.id, { option: open(f)[0]!.options[1]!.id }, new Date(), PHONE)
  await f.idle()
  assert.equal(readSettings(f.app).aloneDailyUsd, 2)
  assert.deepEqual(settingsHistory(f.app), [])
  assert.match(sent(turns().at(-1)), /No quiere: se queda como está/)
  await says(f, chat, 'Mejor sí, súbelo a 5', [SPEND])
  assert.equal(open(f).length, 1)
})

test('more money from a phone goes with her Face ID, whatever way she says yes', async (t) => {
  const f = await boot(t)
  const chat = f.chat('Gasto', ['Hola', 'Hola.'])
  await says(f, chat, 'Sube a 5 dólares al día lo que puedes gastar solo', [SPEND], { source: 'iphone' })
  const [ask] = open(f)
  assert.deepEqual(ask!.options.map((o) => !!o.proof), [true, false])
  const refuses = { message: /Face ID|confírmalo/i }
  assert.throws(() => answerAsk(f.app, ask!.id, { option: ask!.options[0]!.id }, new Date(), PHONE), refuses)
  assert.throws(() => answerAsk(f.app, ask!.id, { option: ask!.options[0]!.id }, new Date(), PHONE, () => { throw new Error('Face ID no') }), refuses)
  // The same written in the chat of the phone: her card stays where it was.
  const went = await says(f, chat, 'sí', [{ name: 'ask_resolve', args: { id: ask!.id, respuesta: 'sí' } }], { source: 'iphone' })
  assert.match(said(went.at(-1)!).at(-1)!, refuses.message)
  assert.equal(readSettings(f.app).aloneDailyUsd, 2)
  assert.equal(open(f).length, 1)
  model.reply = () => 'Listo.'
  let proven = 0
  answerAsk(f.app, ask!.id, { option: ask!.options[0]!.id }, new Date(), PHONE, () => void proven++)
  await f.idle()
  assert.deepEqual([readSettings(f.app).aloneDailyUsd, proven], [5, 1])
})

test('a plain yes written in the chat counts when Faro had just put the question, or asked for it again; the words of the agent never do', async (t) => {
  const f = await boot(t)
  const chat = f.chat('Buscar', ['Hola', 'Hola.'])
  f.app.db.setSetting('web.privateSearchOnly', true)
  const SEARCH = { name: 'faro_configure', args: { name: 'privateSearchOnly', value: 'false' } }
  const resolve = (respuesta: string) => ({ name: 'ask_resolve', args: { id: open(f)[0]!.id, respuesta } })
  await says(f, chat, 'Vuelve a buscar en todas partes', [SEARCH])
  // The agent takes for a yes what is not one.
  const other = await says(f, chat, '¿Y qué cambia?', [resolve('sí')])
  assert.match(said(other.at(-1)!).at(-1)!, /Esa solo se cierra con un sí o un no suyo/)
  // …nor a yes to whatever came later.
  const late = await says(f, chat, 'Sí', [resolve('sí')])
  assert.match(said(late.at(-1)!).at(-1)!, /Esa solo se cierra con un sí o un no suyo/)
  assert.equal(readSettings(f.app).privateSearchOnly, true)

  await says(f, chat, 'Vuelve a buscar en todas partes, de verdad', [SEARCH])
  assert.equal(open(f).length, 1, 'the new question takes the place of the old one')
  const yes = await says(f, chat, 'Sí', [resolve('sí')])
  assert.match(said(yes.at(-1)!).at(-1)!, /Ya está cambiado: «privateSearchOnly» es false/)
  assert.equal(readSettings(f.app).privateSearchOnly, false)
  assert.equal(open(f).length, 0)

  // Asked for again in Faro's words, later in the same chat, it is that question that a bare yes answers.
  f.app.db.setSetting('web.privateSearchOnly', true)
  await says(f, chat, 'Vuelve a buscar en todas partes', [SEARCH])
  await says(f, chat, '¿Qué tiempo hace en Lisboa?', [], { then: 'Sol y 19 grados.' })
  await says(f, chat, 'Gracias', [], { then: '¿Vuelvo a buscar en todos entonces?' })
  const again = await says(f, chat, 'Sí', [resolve('sí')])
  assert.match(said(again.at(-1)!).at(-1)!, /Ya está cambiado: «privateSearchOnly» es false/)
})

test('a yes for something else changes nothing: one that speaks of another thing, one after another question, or a bare one where Faro asked by itself', async (t) => {
  const f = await boot(t)
  const chat = f.chat('Buscar', ['Hola', 'Hola.'])
  f.app.db.setSetting('web.privateSearchOnly', true)
  const isPrivate = () => readSettings(f.app).privateSearchOnly
  /** The question is put and Faro ends with `then`; she writes `text`, and the agent takes it for her answer. What it is told. */
  const after = async (then: string, text: string) => {
    await says(f, chat, 'Vuelve a buscar en todas partes', [{ name: 'faro_configure', args: { name: 'privateSearchOnly', value: 'false' } }], { then })
    const went = await says(f, chat, text, [{ name: 'ask_resolve', args: { id: open(f)[0]!.id, respuesta: 'sí' } }])
    return said(went.at(-1)!).at(-1)!
  }
  const NOT_FOR_IT = /un sí o un no suyo, claro, dicho después de la pregunta y para ella/
  for (const [then, text] of [
    ['Lo tienes en pantalla.', 'Sí, mándalo'],
    ['Lo tienes en pantalla. ¿Le mando ya el informe a Clara?', 'Sí'],
    ['Lo tienes en pantalla. ¿Le mando ya el informe a Clara?', 'No'],
    // Whatever is written around the other question, wherever it was said, and with a word of this one in it.
    ['Lo tienes en pantalla. **¿Le mando ya el informe a Clara?** 📨', 'Sí'],
    ['¿Le mando ya el informe a Clara?\n\nLo otro lo tienes en pantalla.', 'Sí'],
    // However it was offered, with a question mark or without.
    ['Lo tienes en pantalla. Dime si le mando ya el informe a Clara.', 'Vale'],
    ['Lo tienes en pantalla. Si quieres, le mando ya el informe a Clara.', 'Sí'],
    ['Lo tienes en pantalla. Mientras, puedo reservar el hotel de Lisboa.', 'Sí, hazlo'],
    ['Lo tienes en pantalla. Clara te ha escrito.', 'Vale'],
    ['Lo tienes en pantalla. ¿Lo dejo como está?', 'Sí'],
    ['Lo tienes en pantalla. ¿Busco mientras un hotel en Lisboa?', 'Sí'],
    ['Lo tienes en pantalla. ¿Busco mientras un hotel en Lisboa?', 'Sí, búscalo'],
    ['Lo tienes en pantalla. ¿Le mando ya el informe a Clara?', 'Sí, búscalo'],
    ['Lo tienes en pantalla. ¿Vuelvo a buscar hoteles en Lisboa?', 'Sí, vuelve a buscar'],
    ['Lo tienes en pantalla.', 'Sí, pero solo en DuckDuckGo'],
    ['Lo tienes en pantalla.', 'Vale, déjalo'],
  ] as const) assert.match(await after(then, text), NOT_FOR_IT, `${then} · ${text}`)
  assert.deepEqual([isPrivate(), open(f).length], [true, 1], 'and the question is still there')
  for (const [then, text] of [
    ['Lo tienes en pantalla. ¿Busco entonces en todos?', 'Sí, claro'],
    ['Lo tienes en pantalla. ¿Te parece bien?', 'Sí, sin problema'],
    ['Confírmamelo en pantalla y lo cambio.', 'Dale'],
    ['Lo tienes en pantalla. ¿Le mando ya el informe a Clara?', 'Sí, busca en todos los buscadores'],
    ['He buscado solo en DuckDuckGo y hay tres hoteles en Lisboa.', 'Sí, vuelve a buscar en todos'],
  ] as const) {
    assert.match(await after(then, text), /Ya está cambiado: «privateSearchOnly» es false/, `${then} · ${text}`)
    f.app.db.setSetting('web.privateSearchOnly', true)
  }

  // The other thing was asked before putting this one, in the same turn; or it is on another card.
  for (const a of open(f)) withdrawAsk(f.app, a.id)
  let step = 0
  model.reply = (r): Reply => (r.tools.length && !step++ ? { text: '¿Le mando ya el informe a Clara?', calls: [{ name: 'faro_configure', args: { name: 'privateSearchOnly', value: 'false' } }] } : 'Lo otro lo tienes en pantalla.')
  f.app.runtime.send(chat, { text: 'Vuelve a buscar en todas partes', source: 'mac' })
  await f.idle()
  const answers = async (text: string) => said((await says(f, chat, text, [{ name: 'ask_resolve', args: { id: open(f).find((a) => a.question.includes('buscadores'))!.id, respuesta: 'sí' } }])).at(-1)!).at(-1)!
  assert.match(await answers('Sí'), NOT_FOR_IT)
  assert.equal(isPrivate(), true)
  for (const a of open(f)) withdrawAsk(f.app, a.id)
  await says(f, chat, 'Vuelve a buscar en todas partes', [{ name: 'faro_configure', args: { name: 'privateSearchOnly', value: 'false' } }], { then: 'Lo tienes en pantalla.' })
  askSetting(f.app, { name: 'readsReddit', value: true }, { agentId: f.app.agents.main()!.id, conversationId: chat, originConversationId: chat, origin: 'chat', hers: true, foreground: true, from: 'desktop' })
  assert.equal(open(f).length, 2)
  assert.match(await answers('Sí'), NOT_FOR_IT)
  assert.deepEqual([isPrivate(), open(f).length], [true, 2])
  for (const a of open(f)) withdrawAsk(f.app, a.id)

  // One that Faro's own work left in their chat, whatever it had said there last.
  const own = f.chat('Cena', ['Reserva para cuatro', 'Listo.'])
  const left = async (text: string) => {
    for (const a of open(f)) withdrawAsk(f.app, a.id)
    const { ask } = askSetting(f.app, { name: 'aloneDailyUsd', value: 5 }, { agentId: f.app.agents.main()!.id, conversationId: own, originConversationId: own, origin: 'background', hers: false, foreground: false, from: 'desktop' })!
    return said((await says(f, own, text, [{ name: 'ask_resolve', args: { id: ask.id, respuesta: 'sí' } }])).at(-1)!).at(-1)!
  }
  assert.match(await left('Vale'), NOT_FOR_IT)
  assert.match(await left('Vale, sube a 9 al día'), NOT_FOR_IT, 'nor to another amount')
  assert.equal(readSettings(f.app).aloneDailyUsd, 2)
  assert.match(await left('Vale, sube a 5 al día'), /Ya está cambiado: «aloneDailyUsd» es 5/)
})

test('a yes is to the question as it was put: with another amount, a condition, only a part of it or anything it did not ask, it is a yes to something else', async (t) => {
  const f = await boot(t)
  f.app.db.setSetting('vigia.everyHours', 6)
  f.app.db.setSetting('web.privateSearchOnly', true)
  f.app.db.setSetting('power.keepAwake', 'always')
  /** What she may answer in every one of them, and what is no answer to any. */
  const EVERY = {
    es: { yes: ['Sí', 'Vale', 'Dale', 'Claro que sí', 'Pues sí', 'Que sí', 'Sí, hazlo', 'Sí, sin problema', 'Sí, no hay problema', '¿Por qué no?', 'Te doy permiso', 'Por supuesto', 'Sí, cuando quieras', 'Sí, porfa', 'Siii', '👍', 'Me parece bien', 'Acepto', 'Sí, hágalo', 'Te digo que sí'], no: ['Sí, mándalo', 'Vale, para', 'Vale, déjalo', 'Vale, déjalo así', 'Ok, luego lo miro', 'Vale, ya lo hago yo', 'Sí, pero solo hoy', 'Sí, contéstale', 'Sí, cuéntalo', 'Sí, si me avisas antes', '¿Sí?', 'Claro que no', 'Vale, luego te digo', 'Bueno, si me lo explicas', 'Que si es seguro', 'Si puedes', ''] },
    en: { yes: ['Yes', 'Sure', 'Of course', 'Go for it', 'Yes, do it', 'Yes, no problem', 'Sounds good', 'Yes, that’s fine', 'That’s fine', 'Yup', 'Yes pls', 'Yes, I’m sure', 'OK with me'], no: ['Yes, send it', 'OK, I’ll do it', 'Yes, but only today', 'OK, later', 'Of course, later', 'OK, leave it', 'Yes, keep it as it is', 'Yes, unless it rains', 'Yeah, right'] },
  }
  /** And what is one to this question only, or not to it: a verb of its own, its amount, what it asks for whole. */
  const OF: [name: string, value: unknown, lang: 'es' | 'en', yes: string[], no: string[]][] = [
    ['aloneDailyUsd', 5, 'es', ['Sí, súbelo', 'Sí, súbelo a 5', 'Súbelo a 5', 'Sí, pon 5', 'Sí, hasta 5', 'Vale, sube a cinco al día', 'Sí, 5 dólares'], ['Vale, a 3', 'Sí, 3 al día', 'Vale, sube a tres al día', 'Súbelo a 3', 'Sí, a 2', 'Sí, el doble', 'Sí, 5 euros', 'Vale, un dólar', 'Está bien lo de ahora']],
    ['aloneDailyUsd', 15, 'es', ['Sí, súbelo a 15'], ['Vale, sube a 5 al día', 'Sí, a 1']],
    ['aloneDailyUsd', 5, 'en', ['Yes, raise it', 'Yes, $5', 'OK, five a day', 'Yes, make it 5'], ['Yes, $3', 'Yes, to 2', 'Yes, double it', 'OK, now is fine', 'OK, I can raise it']],
    ['aloneDailyUsd', 0, 'es', ['Sí, quítalo'], ['Vale, a 5']],
    ['reviewHours', 2, 'es', ['Sí, cada 2 horas', 'Sí, cada dos horas', 'Sí, repásalo'], ['Sí, cada 4 horas', 'Vale, cada hora', 'Sí, cada 6 horas', 'Sí, el correo']],
    ['reviewHours', 1, 'es', ['Sí, cada hora'], ['Sí, cada 2 horas']],
    ['reviewHours', 2, 'en', ['Yes, every two hours'], ['Yes, every 4 hours', 'Yes, every hour']],
    ['privateSearchOnly', false, 'es', ['Sí, busca en todos', 'Sí, vuelve a buscar en todos los buscadores'], ['Sí, solo en DuckDuckGo', 'Sí, en DuckDuckGo', 'Vale, DuckDuckGo está bien', 'Sí, búscame un hotel', 'Vale, lo busco']],
    ['readsReddit', true, 'es', ['Sí, léelo', 'Sí, léelo con mi cuenta', 'Sí, usa mi cuenta'], ['Sí, lee el correo', 'Vale, lo leo', 'Vale, busca algo']],
    ['readsReddit', true, 'en', ['Yes, read it', 'Yes, with my account'], ['Yes, read my mail']],
    ['ownSearch', true, 'es', ['Sí, busca también con Exa', 'Sí, con Exa'], ['Sí, búscame un hotel', 'Vale, lo busco', 'Sí, búscalo por tu cuenta', 'Sí, mira mi cuenta', 'Sí, mira algo por tu cuenta']],
    ['ownSearch', true, 'en', ['Yes, use Exa', 'Yes, with Exa too'], ['Yes, book the hotel', 'Yes, look it up', 'Yes, look it up on your own', 'Yes, look up my own calendar']],
    ['useCodes', true, 'es', ['Sí, léelos'], ['Sí, por correo', 'Sí, los de Mensajes', 'Vale, los pido']],
    ['keepDisplayAwake', true, 'es', ['Sí, siempre encendida'], ['Vale, que se bloquee']],
  ]
  for (const [name, value, lang, yes, no] of OF) {
    setLanguage(lang)
    const { question } = herQuestion(f.app, name, value, 'desktop')!
    for (const text of [...EVERY[lang].yes, ...yes]) assert.ok(agrees(text, { question, value }), `${question} · ${text}`)
    for (const text of [...EVERY[lang].no, ...no]) assert.equal(agrees(text, { question, value }), undefined, `${question} · ${text}`)
  }
  // Of several places, one is not all of them, nor when two begin the same.
  const PLACES = { question: '¿Miro en Google Drive, Google Calendar y Notion cuando trabajo por mi cuenta? Solo para leer.', value: 'Google Drive, Google Calendar, Notion' }
  for (const text of ['Sí, mira en Google Drive, en Google Calendar y en Notion', 'Sí, en todos']) assert.ok(agrees(text, PLACES), text)
  for (const text of ['Sí, en Notion', 'Sí, en Google Calendar', 'Sí, en Google Drive y en Notion', 'Sí, en Dropbox']) assert.equal(agrees(text, PLACES), undefined, text)
  for (const text of ['No', 'No, gracias', 'Ahora no', 'Por ahora no', 'No, déjalo así', 'Déjalo como está', 'Not now', 'No, leave it', 'I’d rather not']) assert.ok(saysNo(text), text)
  for (const text of ['No sé', 'No, súbelo a 10', 'No hay problema', 'Déjalo en 5', 'Sí']) assert.equal(saysNo(text), false, text)
})

test('what Faro says around a question: where it is and what it waits for are about it, whatever else is not', async (t) => {
  const f = await boot(t)
  const OF = {
    es: [
      ['Te lo he dejado en pantalla: en cuanto digas que sí, lo cambio.', 'Para subirlo a 5 $ al día necesito tu sí.', 'Confírmame en pantalla y lo subo.', 'Dime sí o no.', '¿Me das tu sí?', '¿Te parece bien?', '¿Lo subo entonces?'],
      ['¿Lo mando?', '¿Le contesto?', '¿Lo dejo así?', '¿Lo dejo?', '¿Subo también las fotos del día?', '¿Lo subo solo a 3?', '¿Prefieres otra cantidad?', '¿Algo más?', 'Tengo la foto lista.'],
    ],
    en: [
      ['It’s on your screen: tell me yes and I’ll raise it.', 'Can you confirm?', 'Is that okay with you?', 'I need your OK for that.', 'Shall I raise it to $5 a day then?', 'That one’s your call.'],
      ['I can also send Clara the report if you want.', 'Shall I send it?', 'Shall I tell them?', 'Shall I leave it as it is?', 'Shall I raise it to 3?', 'Anything else?'],
    ],
  } as const
  for (const lang of ['es', 'en'] as const) {
    setLanguage(lang)
    const asked = { question: herQuestion(f.app, 'aloneDailyUsd', 5, 'desktop')!.question, value: 5 }
    for (const text of OF[lang][0]) assert.ok(sentencesOf(text).every((s) => asksFor(s, asked)), text)
    for (const text of OF[lang][1]) assert.ok(!asksFor(text, asked), text)
  }
})

test('typed on the question itself it is read the same: another amount is no yes', async (t) => {
  const f = await boot(t)
  const chat = f.chat('Gasto', ['Hola', 'Hola.'])
  await says(f, chat, 'Sube a 5 dólares al día lo que puedes gastar solo', [SPEND])
  model.reply = () => 'Entonces a 3.'
  answerAsk(f.app, open(f)[0]!.id, { text: 'Vale, a 3', plain: true }, new Date(), MAC)
  await f.idle()
  assert.equal(readSettings(f.app).aloneDailyUsd, 2)
  await says(f, chat, 'Sube a 5 dólares al día lo que puedes gastar solo', [SPEND])
  answerAsk(f.app, open(f)[0]!.id, { text: 'Sí, súbelo a 5', plain: true }, new Date(), MAC)
  await f.idle()
  assert.equal(readSettings(f.app).aloneDailyUsd, 5)
})

test('what cannot be asked where she is, is told; an incognito chat keeps no question', async (t) => {
  const f = await boot(t)
  f.app.db.setSetting('mac.whileLocked', 'stop')
  const LOCKED = { name: 'faro_configure', args: { name: 'macWhileLocked', value: 'background' } }
  const chat = f.chat('Bloqueada', ['Hola', 'Hola.'])
  const phone = await says(f, chat, 'Sigue trabajando con la Mac bloqueada', [LOCKED], { source: 'iphone' })
  assert.match(said(phone.at(-1)!).at(-1)!, /lo cambia ella en la Mac, en Ajustes › Esta Mac/)
  assert.equal(open(f).length, 0)
  await says(f, chat, 'Sigue trabajando con la Mac bloqueada', [LOCKED])
  assert.equal(open(f)[0]!.question, '¿Sigo usando tus apps en segundo plano cuando la pantalla está bloqueada?')

  const hidden = f.chat('', ['Hola', 'Hola.'], { incognito: true })
  const incognito = await says(f, hidden, 'Sube a 5 dólares al día lo que puedes gastar solo', [SPEND])
  assert.match(said(incognito.at(-1)!).at(-1)!, /en incógnito no queda ninguna pregunta/)
  assert.equal(open(f).length, 1)
  assert.equal(readSettings(f.app).aloneDailyUsd, 2)
})

test('every change that is hers to confirm has its question, short and in both languages', async (t) => {
  const f = await boot(t)
  f.app.db.setSetting('power.keepAwake', 'always')
  f.app.db.setSetting('mac.whileLocked', 'stop')
  f.app.db.setSetting('web.privateSearchOnly', true)
  f.app.db.setSetting('vigia.everyHours', 3)
  const next: Record<string, unknown[]> = {
    reviewHours: [1, 2], aloneDailyUsd: [5, 2.5, 0], memoryModel: ['fake-faro/otro'], privateSearchOnly: [false], ownSearch: [true], readsReddit: [true], macWhileLocked: ['background'], keepDisplayAwake: [true], useCodes: [true],
  }
  for (const lang of ['es', 'en']) {
    setLanguage(lang)
    for (const [name, values] of Object.entries(next)) for (const value of values) {
      const asked = herQuestion(f.app, name, value, 'desktop')
      assert.ok(asked && asked.question.length <= 160 && /[?.]$/.test(asked.question) && !/undefined|\{|NaN/.test(asked.question), `${lang} ${name} ${JSON.stringify(value)}: ${asked?.question}`)
    }
  }
  // Whoever adds a setting with a direction that is hers writes its question too; these have a step of their own.
  const mute = SETTINGS.filter((e) => (e.whoFor || e.who === 'confirm') && !e.asks).map((e) => e.name)
  assert.deepEqual(mute, ['onboarding', 'paused'])
  // The tighter way is still the chat's: nothing to ask.
  for (const [name, value] of [['reviewHours', 6], ['reviewHours', 0], ['aloneDailyUsd', 1], ['memoryModel', null], ['keepDisplayAwake', false], ['useCodes', false], ['readsReddit', false], ['ownSearch', false]] as const) assert.equal(herQuestion(f.app, name, value, 'desktop'), undefined, name)
})
