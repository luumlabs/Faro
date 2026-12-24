import assert from 'node:assert/strict'
import test from 'node:test'
import type { Schedule } from '../src/services/basics.ts'
import { boot, model, sent, turns, type Reply } from './support/faro.ts'

/*
 * A model that closes its turn without writing a word, as small ones do after a tool or after thinking. She asked for
 * something: it is asked once for its answer, and if there is none she is told, instead of being left with nothing.
 */

const read = (f: Awaited<ReturnType<typeof boot>>, id: string) =>
  f.app.conversations.messages(id).filter((m) => !m.hidden && m.role === 'assistant' && m.content).map((m) => (m.source === 'agent' ? m.content : `${m.source}: ${m.content}`))
const NO_WORDS = /Cerraste sin escribir nada/

test('a model that closed without a word is asked once for its answer, and that is what she reads', async (t) => {
  const f = await boot(t)
  const id = f.chat('Bufanda', [])
  let n = 0
  model.reply = (req) => {
    if (!String(req.cacheKey ?? '').startsWith('agent:')) return 'Vale.'
    n++
    if (n === 1) return { text: 'Lo miro.', calls: [{ name: 'memory_search', args: { query: 'bufanda' } }] }
    return n === 2 ? '' : 'No tengo nada apuntado de la bufanda.'
  }
  await f.say(id, '¿De qué color era la bufanda?')
  assert.deepEqual(read(f, id), ['Lo miro.', 'No tengo nada apuntado de la bufanda.'])
  assert.equal(turns().length, 3)
  assert.match(sent(turns()[2]), NO_WORDS)
  assert.ok(!f.app.conversations.messages(id).some((m) => m.role === 'assistant' && !m.content && !m.toolCalls?.length), 'the empty reply is not kept')
})

test('one that writes nothing twice is not asked again, and she is told so', async (t) => {
  const f = await boot(t)
  const id = f.chat('Hola', [])
  model.reply = (req) => (String(req.cacheKey ?? '').startsWith('agent:') ? '  \n' : 'Vale.')
  await f.say(id, 'Hola')
  assert.deepEqual(read(f, id).filter((m) => m.trim()), ['error: El modelo terminó sin escribir ninguna respuesta. Pídemelo otra vez o elige otro en Ajustes › Modelo de IA.'])
  assert.equal(turns().length, 2)
})

test('what it has just put before her can be the whole answer', async (t) => {
  const f = await boot(t)
  const id = f.chat('Precios', [])
  let n = 0
  model.reply = (req) => {
    if (!String(req.cacheKey ?? '').startsWith('agent:')) return 'Vale.'
    return n++ ? '' : { calls: [{ name: 'show_table', args: { title: 'Precios', columns: ['Tienda', 'Precio'], rows: [['Una', '12 €'], ['Otra', '14 €']] } }] }
  }
  await f.say(id, 'Hazme una tabla de los precios')
  assert.ok(f.app.conversations.messages(id).some((m) => m.role === 'tool' && (m.meta as any)?.visual), 'the table is there')
  assert.equal(turns().length, 2)
  assert.ok(!turns().some((r) => NO_WORDS.test(sent(r))))
})

test('only what the last step showed answers for it: something else was done after the table', async (t) => {
  const f = await boot(t)
  const id = f.chat('Precios', [])
  let n = 0
  model.reply = (req) => {
    if (!String(req.cacheKey ?? '').startsWith('agent:')) return 'Vale.'
    n++
    if (n === 1) return { calls: [{ name: 'show_table', args: { title: 'Precios', columns: ['Tienda', 'Precio'], rows: [['Una', '12 €'], ['Otra', '14 €']] } }] }
    if (n === 2) return { calls: [{ name: 'memory_search', args: { query: 'tiendas' } }] }
    return n === 3 ? '' : 'De esas tiendas no tengo nada apuntado.'
  }
  await f.say(id, 'Hazme una tabla de los precios y mira qué sabes de esas tiendas')
  assert.deepEqual(read(f, id), ['De esas tiendas no tengo nada apuntado.'])
  assert.equal(turns().length, 4)
})

/** A task she was promised to hear of: each run's requests, how it ended, what she was told of it and what its room shows. */
function promised(f: Awaited<ReturnType<typeof boot>>, title: string, schedule: Schedule, over: { reminder?: boolean } = {}) {
  const { id } = f.app.tasks.create({ agentId: f.agent.id, title, instructions: 'Mira los vuelos del viernes.', schedule, originConversationId: f.chat('Viaje', []), notifyOnCompletion: true, ...over })
  return async (...replies: Reply[]) => {
    const asked = turns().length
    const told = new Set(f.app.notifications.list().map((n) => n.id))
    model.reply = (req) => (String(req.cacheKey ?? '').startsWith('agent:') ? replies.shift() ?? '' : 'Vale.')
    await f.app.runtime.runTask(f.app.tasks.get(id))
    const task = f.app.tasks.get(id)
    return {
      asked: turns().length - asked, outcome: task.lastOutcome,
      told: f.app.notifications.list().filter((n) => !told.has(n.id)).map((n) => `${n.title}: ${n.body}`),
      room: f.app.conversations.messages(task.conversationId!).filter((m) => m.role !== 'user').map((m) => m.toolName ?? m.content).filter(Boolean),
    }
  }
}
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString()
const notify = { calls: [{ name: 'notify_user', args: { title: 'Vuelos', body: 'El más barato sale a las 9.' } }] }
const COULD_NOT = 'El modelo terminó sin escribir ninguna respuesta. Pídemelo otra vez o elige otro en Ajustes › Modelo de IA.'

test('a task she was promised to hear of is asked for its answer too, and with none it is told as one that could not', async (t) => {
  const f = await boot(t)
  const once = () => promised(f, 'Buscar vuelos', { type: 'once', at: inAnHour() })
  assert.deepEqual(await once()('', 'El más barato sale a las 9.'), { asked: 2, outcome: 'completed', told: ['Tarea terminada · Buscar vuelos: El más barato sale a las 9.'], room: ['El más barato sale a las 9.'] })
  assert.deepEqual(await once()('', ''), { asked: 2, outcome: 'failed', told: [`No pude hacer «Buscar vuelos»: ${COULD_NOT}`], room: [COULD_NOT] })
  // A reminder too, each time it is due.
  const daily = await promised(f, 'La pastilla', { type: 'daily', time: '09:00' }, { reminder: true })('', '')
  assert.deepEqual([daily.asked, daily.outcome, daily.told], [2, 'failed', [`No pude hacer «La pastilla»: ${COULD_NOT}`]])
  // Its answer came with a note it took.
  const noted = await once()({ text: 'El más barato sale a las 9.', calls: [{ name: 'memory_remember', args: { text: 'El vuelo de las 9 suele ser el más barato.' } }] }, '')
  assert.deepEqual([noted.asked, noted.outcome, noted.told], [2, 'completed', ['Tarea terminada · Buscar vuelos: El más barato sale a las 9.']])
  // It told her itself: that is its end.
  const itself = await once()({ calls: [{ name: 'notify_user', args: { ...notify.calls[0]!.args, nivel: 'ahora' } }] }, '')
  assert.deepEqual([itself.asked, itself.outcome, itself.told], [2, 'completed', ['Vuelos: El más barato sale a las 9.']])
})

test('a review that ends without a word found nothing new: it is not asked, she is told nothing, and what she saw last stays in view', async (t) => {
  const f = await boot(t)
  const review = promised(f, 'Precio del vuelo', { type: 'interval', minutes: 60 })
  assert.deepEqual(await review('Bajó a 90 €.'), { asked: 1, outcome: 'completed', told: ['Tarea terminada · Precio del vuelo: Bajó a 90 €.'], room: ['Bajó a 90 €.'] })
  assert.deepEqual(await review(''), { asked: 1, outcome: 'completed', told: [], room: ['Bajó a 90 €.'] })
  assert.deepEqual(await review({ text: 'Lo miro.', calls: [{ name: 'memory_search', args: { query: 'vuelo' } }] }, ''), { asked: 2, outcome: 'completed', told: [], room: ['Bajó a 90 €.'] })
  // What it did put before her stays: a table, which is its answer, and a notice of its own, which opens there.
  const table = await review({ calls: [{ name: 'show_table', args: { title: 'Precios', columns: ['Día', 'Precio'], rows: [['Lunes', '90 €'], ['Martes', '95 €']] } }] }, '')
  assert.deepEqual(table, { asked: 2, outcome: 'completed', told: ['Tarea terminada · Precio del vuelo: Tu respuesta está lista.'], room: ['Bajó a 90 €.', 'show_table'] })
  const own = await review(notify, '')
  assert.deepEqual(own, { asked: 2, outcome: 'completed', told: ['Vuelos: El más barato sale a las 9.'], room: ['Bajó a 90 €.', 'show_table', 'notify_user'] })
})

test('work of its own that has nothing to say stays silent', async (t) => {
  const f = await boot(t)
  const id = f.chat('Por dentro', [])
  model.reply = () => ''
  assert.equal(await f.app.runtime.turn(id, { source: 'task', text: 'Mira si hay algo nuevo' }, { depth: 0, background: true, alone: 'routine' }), '')
  assert.equal(turns().length, 1)
  assert.deepEqual(read(f, id), [])
})
