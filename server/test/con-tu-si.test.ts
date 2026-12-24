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

test('a plain yes written in the chat counts when it is the first thing she says after the question; the words of the agent never do', async (t) => {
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
  ] as const) assert.match(await after(then, text), NOT_FOR_IT, `${then} · ${text}`)
  assert.deepEqual([isPrivate(), open(f).length], [true, 1], 'and the question is still there')
  for (const [then, text] of [
    ['Lo tienes en pantalla. ¿Busco entonces en todos?', 'Sí, claro'],
    ['Lo tienes en pantalla. ¿Le mando ya el informe a Clara?', 'Sí, busca en todos los buscadores'],
  ] as const) {
    assert.match(await after(then, text), /Ya está cambiado: «privateSearchOnly» es false/, `${then} · ${text}`)
    f.app.db.setSetting('web.privateSearchOnly', true)
  }

  // One that Faro's own work left in their chat.
  const own = f.chat('Cena', ['Reserva para cuatro', 'Hecho: a las nueve.'])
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
    reviewHours: [1, 2], aloneDailyUsd: [5, 2.5, 0], memoryModel: ['fake-faro/otro'], privateSearchOnly: [false], readsReddit: [true], macWhileLocked: ['background'], keepDisplayAwake: [true], useCodes: [true],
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
  for (const [name, value] of [['reviewHours', 6], ['reviewHours', 0], ['aloneDailyUsd', 1], ['memoryModel', null], ['keepDisplayAwake', false], ['useCodes', false], ['readsReddit', false]] as const) assert.equal(herQuestion(f.app, name, value, 'desktop'), undefined, name)
})
