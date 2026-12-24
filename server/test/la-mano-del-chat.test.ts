import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { ChatRequest } from '../src/providers/types.ts'
import { boot, model, sent, turns } from './support/faro.ts'

const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { roomForTools } = await import('../src/agents/chat-hand.ts')
const { historyTokens, withinRoom } = await import('../src/agents/window.ts')
const { transcriptRoom } = await import('../src/memory/reflect.ts')

/*
 * What a chat carries of her tools (agents/chat-hand.ts): all of them with a model that reads plenty; with one that
 * reads little, or that reads everything again each time, what is used every day and the rest when it is asked for.
 */

const fake = PROVIDERS.find((p) => p.id === 'fake-faro')!
const usual = fake.models

/** Faro with a model its list says this of. */
async function faro(t: TestContext, info: Record<string, unknown>) {
  fake.models = async () => [{ id: 'm', tools: true, vision: false, ...info }]
  t.after(() => { fake.models = usual })
  const f = await boot(t)
  const chat = f.app.conversations.create(f.agent.id).id
  return { ...f, chat }
}
const names = (r: ChatRequest | undefined) => r!.tools.map((x) => x.name)
const weight = (r: ChatRequest) => (r.system.length + JSON.stringify(r.tools).length) / 4
/** Each answer calls what the test says, and then ends. */
const then = (...calls: { name: string; args?: unknown }[]) => {
  const left = [...calls]
  model.reply = (r) => (r.cacheKey?.startsWith('agent:') && left.length ? { calls: [left.shift()!] } : 'Hecho.')
}

test('with a model that reads plenty the chat has every tool, as always', async (t) => {
  const f = await faro(t, { context: 200_000 })
  await f.say(f.chat, 'Hola')
  assert.ok(names(turns()[0]).length > 80)
  assert.ok(!names(turns()[0]).includes('more_tools'))
})

test('with one that reads little it begins with those of every day, and there is room for the conversation', async (t) => {
  const f = await faro(t, { context: 32_768 })
  await f.say(f.chat, 'Hola')
  const [first] = turns()
  for (const name of ['web_search', 'web_fetch', 'memory_search', 'memory_remember', 'calendar_events', 'mail_search', 'plan_check', 'more_tools']) assert.ok(names(first).includes(name), name)
  for (const name of ['browser_open', 'mac_actions', 'payment_authorize', 'skill_manage']) assert.ok(!names(first).includes(name), name)
  assert.ok(weight(first!) < 32_768 / 3, `${Math.round(weight(first!))} tokens`)
  assert.match(first!.system, /come with more_tools/)
  assert.doesNotMatch(first!.system, /You have no access to/)
})

test('an engine that reads all of it again each time carries few, however much it can read', () => {
  assert.ok(roomForTools({ provider: 'local', info: { id: 'm', localEngine: 'ollama', context: 131_072 } }) < 10_000)
  assert.ok(roomForTools({ provider: 'local' }) < 10_000)
  assert.equal(roomForTools({ provider: 'local', info: { id: 'm', localEngine: 'splash', context: 200_000 } }), Infinity)
  assert.equal(roomForTools({ provider: 'nube' }), Infinity)
})

test('in the smallest window the most needed come first, and the rest are still a step away', async (t) => {
  const f = await faro(t, { context: 16_384 })
  await f.say(f.chat, 'Hola')
  const [first] = turns()
  for (const name of ['web_search', 'memory_search', 'calendar_events', 'mail_search', 'more_tools']) assert.ok(names(first).includes(name), name)
  assert.ok(JSON.stringify(first!.tools).length / 4 < 16_384 / 3)
  assert.match(first!.tools.find((x) => x.name === 'more_tools')!.description, /browser \(tu propio navegador\)/)
})

test('what it asks for stays for as long as the conversation remembers it, and only there', async (t) => {
  const f = await faro(t, { context: 32_768 })
  then({ name: 'more_tools', args: { groups: ['browser'] } })
  await f.say(f.chat, 'Mira los ferris')
  const [asked, after] = turns()
  assert.ok(!names(asked).includes('browser_open') && names(after).includes('browser_open'))
  assert.ok(!names(after).includes('mac_actions'))
  assert.match(after!.system, /Using the web/)
  await f.say(f.chat, '¿Y el de vuelta?')
  assert.deepEqual(names(turns().at(-1)), names(after), 'the same list: what the engine had read of it goes on being good')
  const other = f.app.conversations.create(f.agent.id).id
  await f.say(other, 'Hola')
  assert.ok(!names(turns().at(-1)).includes('browser_open'))
  // Once that part is folded into its summary, it begins light again.
  f.app.conversations.update(f.chat, { summary: 'Miró los ferris.', summaryUntil: f.app.conversations.messages(f.chat, { includeHidden: true }).at(-1)!.seq } as any)
  await f.say(f.chat, 'Gracias')
  assert.ok(!names(turns().at(-1)).includes('browser_open'))
})

test('as it asks for others in the middle of a turn all of it is read again: what it no longer needs goes then, and not at her next message', async (t) => {
  const f = await faro(t, { context: 32_768 })
  await f.say(f.chat, 'Hola')
  for (const page of ['uno', 'dos', 'tres']) {
    f.app.conversations.add(f.chat, { role: 'assistant', content: '', toolCalls: [{ id: page, name: 'web_fetch', arguments: '{}' }] })
    f.app.conversations.add(f.chat, { role: 'tool', toolCallId: page, toolName: 'browser_read', content: `Ahora en: ${page} — https://ejemplo.es/${page}\n\nLo que dice.\n\n## Elementos\n${'[e1] link «Leer más»\n'.repeat(40)}` })
  }
  f.app.memory.remember({ kind: 'preference', content: 'Prefiere el ferri de la mañana', agentId: f.agent.id, importance: 5, confidence: 1, pinned: true })
  const lists = (r: ChatRequest) => r.messages.filter((m) => m.content.includes('[e1] link')).length
  then({ name: 'more_tools', args: { groups: ['browser'] } })
  await f.say(f.chat, '¿Cuál es mejor?')
  const [asked, after] = turns().slice(-2) as [ChatRequest, ChatRequest]
  assert.deepEqual([lists(asked), lists(after)], [3, 1])
  assert.doesNotMatch(asked.system, /ferri de la mañana/)
  assert.match(after.system, /ferri de la mañana/)
  await f.say(f.chat, '¿Por qué?')
  const next = turns().at(-1)!
  assert.equal(next.system, after.system)
  assert.deepEqual(next.messages.slice(0, after.messages.length), after.messages)
  assert.doesNotMatch(sent(next).slice(sent(after).length), /ferri de la mañana/, 'and what it already says is not told again')
})

test('a connector that says it is there again brings no other tools: nothing is read again, and what changed about her is told in her next turn', async (t) => {
  const f = await faro(t, { context: 200_000 })
  let connectors = 'uno'
  t.mock.method(f.app.mcp, 'signature', () => connectors)
  await f.say(f.chat, 'Hola')
  model.reply = () => {
    if (connectors === 'dos') return 'Hecho.'
    connectors = 'dos'
    f.app.memory.remember({ kind: 'preference', content: 'Prefiere el ferri de la mañana', agentId: f.agent.id, importance: 5, confidence: 1, pinned: true })
    return { calls: [{ name: 'task_list' }] }
  }
  await f.say(f.chat, '¿Qué tengo programado?')
  const [asked, after] = turns().slice(-2) as [ChatRequest, ChatRequest]
  assert.equal(after.system, asked.system)
  assert.match(await f.say(f.chat, '¿Y mañana?'), /Ahora: .*ferri de la mañana/)
})

test('one it calls by its name without having asked is its own all the same, and brings the others like it', async (t) => {
  const f = await faro(t, { context: 32_768 })
  then({ name: 'task_list' })
  await f.say(f.chat, '¿Qué tengo programado?')
  const answer = f.app.conversations.messages(f.chat, { includeHidden: true }).find((m) => m.role === 'tool')!
  assert.doesNotMatch(answer.content, /No tienes|no existe/i)
  assert.ok(names(turns().at(-1)).includes('task_cancel'))
})

test('what it asks for has the room that is left: the newest stays, and of a connector that is too much comes what fits, what only reads first', async (t) => {
  const f = await faro(t, { context: 16_384 })
  const board = Array.from({ length: 120 }, (_, i) => {
    const name = `${i % 2 ? 'lee' : 'cambia'}_${i}`
    return { server: 'Tablero', serverId: 'mcp_tablero', name, qualified: `mcp__tablero__${name}`, description: 'Una operación del tablero. '.repeat(20), inputSchema: { type: 'object', properties: {} }, binding: name, reads: i % 2 === 1, validateInput: () => ({ valid: true }) }
  })
  t.mock.method(f.app.mcp, 'tools', () => board as any)
  const more = (group: string) => ({ name: 'more_tools', args: { groups: [group] } })
  then(more('notes'), more('browser'), more('Tablero'), { name: 'mcp__tablero__cambia_58' })
  await f.say(f.chat, 'Mira el tablero')
  const [, , both, part, named] = turns()
  assert.ok(['notes_create', 'browser_open'].every((n) => names(both).includes(n)))
  const came = names(part).filter((n) => n.startsWith('mcp__'))
  assert.ok(came.length > 5 && came.every((n) => n.includes('lee_')), came.join())
  assert.ok(!['notes_create', 'browser_open'].some((n) => names(part).includes(n)))
  assert.match(part!.tools.find((x) => x.name === 'more_tools')!.description, /browser \(/)
  assert.match(sent(part), /Tienes las que caben\. Fuera quedan mcp__tablero__cambia_0, .* y \d+ más: si necesitas una, llámala por su nombre\./)
  assert.ok(names(named).includes('mcp__tablero__cambia_58'))
  // The next turn has what fits of what it remembers, and it is the same.
  await f.say(f.chat, 'Hola')
  assert.deepEqual(names(turns().at(-1)), names(named))
  for (const r of turns()) assert.ok(JSON.stringify(r.tools).length / 4 < 16_384 * 0.55)
})

test('a refusal that says which one to use instead leaves it at hand, and so does a payment sent, for what the shop says of it', async (t) => {
  const f = await faro(t, { context: 32_000 })
  const page = { url: 'https://libros.example/pago', title: 'Pago', text: 'Total 34,90 €' }
  ;(f.app.bridge as any).call = async (op: string, p: any) => {
    if (op === 'describe') return { ref: p.ref, tag: p.ref === 'e1' ? 'input' : 'button', type: p.ref === 'e1' ? 'password' : 'submit', role: p.ref === 'e1' ? 'textbox' : 'button', label: p.ref === 'e1' ? 'Contraseña' : 'Pagar', submit: p.ref !== 'e1', sensitive: p.ref === 'e1', url: page.url, frameUrl: page.url, frameUrls: [page.url] }
    return { ...page, elements: '[e1] textbox "Contraseña"\n[e2] button "Pagar"', password: false }
  }
  then({ name: 'browser_type', args: { ref: 'e1', text: 'la-que-sea' } })
  await f.say(f.chat, 'Entra en mi cuenta')
  assert.ok(!names(turns()[0]).includes('browser_fill_login'))
  assert.ok(names(turns()[1]).includes('browser_fill_login'), 'it was told to sign in with it')

  const other = f.app.conversations.create(f.agent.id).id
  f.app.vault.authorize({ agentId: f.agent.id, conversationId: other, approvalId: 'apr_1', ruleId: null, merchant: 'Libros', domain: 'libros.example', amountCents: 3490, currency: 'EUR', description: 'El faro', vaultItem: null })
  const before = turns().length
  then({ name: 'browser_click', args: { ref: 'e2', efecto: 'pagar', para_que: 'Pagar el libro' } })
  await f.say(other, 'Paga el libro')
  assert.ok(!names(turns()[before]).includes('payment_result'))
  assert.match(sent(turns()[before + 1]), /payment_result/)
  assert.ok(names(turns()[before + 1]).includes('payment_result'))
})

test('no single answer of a tool fills a small window', async (t) => {
  const f = await faro(t, { context: 32_768 })
  f.app.conversations.add(f.chat, { role: 'user', source: 'mac', content: 'Lee el informe' })
  f.app.conversations.add(f.chat, { role: 'assistant', source: 'agent', content: '', toolCalls: [{ id: 'call_x', name: 'web_fetch', arguments: '{}' }] })
  f.app.conversations.add(f.chat, { role: 'tool', source: 'tool', toolName: 'web_fetch', toolCallId: 'call_x', content: 'informe '.repeat(9000) })
  f.app.conversations.add(f.chat, { role: 'assistant', source: 'agent', content: 'Leído.' })
  await f.say(f.chat, '¿Qué dice?')
  const told = turns()[0]!.messages.find((m) => m.role === 'tool')!
  assert.ok(told.content.length < 34_000 && /Cortado aquí/.test(told.content))
  assert.equal(f.app.conversations.messages(f.chat, { includeHidden: true }).find((m) => m.role === 'tool')!.content.length, 72_000, 'what is stored stays whole')
})

/** A chat with work in it that a review would learn from, and what the review was asked with. */
async function reviewed(f: Awaited<ReturnType<typeof faro>>, lines: string[]) {
  const id = f.app.conversations.create(f.agent.id).id
  lines.forEach((content, i) => f.app.conversations.add(id, i % 2 ? { role: 'assistant', source: 'agent', content } : { role: 'user', source: 'mac', content }))
  const before = model.calls.length
  const report = await f.app.skills.review(id)
  return { report, asked: model.calls.slice(before), until: f.app.db.get<{ u: number }>('SELECT skill_reviewed_until AS u FROM conversations WHERE id = ?', id)!.u, id }
}

test('what it learns from a chat is read with the tools that needs, by a model that has no room for the rest', async (t) => {
  const f = await faro(t, { context: 16_384 })
  model.reply = () => 'Nada que guardar.'
  const long = (n: number) => Array.from({ length: n }, (_, i) => `${i % 2 ? 'Hecho' : 'Ponlo siempre en euros y con tabla'} ${i}. ${'Un poco de lo que hablamos ese día. '.repeat(14)}`)
  const { report, asked, until, id } = await reviewed(f, long(100))
  assert.equal(asked.length, 1)
  assert.deepEqual(names(asked[0]).sort(), ['memory_remember', 'skill_manage', 'skill_view', 'skills_list'])
  const read = (asked[0]!.system.length + JSON.stringify(asked[0]!.tools).length + asked[0]!.messages.reduce((n, m) => n + String(m.content).length, 0)) / 4
  assert.ok(read < 16_384 * 0.85, `${Math.round(read)} tokens`)
  assert.match(asked[0]!.system, /^Eres Faro[^\n]*biblioteca de habilidades/)
  // What did not fit waits for the next one, which goes on from there.
  assert.deepEqual([report.completed, report.reason], [false, 'more_history'])
  const first = f.app.conversations.messages(id, { includeHidden: true })
  assert.ok(until > first[0]!.seq && until < first.at(-1)!.seq)
  for (let more = 0; !(await f.app.skills.review(id)).completed; more++) assert.ok(more < 9)
})

test('and with one that reads plenty it is asked as its last turn was, whole', async (t) => {
  const f = await faro(t, { context: 200_000 })
  model.reply = () => 'Nada que guardar.'
  const { report, asked } = await reviewed(f, ['Pon los precios en euros', 'Hecho.', 'Siempre en euros', 'De acuerdo.'])
  assert.ok(names(asked[0]).length > 80)
  assert.match(asked[0]!.system, /^You are a Faro agent/)
  assert.equal(report.completed, true)
})

test('a long chat goes on with a model that reads little: its summary and what is learnt of it are asked in pieces it can read', async (t) => {
  const f = await faro(t, { context: 16_384 })
  const { app } = f
  const add = (m: Parameters<typeof app.conversations.add>[1]) => app.conversations.add(f.chat, m)
  // What it had read and said with a model of the cloud.
  for (let i = 0; i < 20; i++) {
    add({ role: 'user', source: 'mac', content: `Mira la ficha ${i}: ${'me interesa lo que ponga de la garantía. '.repeat(20)}` })
    add({ role: 'assistant', source: 'agent', content: '', toolCalls: [{ id: `c${i}`, name: 'web_fetch', arguments: '{}' }] })
    add({ role: 'tool', content: `Ficha ${i}. ${'dato '.repeat(20_000)}`, toolCallId: `c${i}`, toolName: 'web_fetch' })
    add({ role: 'assistant', source: 'agent', content: `La ficha ${i} da dos años.` })
  }
  model.reply = (r) => (/^Resumes el tramo/.test(r.system) ? 'Qué se hace: comparar garantías.' : r.json ? '{}' : 'Dos años en todas.')
  await f.say(f.chat, '¿En qué quedamos?')
  assert.equal(app.conversations.messages(f.chat).at(-1)!.content, 'Dos años en todas.')
  await app.reflection.reflect(f.chat)
  const kinds = { summary: 0, learns: 0, answers: 0 }
  for (const r of model.calls) {
    const read = (r.system.length + JSON.stringify(r.tools).length + r.messages.reduce((n, m) => n + String(m.content).length, 0)) / 4
    kinds[/^Resumes el tramo/.test(r.system) ? 'summary' : r.cacheKey?.startsWith('agent:') ? 'answers' : 'learns']++
    assert.ok(read < 16_384 * 0.85, `${Math.round(read)} tokens in ${r.system.slice(0, 40)}`)
  }
  assert.ok(kinds.summary >= 1 && kinds.learns >= 2 && kinds.answers === 1, JSON.stringify(kinds))
})

test('what still does not fit is cut from what its tools brought, the newest last, and each says how much it was', () => {
  const brought = (id: string) => ({ role: 'tool' as const, content: id + 'x'.repeat(39_999), toolCallId: id, toolName: 'web_fetch' })
  const history = [{ role: 'user' as const, content: 'Compara las dos' }, brought('a'), brought('b')]
  assert.equal(withinRoom(history, 30_000), history)
  const once = withinRoom(history, 12_500)
  assert.ok(historyTokens(once) <= 12_500)
  assert.deepEqual([once[0], once[2]], [history[0], history[2]])
  const twice = withinRoom(once, 2_500)
  assert.ok(historyTokens(twice) <= 2_500)
  for (const m of twice.slice(1)) assert.match(m.content, /\[Cortado aquí: este resultado tenía 40000 caracteres/)
  // With nothing of the kind to cut, it stays as it is.
  assert.equal(withinRoom([history[0]!], 1)[0], history[0])
})

test('a summary reads what its model has room for', () => {
  assert.equal(transcriptRoom(undefined), 120_000)
  assert.equal(transcriptRoom(200_000), 240_000)
  assert.equal(transcriptRoom(65_536), 120_000)
  for (const window of [8_192, 16_384, 32_768]) assert.ok(transcriptRoom(window) / 3.3 < window * 0.7, String(window))
})
