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
 *   - it goes once and never back, when the conversation is read again anyhow: it is never read again for a page;
 *   - nothing stored changes, and nothing but a browser's page reading is touched.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { found } = await import('../src/agents/sheet.ts')
const { lighter, OLD_OUTLINE } = await import('../src/agents/lighter.ts')
const { freezeMemory } = await import('../src/memory/snapshot.ts')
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

/** A chat where pages are read, and what its model is sent of it. */
function browsing(provider = 'deepseek') {
  const dir = mkdtempSync(join(tmpdir(), 'faro-ligero-'))
  dirs.push(dir)
  let app = new App({ dataDir: dir })
  const agent = app.agents.update((app.agents.main() ?? app.agents.create({ template: 'main', role: 'main', provider, model: 'uno' } as any)).id, { provider, model: 'uno' })
  const c = app.conversations.create(agent.id)
  app.conversations.add(c.id, { role: 'user', content: 'compara estas páginas', source: 'mac' })
  return {
    get app() { return app },
    async restart() {
      await app.stop()
      app = new App({ dataDir: dir })
    },
    agent, id: c.id,
    open(page: number, screen = 0) {
      const id = `${page}-${screen}`
      app.conversations.add(c.id, { role: 'assistant', content: '', toolCalls: [{ id, name: 'browser_open', arguments: '{}' }] })
      return app.conversations.add(c.id, { role: 'tool', content: reading(`pagina${page}`, `lo que dice la ${id}`, 100), toolCallId: id, toolName: 'browser_open' })
    },
    sent: (from: object = {}) => app.conversations.history({ ...app.conversations.get(c.id), ...from }, false),
    stored: () => app.conversations.messages(c.id, { includeHidden: true }).filter((m) => m.role === 'tool').map((m) => m.content),
  }
}
const listed = (m: ChatMessage) => /\[e0\] link/.test(m.content)
const lists = (sent: ChatMessage[]) => sent.filter(listed).map((m) => m.toolCallId)

test('what was read stays to the letter from one step to the next; read again anyhow, all that is spare goes at once', async () => {
  const f = browsing()
  try {
    let before = f.sent()
    // Thirty pages, two screens of every third, as a turn that compares things reads them.
    for (let page = 0; page < 30; page++) for (let screen = 0; screen < (page % 3 ? 1 : 2); screen++) {
      f.open(page, screen)
      const sent = f.sent()
      assert.deepEqual(sent.slice(0, before.length), before, `page ${page}`)
      before = sent
    }
    const whole = f.stored()
    assert.equal(lists(before).length, 40)
    f.open(30)
    f.open(30, 1)
    f.app.conversations.lighten(f.id)
    const light = f.sent()
    assert.deepEqual(lists(light), ['30-0', '30-1'], 'only the page in front keeps its list')
    for (const m of light.filter((m) => m.role === 'tool')) assert.ok(m.content.includes(`lo que dice la ${m.toolCallId}`))
    // And from there on it is the same again: the page that was in front stays as it was read once it is left too.
    f.open(31)
    assert.deepEqual(f.sent().slice(0, light.length), light)
    assert.deepEqual(lists(f.sent()), ['30-0', '30-1', '31-0'])
    assert.deepEqual(f.stored().slice(0, 40), whole, 'the conversation itself is whole')
  } finally {
    await f.app.stop().catch(() => undefined)
  }
})

test('read from another point than its turns read it from, there is nothing to keep: all that is spare goes', async () => {
  const f = browsing()
  try {
    f.sent()
    const first = f.open(0)
    for (const page of [1, 2, 3]) f.open(page)
    assert.deepEqual(lists(f.sent()), ['0-0', '1-0', '2-0', '3-0'])
    assert.deepEqual(lists(f.sent({ summary: '', summaryUntil: first.seq })), ['3-0'])
    // Nor is there once Faro has started again; and from there on it stays too.
    await f.restart()
    assert.deepEqual(lists(f.sent()), ['3-0'])
    f.open(4)
    assert.deepEqual(lists(f.sent()), ['3-0', '4-0'])
  } finally {
    await f.app.stop().catch(() => undefined)
  }
})

test('it goes as what is said before the conversation changes, or once a service has let go of it; an engine of hers may still have it', async () => {
  const tools = [{ name: 'browser_open', description: 'Abre una página.', parameters: { type: 'object', properties: {} } }] as any[]
  for (const provider of ['local', 'deepseek']) {
    const f = browsing(provider)
    try {
      const { app, agent } = f
      /** Her next message comes after `hours` of silence. */
      const next = (hours: number, at = tools) => {
        const then = new Date(Date.now() - hours * 3_600_000).toISOString()
        app.db.run("UPDATE conversations SET memory_snapshot = json_set(memory_snapshot, '$.at', ?) WHERE id = ? AND memory_snapshot != ''", then, f.id)
        return freezeMemory(app, app.conversations.get(f.id), agent, at, then)
      }
      for (const page of [0, 1]) f.open(page)
      next(0)
      assert.deepEqual(lists(f.sent()), ['1-0'], 'nothing of it had been read yet')
      f.open(2)
      assert.equal(next(0).refreshed, false)
      assert.deepEqual(lists(f.sent()), ['1-0', '2-0'])
      // Five hours later, with the same said before it.
      assert.equal(next(5).refreshed, true)
      assert.deepEqual(lists(f.sent()), provider === 'local' ? ['1-0', '2-0'] : ['2-0'])
      f.open(3)
      app.memory.remember({ agentId: agent.id, kind: 'preference', content: 'Prefiere el té verde por la tarde', source: 'manual', pinned: true })
      assert.match(next(5).text, /té verde/)
      assert.deepEqual(lists(f.sent()), ['3-0'], 'its memory says something else')
      f.open(4)
      next(0, [...tools, { ...tools[0], name: 'browser_click' }])
      assert.deepEqual(lists(f.sent()), ['4-0'], 'it has other tools at hand')
      f.open(5)
      app.db.run("UPDATE conversations SET memory_snapshot = json_set(memory_snapshot, '$.skills', 'las que tenía antes') WHERE id = ?", f.id)
      next(5, [...tools, { ...tools[0], name: 'browser_click' }])
      assert.deepEqual(lists(f.sent()), ['5-0'], 'it knows how to do something else')
      // And a summary that takes the place of its older part: what stays after it is read again too.
      for (const page of [6, 7, 8, 9]) f.open(page)
      ;(app.reflection as any).complete = async () => 'Qué se hace: comparar páginas.'
      assert.equal(await app.reflection.compact(f.id, agent), true)
      assert.deepEqual(lists(f.sent()), ['9-0'])
      assert.ok(f.sent().some((m) => m.toolCallId === '8-0'), 'not all of it was summarized')
    } finally {
      await f.app.stop().catch(() => undefined)
    }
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
