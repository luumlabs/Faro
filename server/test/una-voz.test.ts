import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent, turns, type Reply } from './support/faro.ts'
import { until } from './support/wait.ts'
import { publicMessage } from '../src/agents/conversations.ts'
import { bus, type FaroEvent } from '../src/bus.ts'
import type { ToolResult } from '../src/tools/types.ts'

/*
 * One voice (agents/runtime.ts): what she writes while Faro works is answered by the work itself, with everything it has
 * done and read in front of it, whole and once. A reply made apart, of the talk alone, had told her that something was not
 * sent that had been. Everybody here is invented.
 */

const { browserTools } = await import('../src/tools/browser.ts')

/** A step on a page there is no browser for here. */
function onPage(t: TestContext, name: string, run: () => Promise<ToolResult>) {
  const tool = browserTools.find((x) => x.name === name)!
  t.mock.method(tool, 'describe', async () => ({ tool: name, category: 'browser', tier: 0, title: name, details: {} }))
  t.mock.method(tool, 'run', run)
}

/** A work in a shop's help chat: each reply of `script` in turn, and `during[n]` said by her while the nth page step runs. */
async function shop(t: TestContext, script: Reply[], during: Record<number, string>) {
  const s = await boot(t)
  const c = s.app.conversations.create(s.agent.id, 'chat', 'Pedido')
  const ran: string[] = []
  for (const name of ['browser_type', 'browser_snapshot', 'browser_wait'])
    onPage(t, name, async () => {
      const n = ran.push(name)
      if (during[n]) s.app.runtime.send(c.id, { text: during[n]!, source: 'iphone' })
      return { content: 'Nuria: Gracias, comprobado. Lo miro con el almacén.' }
    })
  const asked: ReturnType<typeof turns> = []
  model.reply = (req) => (String(req.cacheKey ?? '').startsWith('agent:') ? (asked.push(structuredClone({ ...req, signal: undefined, onMove: undefined, onRetry: undefined, monitorContext: undefined })), script[asked.length - 1] ?? 'No debía preguntarse más.') : 'Vale.')
  const events: FaroEvent[] = []
  const off = bus.subscribe((e) => void events.push(e))
  t.after(async () => off())
  await s.say(c.id, 'Pregunta cuándo llega mi mesa. Mi código postal es el 46001: dáselo si lo piden.')
  const stored = s.app.conversations.messages(c.id, { includeHidden: true })
  return { ...s, id: c.id, ran, asked, events, stored, seen: stored.filter((m) => !m.hidden).map((m) => publicMessage(m)) }
}
const type = { name: 'browser_type', args: { ref: 'e1', text: '46001', efecto: 'enviar', para_que: 'dar el código postal' } }
const look = { name: 'browser_snapshot' }
const wait = { name: 'browser_wait', args: { segundos: 10 } }
const WRITTEN = /te lo escribe mientras trabajas/
const LEFT = /Ya ha leído tu respuesta/

test('what she asks as it works is answered by the work, with all it has done in front: once, whole, and it goes on', async (t) => {
  const answer = 'Sí, se lo mandé y lo dio por comprobado. Sigo esperando la fecha.'
  const s = await shop(t, [{ text: 'Le doy el código postal.', calls: [type] }, { calls: [wait] }, { text: answer, calls: [wait] }, 'Llega el jueves.', 'FIN'], { 2: '¿les mandaste el código postal o no?' })
  const [, before, asked, after] = s.asked
  // The same request as any other step of it: what it sent and what came back are there, with her words after them.
  assert.match(sent(asked), /Gracias, comprobado[\s\S]*¿les mandaste el código postal o no\?/)
  assert.match(sent({ messages: asked!.messages.slice(-1) } as any), WRITTEN)
  assert.equal(asked!.system, before!.system)
  assert.deepEqual(asked!.tools, before!.tools)
  assert.deepEqual(asked!.messages.slice(0, before!.messages.length), before!.messages, 'nothing that was read is read again')
  // On her screen: one message with her answer, whole, and the step it went on with under it.
  assert.deepEqual(s.seen.slice(s.seen.findIndex((m) => m.source === 'during-work')).map((m) => [m.role, m.source, m.content, m.toolCalls?.map((x: any) => x.name)]), [
    ['assistant', 'during-work', answer, undefined],
    ['assistant', 'agent', '', ['browser_wait']],
    ['tool', 'tool', 'Nuria: Gracias, comprobado. Lo miro con el almacén.', undefined],
    ['assistant', 'agent', 'Llega el jueves.', undefined],
  ])
  // For its model it is one reply, as it wrote it.
  assert.deepEqual(after!.messages.filter((m) => m.content.includes('se lo mandé')).map((m) => [m.role, m.content, m.toolCalls?.length]), [['assistant', answer, 1]])
  assert.deepEqual(after!.messages.slice(0, asked!.messages.length), asked!.messages)
  // The base says so while it is written, and it is found later as anything else Faro said.
  const written = (yes: boolean) => s.events.filter((e: any) => e.type === 'message.delta' && e.kind === 'text' && !!e.answers === yes).map((e: any) => e.delta).join('')
  assert.deepEqual([written(true), written(false)], [answer, 'Le doy el código postal.Llega el jueves.'])
  assert.equal(s.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM said WHERE content = ?", answer)!.n, 1)
})

test('no words of hers end the errand: what it says with no step beside it is asked whether anything is left, and its FIN is nobody’s to read', async (t) => {
  const goes = await shop(t, [{ calls: [type] }, 'Son 45.', { calls: [wait] }, 'Nada todavía. Sigo aquí.', { calls: [wait] }, 'Llega el jueves.', 'FIN'], { 1: '¿cuánto es 17 más 28?' })
  assert.deepEqual(goes.seen.filter((m) => m.role === 'assistant' && m.content).map((m) => [m.source, m.content]), [['during-work', 'Son 45.'], ['during-work', 'Nada todavía. Sigo aquí.'], ['agent', 'Llega el jueves.']])
  assert.deepEqual(goes.ran, ['browser_type', 'browser_wait', 'browser_wait'])
  assert.match(goes.asked[2]!.messages.at(-1)!.content, LEFT)
  // Nor while it is written: neither the FIN nor its draft reaches a screen, and the answer above it stays where it was.
  assert.ok(!goes.events.some((e: any) => /FIN/.test(e.delta ?? e.message?.content ?? '')))
  assert.ok(!goes.events.some((e: any) => e.type === 'message.updated' && e.message.content === 'Llega el jueves.'))

  const over = await shop(t, [{ calls: [type] }, 'Vale, lo dejo.', 'FIN.', '¡A ti!'], { 1: 'Déjalo, ya no hace falta' })
  assert.deepEqual(over.seen.filter((m) => m.role === 'assistant' && m.content).map((m) => [m.source, m.content]), [['agent', 'Vale, lo dejo.']])
  assert.deepEqual(over.stored.filter((m) => /FIN\./.test(m.content) && m.role === 'assistant').map((m) => [m.hidden, m.source]), [[true, 'continue']])
  assert.equal(over.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM said WHERE content LIKE 'FIN%'")!.n, 0)
  // It stays where its model reads it, so her next words do not come right after being told to say FIN.
  await over.say(over.id, 'Gracias')
  assert.deepEqual(over.asked[3]!.messages.slice(-2).map((m) => [m.role, m.content.split('\n')[0]]), [['assistant', 'FIN.'], ['user', 'Gracias']])
  assert.deepEqual(over.asked[3]!.messages.slice(0, over.asked[2]!.messages.length), over.asked[2]!.messages)

  // Told once to say FIN, some models say it later instead of what they found: they are asked for it.
  const later = await shop(t, [{ calls: [type] }, 'Vale.', { calls: [look] }, 'FIN', 'Llega el jueves.', 'FIN'], { 1: 'avísame' })
  assert.deepEqual(later.seen.filter((m) => m.role === 'assistant' && m.content).map((m) => m.content), ['Vale.', 'Llega el jueves.'])
  assert.match(later.asked[4]!.messages.at(-1)!.content, /^Cerraste sin escribir nada/)

  // A turn in which she wrote nothing meanwhile ends with its words, as always.
  assert.equal((await shop(t, [{ calls: [type] }, 'Hecho: le di el código.'], {})).asked.length, 2)
})

test('what it goes on with is on her screen from its first word, under an answer that is already whole', async (t) => {
  const answer = 'Nada todavía. Sigo aquí.'
  for (const next of [{ text: 'Nada todavía. Sigo mirando.', calls: [wait] }, { text: 'Miro otra vez.', calls: [wait] }, { calls: [wait], atOnce: true }] satisfies Reply[]) {
    const s = await shop(t, [{ calls: [type] }, 'Vale.', { calls: [look] }, answer, next, 'Llega el jueves.', 'FIN'], { 1: 'avísame' })
    assert.deepEqual(s.seen.filter((m) => m.source === 'during-work').map((m) => m.content), ['Vale.', answer])
    // It could have been the same again: what was held of it until it was not comes with it.
    const line = s.stored.find((m) => m.toolCalls?.[0]?.name === 'browser_wait')!
    const drafts = s.events.map((e: any, i) => ({ ...e, i })).filter((e) => e.type === 'message.delta' && e.messageId === line.id && e.kind === 'text')
    assert.equal(drafts.map((e) => e.delta).join(''), next.text ?? '')
    if (drafts[0]) assert.ok(s.events.findIndex((e: any) => e.type === 'message.updated' && e.message.content === answer) < drafts[0].i)
  }
})

test('what she adds before anything is done is answered as always', async (t) => {
  const s = await boot(t)
  const c = s.app.conversations.create(s.agent.id, 'chat', 'Pedido')
  model.reply = (req) => (turns().length > 1 ? 'Llega el jueves.' : new Promise((_, no) => req.signal!.addEventListener('abort', () => no(req.signal!.reason), { once: true })))
  s.app.runtime.send(c.id, { text: 'Hola.', source: 'iphone', delivery: 'queue' })
  await until(() => turns().length === 1)
  // «Leer ahora», with its first reply still being thought.
  const more = s.app.runtime.send(c.id, { text: '¿Cuándo llega la mesa?', source: 'iphone', delivery: 'queue' })
  s.app.runtime.steer(c.id, more.messageId!)
  await s.idle()
  assert.equal(turns().length, 2)
  assert.match(sent(turns()[1]), /Hola\.[\s\S]*¿Cuándo llega la mesa\?/)
  assert.doesNotMatch(sent(turns()[1]), WRITTEN)
  assert.deepEqual(s.app.conversations.messages(c.id).filter((m) => m.role === 'assistant').map((m) => [publicMessage(m).source, m.content]), [['agent', 'Llega el jueves.']])
})

test('some models say the same again, or put words around the FIN: she reads each thing once', async (t) => {
  const said = async (last: string) => (await shop(t, [{ calls: [type] }, 'Vale, lo dejo.', last], { 1: 'Déjalo' })).seen.filter((m) => m.role === 'assistant' && m.content).map((m) => m.content)
  assert.deepEqual(await said('Vale,  lo dejo.\n'), ['Vale, lo dejo.'])
  assert.deepEqual(await said('**FIN**'), ['Vale, lo dejo.'])
  assert.deepEqual(await said('FIN. El pedido sigue en pie.'), ['Vale, lo dejo.', 'El pedido sigue en pie.'])
  for (const more of ['El fin de semana no abren.', 'Finlandia, al final.', 'Заказ остаётся в силе.', '订单仍然有效。']) assert.deepEqual(await said(more), ['Vale, lo dejo.', more])
})

test('«lo miro» is not the answer yet: what it says next is hers too, whole, and then its words are the line of its steps again', async (t) => {
  const hers = async (...script: Reply[]) => {
    const s = await shop(t, [{ calls: [type] }, ...script, 'FIN'], { 1: '¿qué te piden?' })
    return s.seen.filter((m) => m.role === 'assistant' && m.content).map((m) => [m.source === 'during-work' ? 'hers' : 'line', m.content])
  }
  assert.deepEqual(await hers({ text: 'Lo miro.', calls: [look] }, { text: 'Me piden el teléfono.', calls: [look] }, { text: 'Bajo un poco.', calls: [look] }, 'Hecho.'), [['hers', 'Lo miro.'], ['hers', 'Me piden el teléfono.'], ['line', 'Bajo un poco.'], ['line', 'Hecho.']])
  // An answer it only waits after was one.
  assert.deepEqual(await hers({ text: 'Me piden el teléfono.', calls: [wait] }, { text: 'Espero otro poco.', calls: [wait] }, 'Hecho.'), [['hers', 'Me piden el teléfono.'], ['line', 'Espero otro poco.'], ['line', 'Hecho.']])
  // Nor is what it says long after for her.
  assert.deepEqual(await hers({ text: 'Lo miro.', calls: [look] }, { calls: [look] }, { calls: [look] }, { calls: [look] }, { text: 'Bajo un poco.', calls: [look] }, 'Hecho.'), [['hers', 'Lo miro.'], ['line', 'Bajo un poco.'], ['line', 'Hecho.']])
})

test('it may look before answering, but it does not wait, nor go on for long, with her words unanswered', async (t) => {
  const looks = await shop(t, [{ calls: [type] }, { calls: [look] }, { text: 'Me piden el teléfono.', calls: [wait] }, 'Hecho.', 'FIN'], { 1: '¿qué te piden?' })
  assert.deepEqual(looks.ran, ['browser_type', 'browser_snapshot', 'browser_wait'])
  assert.deepEqual(looks.seen.filter((m) => m.source === 'during-work').map((m) => m.content), ['Me piden el teléfono.'])
  // A wait right away is told once that she is waiting; the next one runs, whatever it says.
  const waits = await shop(t, [{ calls: [type] }, { calls: [wait] }, { calls: [wait] }, 'Nada todavía.', 'FIN'], { 1: '¿qué dice?' })
  assert.deepEqual(waits.ran, ['browser_type', 'browser_wait'])
  assert.deepEqual(waits.stored.filter((m) => m.toolName === 'browser_wait').map((m) => /todavía no le has contestado/.test(m.content)), [true, false])
  assert.equal(waits.seen.at(-1)!.content, 'Nada todavía.')
  // Three steps without a word: it is reminded, once.
  const long = await shop(t, [{ calls: [type] }, ...Array.from({ length: 5 }, (): Reply => ({ calls: [look] })), 'Aquí está.', 'FIN'], { 1: 'busca también una silla' })
  const reminders = long.asked.map((r) => r.messages.filter((m) => /todavía no le has contestado/.test(m.content)).length)
  assert.deepEqual(reminders, [0, 0, 0, 0, 1, 1, 1, 1])
})

test('what it answered her beside a step is read back as it wrote it, with whatever of the two is still in view', async (t) => {
  const { app, agent } = await boot(t)
  const c = app.conversations.create(agent.id, 'chat', 'Pedido')
  const add = (m: Parameters<typeof app.conversations.add>[1]) => app.conversations.add(c.id, m)
  const hers = add({ role: 'user', source: 'iphone', content: '¿ya está?' })
  const words = add({ role: 'assistant', source: 'agent', content: 'Sí, enviado.', meta: { turnOf: 1, answers: hers.id, step: 'msg_step' } })
  const step = add({ id: 'msg_step', role: 'assistant', source: 'agent', content: '', reasoning: 'espero', toolCalls: [{ id: 'k', name: 'browser_wait', arguments: '{}' }], meta: { turnOf: 1 } })
  add({ role: 'tool', source: 'tool', content: 'Esperé 10 s.', toolCallId: 'k', toolName: 'browser_wait' })
  const read = (over: object, through = Infinity) => app.conversations.history({ ...c, ...over }, false, through).map((m) => [m.role, m.content, m.toolCalls?.length ?? 0, m.reasoning ?? '', JSON.stringify(m.meta ?? {})])
  const said = ['assistant', 'Sí, enviado.', 1, 'espero', '{"turnOf":1}']
  assert.deepEqual(read({}), [['user', '¿ya está?', 0, '', '{}'], said, ['tool', 'Esperé 10 s.', 0, '', '{}']])
  assert.deepEqual(read({}, words.seq).at(-1), ['assistant', 'Sí, enviado.', 0, '', '{"turnOf":1}'])
  assert.deepEqual(read({ summaryUntil: words.seq }).slice(-2), [['assistant', '', 1, 'espero', '{"turnOf":1}'], ['tool', 'Esperé 10 s.', 0, '', '{}']])
  assert.equal(publicMessage(words).source, 'during-work')
  assert.equal(publicMessage(step).source, 'agent')
})

test('a reply cut half-way is not taken for her answer', async (t) => {
  const s = await boot(t)
  const c = s.app.conversations.create(s.agent.id, 'chat', 'Pedido')
  let n = 0
  onPage(t, 'browser_type', async () => {
    s.app.runtime.send(c.id, { text: '¿ya está?', source: 'iphone' })
    return { content: 'Enviado.' }
  })
  const { PROVIDERS } = await import('../src/providers/catalog.ts')
  const provider = PROVIDERS.find((p) => p.id === 'fake-faro')! as any
  const chat = provider.chat
  t.mock.method(provider, 'chat', async function* (req: any) {
    if (!String(req.cacheKey ?? '').startsWith('agent:')) return yield* chat.call(provider, req)
    n++
    const message = n === 1 ? { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: type.name, arguments: JSON.stringify(type.args) }] } : { role: 'assistant', content: n === 2 ? 'Sí, se lo mandé y' : ' lo dio por bueno.' }
    yield { type: 'done', finishReason: n === 1 ? 'tool_calls' : n === 2 ? 'length' : 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message }
  })
  await s.say(c.id, 'Dale mi código postal.')
  await until(() => !s.app.runtime.isRunning(c.id))
  assert.deepEqual(s.app.conversations.messages(c.id).filter((m) => m.role === 'assistant' && m.content).map((m) => [publicMessage(m).source, m.content]), [['agent', 'Sí, se lo mandé y'], ['agent', ' lo dio por bueno.']])
})

test('stopped while it says that nothing is left, she keeps her answer and reads nothing of that', async (t) => {
  const s = await boot(t)
  const c = s.app.conversations.create(s.agent.id, 'chat', 'Pedido')
  onPage(t, 'browser_type', async () => {
    s.app.runtime.send(c.id, { text: 'Déjalo', source: 'iphone' })
    return { content: 'Enviado.' }
  })
  const { PROVIDERS } = await import('../src/providers/catalog.ts')
  const provider = PROVIDERS.find((p) => p.id === 'fake-faro')! as any
  const chat = provider.chat
  let closing = false
  t.mock.method(provider, 'chat', async function* (req: any) {
    if (!LEFT.test(req.messages.at(-1)?.content ?? '')) return yield* chat.call(provider, req)
    yield { type: 'text', delta: 'FI' }
    closing = true
    await new Promise((_, no) => req.signal.addEventListener('abort', () => no(req.signal.reason), { once: true }))
  })
  model.reply = () => (turns().length === 1 ? { calls: [type] } : 'Vale, lo dejo.')
  s.app.runtime.send(c.id, { text: 'Dale mi código postal.', source: 'iphone' })
  await until(() => closing)
  s.app.runtime.stop(c.id)
  await s.idle()
  const words = s.app.conversations.messages(c.id, { includeHidden: true }).filter((m) => m.role === 'assistant' && m.content).map((m) => m.content)
  assert.equal(words[0], 'Vale, lo dejo.')
  assert.ok(!words.some((w) => w.startsWith('FI')), words.join(' | '))
})
