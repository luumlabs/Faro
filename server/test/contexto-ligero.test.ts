import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * A page the agent has left keeps its text and lets go of its list of links and buttons (agents/lighter.ts).
 *
 * It should feel fluid. A turn that read seven forum pages carried 104,000 tokens by its last step. Each reading was
 * about 16,000 characters, 10,000 of them the outline of what could be pressed on a page the agent had already
 * left. Steps averaged 80–90,000 tokens that day, enough to run through a provider's balance and a plan's limit.
 *   - the page in front keeps its outline, on every screen of it that was read (its references hold while it lives);
 *   - what was read on the pages it left stays, to quote and answer from;
 *   - it goes in batches, once and never back: what was already read of the conversation is not read again for a page;
 *   - nothing stored changes, and nothing but a browser's page reading is touched.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { found } = await import('../src/agents/sheet.ts')
const { batchOf, lighter, OLD_OUTLINE } = await import('../src/agents/lighter.ts')
const { snapshotText } = await import('../src/tools/browser.ts')
const { herReplyInRoutine } = await import('../src/skills/review.ts')
const { herWord } = await import('../src/skills/signals.ts')
const { boot } = await import('./support/faro.ts')

import type { ChatMessage } from '../src/providers/types.ts'

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

/** A page reading as the browser tools write it. */
const reading = (title: string, text: string, links = 40) =>
  snapshotText({ url: `https://old.reddit.com/r/${title}/`, title, text, elements: Array.from({ length: links }, (_, i) => `[e${i}] link "${title} ${i}"`).join('\n') } as any)
const tool = (name: string, content: string, id: string): ChatMessage => ({ role: 'tool', content, toolName: name, toolCallId: id })

test('only the page in front keeps its outline; what was read on the others stays', () => {
  const first = reading('ejemplo', 'lector_uno: does it try things first, before explaining?')
  const second = reading('ShowYourApp', 'lector_dos: a few questions about local models')
  const third = reading('ClaudeCode', 'lector_tres: good job')
  assert.match(first, /\n\n## Texto\nlector_uno: does it try things first[\s\S]*\n\n## Elementos\n\[e0\] link "ejemplo 0"/)
  const sent = lighter([
    { role: 'user', content: 'revisa los comentarios nuevos' },
    tool('browser_open', first, 'a'),
    tool('browser_open', second, 'b'),
    tool('web_search', 'resultados\n\n## Elementos\nno es una lectura del navegador', 'c'),
    tool('browser_click', 'Ahora en: ClaudeCode\n\n## Cambios (+ nuevo, ~ cambió, - ya no está)\n+ [e99] button "Reply"', 'd'),
    tool('browser_open', third, 'e'),
    // The same page, further down: another screen of the page in front.
    tool('browser_scroll', third.replace('lector_tres: good job', 'ejemplo_faro: thanks'), 'g'),
    tool('browser_click', 'Ahora en: ClaudeCode\n\n## Cambios (+ nuevo, ~ cambió, - ya no está)\n+ [e7] textbox "Comment"', 'f'),
  ])
  const said = sent.map((m) => m.content)
  // The two pages it left: their words, and one line where the list was.
  for (const [i, words] of [[1, 'lector_uno: does it try things first'], [2, 'lector_dos: a few questions']] as const) {
    assert.ok(said[i]!.includes(words))
    assert.ok(said[i]!.endsWith(OLD_OUTLINE))
    assert.doesNotMatch(said[i]!, /\[e\d+\] link/)
  }
  assert.equal(OLD_OUTLINE, '\n\n## Elementos\n(Lista de una página que ya dejaste, quitada para aligerar: vuelve a leerla si necesitas actuar en ella.)')
  // Another tool's words, a diff, both screens of the page in front and what happened on it since: as they were.
  assert.equal(said[3], 'resultados\n\n## Elementos\nno es una lectura del navegador')
  assert.match(said[4]!, /\+ \[e99\] button "Reply"/)
  assert.equal(said[5], third)
  assert.match(said[6]!, /ejemplo_faro: thanks[\s\S]*\[e0\] link "ClaudeCode 0"/)
  assert.match(said[7]!, /\+ \[e7\] textbox "Comment"/)
  // It weighs what it should: most of an old reading was its list.
  assert.ok(said[1]!.length < first.length / 3, `${said[1]!.length} of ${first.length}`)
})

test('one page, or none, is left alone; a reading changes once and never back, even when the agent returns to that page', () => {
  const only = [{ role: 'user', content: 'abre reddit' } as ChatMessage, tool('browser_open', reading('ejemplo', 'texto'), 'a')]
  assert.equal(lighter(only), only)
  assert.deepEqual(lighter([{ role: 'user', content: 'hola' }]), [{ role: 'user', content: 'hola' }])
  const twice = [tool('browser_open', reading('ejemplo', 'arriba'), 'a'), tool('browser_scroll', reading('ejemplo', 'abajo'), 'b')]
  assert.equal(lighter(twice), twice, 'two screens of one page')
  // The same page still, whatever else its first line says (tools/browser.ts, tools/types.ts): it is not «left».
  const loading = reading('ejemplo', 'arriba').replace(/^[^\n]*/, (line) => `${line} (todavía carga algo, pero ya se puede leer)`)
  const unsure = `No pude confirmar el resultado de este paso. ${reading('ejemplo', 'más abajo')}`
  const dashed = [tool('browser_open', loading, 'a'), tool('browser_click', unsure, 'b'), tool('browser_scroll', reading('ejemplo', 'abajo'), 'c')]
  assert.equal(lighter(dashed), dashed)
  // Back on a page it had left: the old reading of it stays light (what was sent before is not rewritten).
  const back = lighter([tool('browser_open', reading('ejemplo', 'arriba'), 'a'), tool('browser_open', reading('Otra', 'x'), 'b'), tool('browser_open', reading('ejemplo', 'arriba'), 'c')])
  assert.deepEqual(back.map((m) => m.content.endsWith(OLD_OUTLINE)), [true, true, false])
  // A page whose own text says «## Elementos» loses only the real outline, which comes last.
  const tricky = reading('Docs', 'Sección\n\n## Elementos\nde la tabla periódica')
  const two = lighter([tool('browser_open', tricky, 'a'), tool('browser_open', reading('Otra', 'x'), 'b')])
  assert.ok(two[0]!.content.includes('## Elementos\nde la tabla periódica'))
  assert.ok(two[0]!.content.endsWith(OLD_OUTLINE))
  // A list shorter than the line that says it is gone stays.
  const short = [tool('browser_open', reading('Docs', 'x', 2), 'a'), tool('browser_open', reading('Otra', 'x'), 'b')]
  assert.equal(lighter(short), short)
})

test('it goes in batches: between one and the next, each step only adds to what was read; what went stays out', () => {
  const batch = 20_000
  // Thirty pages, two screens of every third, as a turn that compares things reads them.
  const messages: ChatMessage[] = [{ role: 'user', content: 'compara los treinta' }]
  const listed = (m: ChatMessage) => /\[e0\] link/.test(m.content)
  let before = lighter(messages, batch)
  let changes = 0
  let spare = 0
  for (let page = 0; page < 30; page++) for (let screen = 0; screen < (page % 3 ? 1 : 2); screen++) {
    const id = `${page}-${screen}`
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id, name: 'browser_open', arguments: '{}' }] })
    messages.push(tool('browser_open', reading(`pagina${page}`, `lo que dice la ${id}`, 100), id))
    const sent = lighter(messages, batch)
    const kept = before.every((m, i) => sent[i]!.content === m.content)
    if (!kept) {
      changes++
      // All that could go went at once: only the page in front keeps its list.
      assert.deepEqual(sent.filter(listed).map((m) => m.toolCallId), Array.from({ length: screen + 1 }, (_, i) => `${page}-${i}`))
    }
    before.forEach((m, i) => assert.ok(listed(m) || !listed(sent[i]!), 'what went is back'))
    spare = Math.max(spare, sent.reduce((n, m) => n + m.content.length, 0) - lighter(messages).reduce((n, m) => n + m.content.length, 0))
    before = sent
  }
  const lists = messages.filter(listed).reduce((n, m) => n + m.content.length, 0)
  assert.ok(changes >= 3 && changes <= lists / batch, `${changes} changes for ${lists} characters of readings`)
  assert.ok(spare < batch, `${spare} characters more than the lightest`)
  assert.ok(messages.every((m) => m.role !== 'tool' || listed(m)), 'the conversation itself is whole')
})

test('a batch is a sixth of what the conversation may send of itself, and does not move with the tools at hand', () => {
  assert.equal(batchOf(), 100_000)
  assert.equal(batchOf(150_000), 100_000)
  // A model of 128,000: its budget goes from 72,000 to 68,000 as a group of tools comes in.
  assert.equal(batchOf(72_000), batchOf(68_000))
  assert.ok(batchOf(72_000) > 20_000 && batchOf(72_000) <= 48_000)
  assert.ok(batchOf(4_000) >= 1_000 && batchOf(4_000) <= 2_667)
  assert.ok(batchOf(0) >= 1)
})

test('the model is sent the lighter history; what is stored is whole', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-ligero-'))
  dirs.push(dir)
  const app = new App({ dataDir: dir })
  try {
    const main = app.agents.list().find((a) => a.role === 'main') ?? app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'deepseek-flash' } as any)
    const c = app.conversations.create(main.id)
    app.conversations.add(c.id, { role: 'user', content: 'revisa los comentarios nuevos', source: 'mac' })
    const pages = ['ejemplo', 'ShowYourApp', 'ClaudeCode'].map((t) => reading(t, `lo que dice ${t}`))
    pages.forEach((page, i) => {
      app.conversations.add(c.id, { role: 'assistant', content: '', toolCalls: [{ id: `t${i}`, name: 'browser_open', arguments: '{}' }] })
      app.conversations.add(c.id, { role: 'tool', content: page, toolCallId: `t${i}`, toolName: 'browser_open' })
    })
    const read = (budget?: number) => app.conversations.history(app.conversations.get(c.id), false, Infinity, undefined, 'work', undefined, budget).filter((m) => m.role === 'tool')
    assert.deepEqual(read().map((m) => m.content), pages, 'so little is not worth reading the conversation again')
    // The first list alone does not make a batch for a model that reads little; both do.
    const sent = read(3_000)
    assert.deepEqual(sent.map((m) => m.content.includes('[e0] link')), [false, false, true])
    assert.deepEqual(sent.map((m) => /lo que dice (ejemplo|ShowYourApp|ClaudeCode)/.test(m.content)), [true, true, true])
    assert.deepEqual(app.conversations.messages(c.id, { includeHidden: true }).filter((m) => m.role === 'tool').map((m) => m.content), pages)
  } finally {
    await app.stop().catch(() => undefined)
  }
})

test('her chat can go back: the messages before one of them, a page at a time, in order', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-anteriores-'))
  dirs.push(dir)
  const app = new App({ dataDir: dir })
  try {
    const main = app.agents.list().find((a) => a.role === 'main') ?? app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'deepseek-flash' } as any)
    const c = app.conversations.create(main.id)
    for (let i = 1; i <= 25; i++) app.conversations.add(c.id, { role: i % 2 ? 'user' : 'assistant', content: `m${i}`, source: i % 2 ? 'mac' : undefined } as any)
    app.conversations.add(c.id, { role: 'user', content: 'nota oculta', source: 'continue', hidden: true })
    const said = (opts: Parameters<typeof app.conversations.messages>[1]) => app.conversations.messages(c.id, opts).map((m) => m.content)
    // The last page, as the chat opens.
    const last = app.conversations.messages(c.id, { limit: 10 })
    assert.deepEqual(last.map((m) => m.content), ['m16', 'm17', 'm18', 'm19', 'm20', 'm21', 'm22', 'm23', 'm24', 'm25'])
    // What came before its first message, and before that; then nothing.
    const before = app.conversations.messages(c.id, { limit: 10, beforeSeq: last[0]!.seq })
    assert.deepEqual(before.map((m) => m.content), ['m6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13', 'm14', 'm15'])
    assert.deepEqual(said({ limit: 10, beforeSeq: before[0]!.seq }), ['m1', 'm2', 'm3', 'm4', 'm5'])
    assert.deepEqual(said({ limit: 10, beforeSeq: 1 }), [])
    // A reload of everything from where she went back to: the same stretch, whole.
    assert.equal(said({ afterSeq: before[0]!.seq - 1, limit: 1000 }).length, 20)
    // The route takes it as `before`: the same page through HTTP.
    const { Auth } = await import('../src/api/auth.ts')
    const { createApi } = await import('../src/api/http.ts')
    const { createServer } = await import('node:http')
    const ADMIN = 'a'.repeat(32)
    const handle = createApi(app, new Auth(app.db, { admin: ADMIN, strong: 's'.repeat(32), bridge: 'b'.repeat(32) }), { get: () => null, set() {} })
    const server = createServer((req, res) => void handle(req, res))
    const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
    try {
      const page = await fetch(`http://127.0.0.1:${port}/api/conversations/${c.id}/messages?before=${last[0]!.seq}&limit=10`, { headers: { authorization: `Bearer ${ADMIN}` } })
      assert.equal(page.status, 200)
      assert.deepEqual(((await page.json()) as { content: string }[]).map((m) => m.content), before.map((m) => m.content))
    } finally {
      server.closeAllConnections()
      server.close()
    }
  } finally {
    await app.stop().catch(() => undefined)
  }
})

test('her sessions can be searched: by what was said or the title, newest first, with the bit that says it; never an incognito one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-buscar-'))
  dirs.push(dir)
  const app = new App({ dataDir: dir })
  try {
    const main = app.agents.list().find((a) => a.role === 'main') ?? app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'deepseek-flash' } as any)
    const one = app.conversations.create(main.id, 'chat', 'Viaje')
    app.conversations.add(one.id, { role: 'user', content: 'Mira vuelos a Lima para el martes, el más barato que salga por la mañana.', source: 'mac' })
    const two = app.conversations.create(main.id, 'chat', 'Lima: hoteles')
    app.conversations.add(two.id, { role: 'assistant', content: 'Te dejé tres hoteles.', source: 'agent' })
    const hidden = app.conversations.create(main.id, 'chat', '')
    app.conversations.add(hidden.id, { role: 'user', content: 'nota interna sobre Lima', source: 'continue', hidden: true })
    const secret = app.conversations.create(main.id, 'chat', '')
    app.conversations.update(secret.id, { incognito: true })
    app.conversations.add(secret.id, { role: 'user', content: 'algo de Lima en incógnito', source: 'mac' })
    const search = (q: string) => found(app.db, main.id, q)
    const lima = search('lima')
    assert.deepEqual(lima.map((c) => c.id).sort(), [one.id, two.id].sort())
    assert.equal(lima.find((c) => c.id === one.id)!.match, 'Mira vuelos a Lima para el martes, el más barato que salga por la mañana.')
    assert.equal(lima.find((c) => c.id === two.id)!.match, '', 'found by its title')
    // Without accents nor case, both ways; and the bit shown starts just before the words, at a word.
    const three = app.conversations.create(main.id, 'chat', 'Cita')
    app.conversations.add(three.id, { role: 'user', content: 'Primero quiero repasar el contrato del alquiler y después llamar a José Ñúñez por lo de la reunión del jueves.', source: 'iphone' })
    for (const q of ['jose', 'JOSÉ', 'nunez', 'reunion']) assert.deepEqual(search(q).map((c) => c.id), [three.id], q)
    assert.match(search('jose')[0]!.match, /^…[^ ]* ?[\s\S]{0,20}José Ñúñez/)
    assert.ok(search('reunion')[0]!.match.indexOf('reunión') < 25)
    // Wildcards are words, not patterns; too short is nothing.
    assert.deepEqual(search('%'), [])
    assert.deepEqual(search('_a'), [])
  } finally {
    await app.stop().catch(() => undefined)
  }
})

test('a turn and a routine\'s review find her last message and her reply by asking the database, not by loading the whole conversation', async (t) => {
  const { app, agent, idle } = await boot(t)
  const c = app.conversations.create(agent.id)
  const add = (role: 'user' | 'assistant', content: string, source: string, hidden = false) => app.conversations.add(c.id, { role, content, source, hidden })
  const one = add('user', 'uno', 'mac')
  add('assistant', 'respuesta', 'agent')
  const two = add('user', 'dos', 'iphone')
  add('user', 'nota de aprobación', 'approval')
  add('user', 'visible pero de un agente', 'agent:agt_x')
  add('user', 'oculto', 'mac', true)
  assert.equal(app.conversations.lastDirectHumanId(c.id), two.id)
  assert.equal(app.conversations.lastDirectHumanId(app.conversations.create(agent.id).id), undefined)
  // Her words after a point: notes, an agent's words and what Faro asks of itself are not hers.
  assert.equal(herReplyInRoutine(app, c.id, two.seq), false)
  assert.equal(herReplyInRoutine(app, c.id, one.seq), true)
  assert.equal(app.conversations.someAfter(c.id, 0, herWord), true)
  // Neither a turn nor the review reads and parses every row of the conversation: the history is only what the model sees.
  const real = app.conversations.messages.bind(app.conversations)
  const wide: unknown[] = []
  app.conversations.messages = ((id: string, o: any = {}) => (!o.afterSeq && !o.limit && !o.beforeSeq && o.includeHidden && !new Error().stack!.split('\n')[2]!.includes('ConversationService.history') && wide.push(new Error().stack!.split('\n').slice(2, 4).join(' | ')), real(id, o))) as any
  herReplyInRoutine(app, c.id, one.seq)
  app.runtime.send(c.id, { text: 'tercera', source: 'mac' })
  await idle()
  assert.equal(real(c.id).at(-1)!.content, 'Vale.')
  assert.deepEqual(wide, [], 'no whole-conversation load with includeHidden, apart from the history the model is given')
})
