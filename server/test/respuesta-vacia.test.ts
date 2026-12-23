import assert from 'node:assert/strict'
import test from 'node:test'
import { boot, model, sent, turns } from './support/faro.ts'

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

test('work of its own that has nothing to say stays silent', async (t) => {
  const f = await boot(t)
  const id = f.chat('Por dentro', [])
  model.reply = () => ''
  assert.equal(await f.app.runtime.turn(id, { source: 'task', text: 'Mira si hay algo nuevo' }, { depth: 0, background: true, alone: 'routine' }), '')
  assert.equal(turns().length, 1)
  assert.deepEqual(read(f, id), [])
})
