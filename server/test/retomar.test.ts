// Taking a conversation up again: what Faro is told of the time that has gone by there, of what it did for it meanwhile,
// and how to take her to a moment it remembers. Facts in the turn's <contexto>, never a rule. Real App, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, turns } from './support/faro.ts'

type Faro = Awaited<ReturnType<typeof boot>>
const DAY = 86_400_000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const QUIET = /^Lo último que se dijo aquí: (.+)$/m
const quiet = (context: string) => QUIET.exec(context)?.[1]
/** What it did for that chat by itself, told in this turn: the lines under its heading. */
const own = (context: string) => {
  const lines = context.split('\n')
  const from = lines.findIndex((l) => l.startsWith('Lo tuyo fuera de este chat'))
  return from < 0 ? [] : lines.slice(from + 1).filter((l) => /^(- |\(y )/.test(l))
}

/** An errand of that chat, done some days ago. */
function errand(f: Faro, conversationId: string, title: string, daysAgo: number, result = 'Hecho.') {
  const task = f.app.tasks.create({ agentId: f.agent.id, originConversationId: conversationId, title, instructions: 'Hazlo', schedule: { type: 'once', at: new Date(Date.now() + DAY).toISOString() } })
  f.app.db.run("UPDATE tasks SET enabled = 0, last_run_at = ?, last_outcome = 'completed', last_result = ? WHERE id = ?", ago(daysAgo), result, task.id)
  return task.id
}

test('it knows how long nothing was said here, once, and only when that is long', async (t) => {
  const f = await boot(t)
  const c = f.chat('Reforma', ['Quiero cambiar el suelo del salón', 'Te busco opciones de roble.'], { daysAgo: 20 })
  assert.match(quiet(await f.say(c, 'Al final lo quiero de pino'))!, /^hace 3 semanas \(.+\)$/)
  assert.equal(quiet(await f.say(c, 'Y el rodapié igual')), undefined, 'they are talking now')
  assert.equal(quiet(await f.say(f.app.conversations.create(f.agent.id).id, 'Hola')), undefined, 'nothing was said yet')
  f.age(c, 1 / 24)
  assert.equal(quiet(await f.say(c, '¿Lo tienes?')), undefined, 'an hour is the same conversation')
})

test('after long enough for nothing to be cached, what it knows of her is written anew instead of patched', async (t) => {
  const f = await boot(t)
  const c = f.app.conversations.create(f.agent.id).id
  const lives = (city: string) => f.app.memory.setProfile(`## Quién eres\nTe llamas Hermes y vives en ${city}.`)
  const system = () => JSON.stringify(turns().at(-1)!.system)
  await f.say(c, 'Hola')
  lives('Valencia')
  assert.match(await f.say(c, '¿Qué tal?'), /Cambió lo que sabes de tu persona:\n- Ahora: .*Valencia/)
  assert.doesNotMatch(system(), /Valencia/, 'while they talk, the beginning of the prompt stays as it was')
  f.age(c, 1)
  lives('Cádiz')
  assert.doesNotMatch(await f.say(c, 'Sigo aquí'), /Cambió lo que sabes/)
  assert.match(system(), /Cádiz/)
})

test('what it did for this chat since she last wrote in it is told, however long ago; of many, the latest, and how many more', async (t) => {
  const f = await boot(t)
  const c = f.chat('Piso', ['Avísame de pisos en Triana', 'Te aviso.'], { daysAgo: 30 })
  const other = f.chat('Otra cosa', ['Hola', 'Hola.'], { daysAgo: 30 })
  errand(f, c, 'Llamar a la inmobiliaria', 12)
  errand(f, c, 'Mirar el catastro', 11, 'NADA')
  errand(f, other, 'Regar', 12)
  assert.deepEqual(own(await f.say(c, '¿Cómo va?')).map((l) => /«(.+?)» → (\S+)/.exec(l)!.slice(1)), [['Llamar a la inmobiliaria', 'hecha']])
  assert.deepEqual(own(await f.say(c, 'Vale')), [], 'told once')
  for (let i = 1; i <= 8; i++) errand(f, other, `Recado ${i}`, 9 - i)
  const lines = own(await f.say(other, '¿Qué has hecho?'))
  assert.deepEqual(lines.map((l) => /«(.+?)»/.exec(l)?.[1] ?? l), ['Recado 8', 'Recado 7', 'Recado 6', 'Recado 5', 'Recado 4', '(y 4 más, de antes)'])
})

test('two messages of hers read together: what was done before the first of them is told', async (t) => {
  const f = await boot(t)
  const c = f.app.conversations.create(f.agent.id).id
  const hold = Promise.withResolvers<string>()
  model.reply = () => hold.promise
  f.app.runtime.send(c, { text: 'Encarga las peonías', source: 'mac' })
  errand(f, c, 'Encargar las peonías', -1 / DAY)
  f.app.runtime.send(c, { text: '¿Ya está?', source: 'mac' })
  f.app.runtime.send(c, { text: 'Me corre prisa', source: 'mac' })
  hold.resolve('Voy.')
  await f.idle()
  const contexts = f.app.conversations.messages(c).filter((m) => m.role === 'user').map((m) => own(m.context ?? ''))
  assert.equal(contexts.flat().filter((l) => l.includes('Encargar las peonías')).length, 1, JSON.stringify(contexts))
})

test('a moment it remembers can be linked, and is told how; what has no moment to go to says nothing of links', async (t) => {
  const f = await boot(t)
  f.chat('Lentejas', ['Dame una receta de lentejas sin chorizo', 'Con calabaza y comino.'], { daysAgo: 33 })
  f.chat('Obras de casa', ['La caldera Baxi la quiero en la terraza, junto al lavadero', 'Apuntado: irá en la terraza.'], { daysAgo: 9 })
  const context = await f.say(f.app.conversations.create(f.agent.id).id, '¿Dónde dije que iba la caldera?')
  const [, ref] = /en «Obras de casa» \[(r\d+)\]/.exec(context)!
  assert.ok(ref)
  assert.match(context, /^Lo que recuerdas de esto \(.+; si le sirve ir a un momento, enlázalo: \[texto\]\(faro:r123\)\):$/m)
})
