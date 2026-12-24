// Faro asks her as little as it can: what she asked for has her yes, and one that keeps ending with «shall I…?» is told
// so beside her next message (agents/asking.ts). Real App, invented data.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, model, sent, turns } from './support/faro.ts'

const { askedLately, endsAsking } = await import('../src/agents/asking.ts')
const { askPerson } = await import('../src/tools/proactive.ts')

test('an answer that ends by asking is told from one that only holds a question', () => {
  for (const text of ['He dejado el borrador. ¿Lo publico?', 'Está listo. **¿Lo envío?**', 'Done. Shall I send it?  \n', '«¿Sigo?»', '你要我发送吗？']) assert.equal(endsAsking(text), true, text)
  for (const text of ['¿Por qué tarda? Porque el puente está cortado.', 'Lo publiqué a las nueve.', 'Me preguntó «¿vienes?» y le dije que sí.', '']) assert.equal(endsAsking(text), false, text)
})

const NOTE = /De tus últimas \d respuestas, \d acabaron preguntándole algo\. Lo que puedas averiguar o decidir tú, hazlo y cuéntaselo hecho\./

test('Faro is told when it has been asking too much, only while it does and only where it may decide', async t => {
  const f = await boot(t)
  const chat = f.chat('Balcón', ['Hola', 'Hola.', 'Prepara el comentario', 'Hecho. ¿Lo publico?', 'Sí', 'Publicado.', 'Busca una maceta', 'Encontré dos. ¿Quieres que las compare?'])
  model.reply = () => 'He pedido la de barro.'
  assert.match(await f.say(chat, 'La de barro'), /De tus últimas 4 respuestas, 2 acabaron preguntándole algo\./)
  assert.match(sent(turns()[0]), NOTE)
  // It did without this time: it is not told again, until it asks once more.
  model.reply = () => 'Cuesta nueve euros. ¿La pido ya?'
  assert.doesNotMatch(await f.say(chat, '¿Cuánto cuesta?'), NOTE)
  assert.match(await f.say(chat, 'Claro'), /De tus últimas 6 respuestas, 3 acabaron/)
  // One question in a while is no habit.
  const other = await boot(t)
  const one = other.chat('Luz', ['Hola', 'Hola.', 'Mira la factura', 'Son 40 €. ¿Es tu casa o la del pueblo?'])
  assert.doesNotMatch(await other.say(one, 'La del pueblo'), NOTE)
})

test('what a private chat, a routine or another day asked does not count, and nothing is said where she wants to be asked', async t => {
  const f = await boot(t)
  const asks = ['Uno', '¿Lo hago?', 'Dos', '¿Sigo?', 'Tres', '¿Te lo mando?']
  f.chat('', asks, { incognito: true })
  f.chat('Rutina', asks, { kind: 'task' })
  f.chat('Hace días', asks, { daysAgo: 4 })
  assert.equal(askedLately(f.app, f.agent.id), undefined)
  f.chat('Hoy', asks)
  assert.match(askedLately(f.app, f.agent.id)!, /De tus últimas 3 respuestas, 3 acabaron/)
  f.app.db.setSetting('autonomy', 'ask')
  assert.equal(askedLately(f.app, f.agent.id), undefined)
})

test('from the fourth question in a few hours, what Faro reads back says how many they are', async t => {
  const f = await boot(t)
  const chat = f.chat('Mudanza', ['Hola', 'Hola.'])
  const ctx = { app: f.app, agent: f.agent, conversationId: chat, runId: 'run', signal: new AbortController().signal, depth: 0, tainted: false } as any
  const ask = async (pregunta: string) => (await askPerson.run({ pregunta, opciones: [{ etiqueta: 'La primera' }, { etiqueta: 'La segunda' }] }, ctx)).content
  for (const one of ['¿Qué furgoneta alquilo?', '¿A qué hora empiezan los mozos?', '¿Dónde dejo el piano?']) assert.doesNotMatch(await ask(one), /pregunta que le haces/)
  assert.match(await ask('¿Con qué seguro viaja la vajilla?'), /Es la 4\.ª pregunta que le haces en unas horas: lo próximo que puedas decidir tú, decídelo y cuéntaselo\.$/)
  // Those of yesterday are another day's.
  f.app.db.run('UPDATE asks SET created_at = ?', new Date(Date.now() - 20 * 3_600_000).toISOString())
  assert.doesNotMatch(await ask('¿Aviso al portero del camión?'), /pregunta que le haces/)
})
