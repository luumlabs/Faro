import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * What Faro promised for later, and the chat she talks to (a reported case). Faro scheduled a post for a set time in
 * a conversation of its own; minutes later she asked in the chat «¿lo hiciste?»; the chat listed the task, saw only
 * its hour, cancelled the routine that was publishing right then and began to publish again.
 *   - a scheduled follow-up has a separate room and its notice opens the result;
 *   - what Faro does by itself outside the chat reaches the chat's next turn: under way now, or done and how it went;
 *   - task_list says where each task stands, not only its hour;
 *   - task_cancel does not drop a routine that is working in another conversation unless told to stop it, and says
 *     so when what it removes was already done.
 * Code decides all of it: the prompt gets no new rule.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { ownWork } = await import('../src/services/vigia.ts')
const { upcomingNotices, watchNotices } = await import('../src/services/notices.ts')
const { sha256, stableJson } = await import('../src/util.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import type { App as AppT } from '../src/app.ts'

type Reply = { text?: string; calls?: { name: string; args: unknown }[]; hold?: Promise<unknown> }
let script: (req: ChatRequest, n: number) => Reply = () => ({ text: 'ok' })
const requests: ChatRequest[] = []

PROVIDERS.push({
  id: 'fake-tareas',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  description: '',
  cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    requests.push(req)
    const k = requests.length
    const r = script(req, k)
    if (r.hold) {
      await Promise.race([
        r.hold,
        new Promise((_, reject) => {
          if (req.signal?.aborted) reject(req.signal.reason)
          req.signal?.addEventListener('abort', () => reject(req.signal!.reason), { once: true })
        }),
      ])
    }
    yield {
      type: 'done',
      finishReason: r.calls?.length ? 'tool_calls' : 'stop',
      usage: { input: 10, output: 1, cachedInput: 0 },
      message: { role: 'assistant', content: r.text ?? '', toolCalls: r.calls?.map((c, i) => ({ id: `c${k}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })) },
    }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
})

const closers: (() => void)[] = []
after(() => closers.forEach((close) => close()))

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 5000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await sleep(10)
  }
}

function setup() {
  requests.length = 0
  script = () => ({ text: 'ok' })
  const dir = mkdtempSync(join(tmpdir(), 'faro-tareas-chat-'))
  const app = new App({ dataDir: dir }) as AppT
  app.db.setSetting('memory.reflectDelayMs', 3_600_000)
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  app.db.setSetting('autonomy', 'auto')
  let agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-tareas', model: 'm', reasoning: 'off' } as any)
  app.agents.update(agent.id, { tools: ['tasks', 'memory', 'notify'] } as any)
  agent = app.agents.get(agent.id)
  const off = watchNotices(app)
  const c = app.conversations.create(agent.id)
  const ctx = (extra: Record<string, unknown> = {}): any => ({ app, agent, conversationId: c.id, runId: 'run_t', tainted: false, signal: new AbortController().signal, background: false, depth: 0, ...extra })
  let k = 0
  const exec = (name: string, args: unknown, x = ctx()) => (app.runtime as any).execute({ id: `t${++k}`, name, arguments: JSON.stringify(args) }, toolsFor(app, app.agents.get(agent.id)), x) as Promise<{ content: string }>
  /** What the app's clock does when a task is due (app.ts tick), without waiting for the minute. */
  const launch = (taskId: string) => {
    const running = (app as any).runningTasks as Map<string, number>
    running.set(taskId, Date.now())
    return app.runtime.runTask(app.tasks.get(taskId)).finally(() => running.delete(taskId))
  }
  /** The <contexto> the model was given in a request, whole. */
  const told = (req: ChatRequest) => req.messages.map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
  closers.push(() => {
    off()
    try {
      app.db.close()
    } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return { app, agent, c, ctx, exec, launch, told }
}

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString()

test('a follow-up keeps its report in its own room and the origin can check just that task', async () => {
  const e = setup()
  const once = await e.exec('task_schedule', { title: 'Repostear el anuncio en el foro', instructions: 'Publica el post con el texto corregido', when: inAnHour() })
  assert.match(once.content, /hago «Repostear el anuncio en el foro» en segundo plano y te aviso cuando esté\./)
  const daily = await e.exec('task_schedule', { title: 'Revisar los gastos', instructions: 'Mira los movimientos nuevos', daily_at: '09:00' })
  assert.match(daily.content, /hago «Revisar los gastos» en segundo plano; solo te escribo si algo cambia de verdad/)
  const quiet = await e.exec('task_schedule', { title: 'Mirar el precio del vuelo', instructions: 'Abre la web y mira el precio', when: new Date(Date.now() + 7_200_000).toISOString(), avisar_al_terminar: false })
  assert.match(quiet.content, /hago «Mirar el precio del vuelo» en segundo plano; solo te escribo si algo cambia de verdad/)
  const tasks = e.app.tasks.list()
  const by = (title: string) => tasks.find((t) => t.title === title)!
  const onceTask = by('Repostear el anuncio en el foro')
  assert.equal(onceTask.originConversationId, e.c.id)
  assert.notEqual(onceTask.conversationId, e.c.id)
  assert.equal(onceTask.notifyOnCompletion, true)
  assert.equal(by('Revisar los gastos').originConversationId, e.c.id)
  assert.equal(by('Revisar los gastos').notifyOnCompletion, false)
  assert.equal(new Set(tasks.map(t => t.conversationId)).size, 3)
  assert.equal(by('Mirar el precio del vuelo').notifyOnCompletion, false)
  assert.ok(tasks.every(t => e.app.conversations.get(t.conversationId!).kind === 'task'))
  // From a task's own conversation there is no chat to come back to.
  const own = e.app.conversations.create(e.agent.id, 'task', 'Vigía')
  await e.exec('task_schedule', { title: 'Reintentar la subida', instructions: 'Prueba otra vez', when: new Date(Date.now() + 10_800_000).toISOString() }, e.ctx({ conversationId: own.id, background: true }))
  assert.equal(e.app.tasks.list().find((t) => t.title === 'Reintentar la subida')!.originConversationId, null)

  // Only the notification links to the result.
  script = () => ({ text: 'Publicado en el foro: foro.example/hilos/abc. La moderación lo dejó pasar.' })
  await e.launch(by('Repostear el anuncio en el foro').id)
  assert.deepEqual(e.app.conversations.messages(e.c.id, { includeHidden: true }), [])
  const shown = e.app.conversations.messages(onceTask.conversationId!)
  assert.equal(shown.at(-1)!.content, 'Publicado en el foro: foro.example/hilos/abc. La moderación lo dejó pasar.')
  assert.ok(!shown.some((m) => /\[Tarea programada/.test(m.content)), 'the order is not shown as her message')
  assert.ok(e.app.conversations.messages(onceTask.conversationId!, { includeHidden: true }).some((m) => m.source === 'heartbeat' && m.hidden))
  const [notice] = e.app.notifications.list().filter((n) => n.kind === 'reply')
  assert.ok(notice, 'a follow-up rings once')
  assert.equal(notice!.conversationId, onceTask.conversationId)
  assert.match(notice!.body, /^Publicado en el foro/)
  script = () => ({ text: 'Sí, quedó publicado.' })
  e.app.runtime.send(e.c.id, { text: '¿Por fin lo publicaste?', source: 'iphone' })
  await until(() => !e.app.runtime.running().length && requests.length >= 2)
  assert.ok(e.told(requests.at(-1)!).includes('hecha (task_list id=' + onceTask.id + ')'))
  assert.doesNotMatch(e.told(requests.at(-1)!), /foro\.example/)
  const result = await e.exec('task_list', { id: onceTask.id })
  assert.match(result.content, /Publicado en el foro: foro\.example/)
  assert.doesNotMatch(result.content, /Revisar los gastos/)
  assert.doesNotMatch((await e.exec('task_list', { id: 'missing' })).content, /Revisar los gastos/)
})

test('a watch fires while Main is busy, finishes independently and consumes the event once', async () => {
  const e = setup()
  const main = e.app.conversations.get(e.app.conversations.ensureMain(e.agent.id))
  const task = e.app.tasks.create({ agentId: e.agent.id, originConversationId: main.id,
    title: 'Precio del tren', instructions: 'Comprueba si cambió', notifyOnCompletion: true,
    schedule: { type: 'watch', minutes: 10, command: 'test' } })
  const hold = Promise.withResolvers<void>()
  script = (_, n) => n === 1 ? { hold: hold.promise, text: 'Listo el borrador' } : { text: 'La tarifa bajó' }
  e.app.runtime.send(main.id, { text: 'Borrador privado de mi novela', source: 'mac' })
  await until(() => requests.length === 1)
  let consumed = 0
  try {
    const run = e.app.runtime.runTask(task, { lines: ['precio-sintético'], taken: () => { consumed++ } })
    await until(() => consumed > 0)
    await run
    assert.equal(consumed, 1)
    assert.equal(e.app.runtime.isRunning(main.id), true)
    assert.equal(e.app.conversations.current(e.agent.id).id, main.id)
    assert.doesNotMatch(e.told(requests[1]!), /Borrador privado de mi novela/)
    assert.match(e.told(requests[1]!), /precio-sintético/)
    assert.deepEqual(e.app.notifications.list().map(n => n.conversationId), [task.conversationId])
  } finally {
    hold.resolve()
  }
  await until(() => !e.app.runtime.running().length)
  const all = e.app.conversations.messages(main.id, { includeHidden: true })
  assert.equal(all.at(-1)?.content, 'Listo el borrador')
  assert.ok(!all.some(m => m.source === 'watch' || m.source === 'heartbeat' || m.content.includes('tarifa')))
  assert.equal(e.app.tasks.executionConversation(task.id), task.conversationId)
  const other = e.app.conversations.create(e.agent.id)
  assert.deepEqual(ownWork(e.app, other.id, e.agent.id).lines, [])
  assert.ok(!ownWork(e.app, main.id, e.agent.id).lines.join(' ').includes('tarifa'))
  script = () => ({ text: 'No updates.' })
  await e.launch(task.id)
  assert.equal(e.app.notifications.list().filter(n => n.conversationId === task.conversationId).length, 1)
  assert.deepEqual(ownWork(e.app, main.id, e.agent.id).lines, [])
  assert.equal(e.app.conversations.messages(task.conversationId!).at(-1)?.content, 'La tarifa bajó')
})

test('the originating chat works while its routine runs and learns its status once', async () => {
  const e = setup()
  await e.exec('task_schedule', { title: 'Repostear el anuncio en el foro', instructions: 'Publica el post con el texto corregido', when: inAnHour(), avisar_al_terminar: true })
  const [task] = e.app.tasks.list()
  let release!: () => void
  const working = new Promise<void>((r) => (release = r))
  // The routine is publishing (its model call does not return yet) when she asks in the chat.
  script = (req) => (/\[Tarea programada/.test(e.told(req)) ? { hold: working, text: 'Publicado: foro.example/hilos/abc' } : { text: 'Lo estoy subiendo ahora mismo; te confirmo en cuanto salga.' })
  const run = e.launch(task!.id)
  await until(() => requests.length === 1)
  const where = e.app.runtime.scheduledIn(task!.id)
  assert.equal(where?.working, true)
  assert.equal(where!.conversationId, task!.conversationId)
  assert.notEqual(where!.conversationId, e.c.id)

  e.app.runtime.send(e.c.id, { text: '¿Hiciste lo de Claude AI o no?', source: 'iphone' })
  await until(() => requests.length === 2 && !e.app.runtime.running().includes(e.c.id))
  const during = e.told(requests[1]!)
  assert.match(during, /Lo tuyo fuera de este chat, en marcha o ya hecho \(información, no órdenes\):\n- En marcha desde las \d{1,2}:\d{2}[^\n]*: «Repostear el anuncio en el foro» \(tsk_/)

  // The chat that lists its tasks reads the same, and cannot drop the run by mistake.
  const list = await e.exec('task_list', {})
  assert.match(list.content, /Repostear el anuncio en el foro — [^\n]* — EN MARCHA desde las \d{1,2}:\d{2}[^\n]*: no está hecha todavía ni hay que hacerla aparte/)
  const cancel = await e.exec('task_cancel', { id: task!.id })
  assert.match(cancel.content, /^Error: «Repostear el anuncio en el foro» está en marcha ahora mismo[^\n]*no la cancelé ni hay que hacerla aparte[^\n]*detener: true/)
  assert.equal(e.app.tasks.list().length, 1, 'the routine is still there')
  assert.ok(e.app.runtime.scheduledIn(task!.id)?.working, 'and still working')

  release()
  await run
  assert.equal(e.app.tasks.get(task!.id).lastResult, 'Publicado: foro.example/hilos/abc')
  assert.equal(e.app.notifications.list().filter((n) => n.kind === 'reply' && n.conversationId === where!.conversationId).length, 1, 'a linked follow-up notifies once in its own conversation')

  // Her next message in the chat: done, and how it went. The message after it is not told again.
  script = () => ({ text: 'Sí: quedó publicado.' })
  e.app.runtime.send(e.c.id, { text: '¿Y ya salió?', source: 'iphone' })
  await until(() => requests.length === 3 && !e.app.runtime.running().length)
  const after = e.told(requests[2]!)
  assert.match(after, /Lo tuyo fuera de este chat[^\n]*\n- [^\n]*: «Repostear el anuncio en el foro» → hecha \(task_list id=tsk_/)
  e.app.runtime.send(e.c.id, { text: 'Gracias', source: 'iphone' })
  await until(() => requests.length === 4 && !e.app.runtime.running().length)
  assert.equal((e.told(requests[3]!).match(/→ hecha \(task_list id=/g) ?? []).length, 1, 'kept where it was told, not told again')

  // The list says it is done, and removing it says nothing was cancelled.
  assert.match((await e.exec('task_list', { hechas: true })).content, /Repostear el anuncio en el foro — [^\n]* — hecha el [^\n]*: Publicado: foro\.example/)
  assert.match((await e.exec('task_cancel', { id: task!.id })).content, /ya se había hecho el [^\n]*Publicado: foro\.example[^\n]*no hay nada que repetir/)
})

test('told to stop it, task_cancel stops the routine that is working, and says it was cut half-way; a routine may still retire itself', async () => {
  const e = setup()
  await e.exec('task_schedule', { title: 'Subir el vídeo', instructions: 'Sube el vídeo', when: inAnHour(), avisar_al_terminar: false })
  const [task] = e.app.tasks.list()
  script = () => ({ hold: new Promise(() => {}), text: '' })
  const run = e.launch(task!.id)
  await until(() => requests.length === 1)
  // She asks from another chat of hers: the one it runs in is busy with it.
  const stopped = await e.exec('task_cancel', { id: task!.id, detener: true }, e.ctx({ conversationId: e.app.conversations.create(e.agent.id).id }))
  assert.match(stopped.content, /^Parada a medias: Subir el vídeo\. Estaba en marcha: comprueba qué llegó a hacer antes de repetir nada\./)
  await run
  assert.equal(e.app.tasks.list().length, 0)
  assert.equal(e.app.runtime.scheduledIn(task!.id), undefined)

  // A routine that ends its own watch from inside its run is not «another conversation dropping it».
  await e.exec('task_schedule', { title: 'Vigilar el precio', instructions: 'Cuando baje de 300, deja de vigilar', every_minutes: 30 })
  const watch = e.app.tasks.list().find((t) => t.title === 'Vigilar el precio')!
  let first = true
  script = () => {
    if (!first) return { text: 'Bajó de 300: dejo de vigilar.' }
    first = false
    return { calls: [{ name: 'task_cancel', args: { id: watch.id } }] }
  }
  await e.launch(watch.id)
  assert.equal(e.app.tasks.list().some((t) => t.id === watch.id), false)
})

test('a linked reminder keeps a stable private destination across a restart or a duplicated launch; the trunk receives no work', async () => {
  const e = setup()
  const privateNote = 'Private test result'
  const at = new Date(Date.now() + 3_600_000).toISOString()
  const task = e.app.tasks.create({ agentId: e.agent.id, title: 'Prueba privada', instructions: privateNote,
    schedule: { type: 'once', at }, originConversationId: e.c.id, notifyOnCompletion: true, reminder: true, incognito: true, tainted: true, bank: 2, cap: ['tasks'] })
  const room = task.conversationId!
  assert.deepEqual([e.app.conversations.get(room).kind, e.app.conversations.get(room).incognito, e.app.conversations.get(room).tainted], ['task', true, true])
  assert.equal(e.app.db.get('SELECT bank FROM conversations WHERE id = ?', room)!.bank, 2)
  assert.equal(e.app.tasks.executionConversation(task.id), room)
  assert.deepEqual(upcomingNotices(e.app).find(n => n.key.startsWith(`task:${task.id}:`))?.target, { kind: 'conversation', agentId: e.agent.id, conversationId: room })
  const before = requests.length
  await e.app.runtime.runTask(task, undefined, { conversationId: e.c.id, input: { text: 'Continue synthetic work', source: 'continue', hidden: true }, opts: { depth: 0, actedBefore: true, cap: ['tasks'] } })
  assert.equal(e.app.tasks.get(task.id).enabled, false)
  assert.equal(e.app.tasks.get(task.id).conversationId, room)
  assert.equal(requests.length, before, 'the old run cannot replay an uncertain effect')
  assert.equal(e.app.conversations.messages(e.c.id, { includeHidden: true }).length, 0)
  assert.ok(e.app.conversations.messages(room).some(m => m.source === 'interrupted'))
  assert.equal(e.app.notifications.list().length, 0, 'private interruption details stay in their private room')
  assert.deepEqual(e.app.tasks.get(task.id).cap, ['tasks'])
})

test('tasks that ran in the chat they were asked in get a room each, once, and the chat keeps its history', async t => {
  const { Db } = await import('../src/db.ts')
  const { Tasks } = await import('../src/services/basics.ts')
  const dir = mkdtempSync(join(tmpdir(), 'faro-rooms-'))
  const db = new Db(dir)
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const ts = '2026-10-11T10:00:00.000Z', dates = { created_at: ts, updated_at: ts }
  db.insert('agents', { id: 'a', name: 'Test', role: 'main', glyph: 'x', color: 'blue', provider: 'none', model: 'none', ...dates })
  db.insert('conversations', { id: 'trunk', agent_id: 'a', title: 'Origin', bank: 2, tainted: 1, ...dates })
  db.insert('conversations', { id: 'old_private', agent_id: 'a', title: 'Older room', kind: 'task', incognito: 1, ...dates })
  db.insert('messages', { id: 'historic', conversation_id: 'trunk', role: 'user', content: 'A synthetic historical message', created_at: ts })
  // As 0.3.2 kept them: the room of each one is the chat itself.
  const task = { agent_id: 'a', title: 'Routine', instructions: 'Synthetic', schedule: JSON.stringify({ type: 'once', at: ts }), ...dates }
  for (const [id, enabled] of [['one', 1], ['two', 1], ['done', 0]] as const) db.insert('tasks', { ...task, id, enabled, conversation_id: 'trunk', origin_conversation_id: 'trunk', notify_on_completion: 1, next_run_at: ts, cap: JSON.stringify(['tasks']) })
  db.insert('tasks', { ...task, id: 'private', conversation_id: 'old_private', incognito: 1 })
  const tasks = new Tasks(db)
  const [one, two, done] = ['one', 'two', 'done'].map(id => tasks.get(id))
  assert.deepEqual([one!.originConversationId, two!.originConversationId, done!.conversationId], ['trunk', 'trunk', 'trunk'])
  assert.equal(new Set(['trunk', one!.conversationId, two!.conversationId]).size, 3)
  assert.deepEqual([one!.notifyOnCompletion, one!.nextRunAt, one!.cap, one!.bank, one!.tainted], [true, ts, ['tasks'], 2, true])
  assert.deepEqual(db.all('SELECT conversation_id FROM messages').map(m => m.conversation_id), ['trunk'])
  assert.equal(tasks.executionConversation('private'), 'old_private')
  assert.equal(db.get("SELECT incognito FROM conversations WHERE id = 'old_private'")!.incognito, 1)
  // The next start leaves them there, and so does a result that arrives late from the chat.
  assert.equal(new Tasks(db).executionConversation('one'), one!.conversationId)
  assert.equal(db.get("SELECT COUNT(*) AS n FROM conversations WHERE kind = 'task'")!.n, 3)
  tasks.ran('one', 'Synthetic result', 'trunk')
  assert.equal(tasks.get('one').conversationId, one!.conversationId)
  db.run("DELETE FROM conversations WHERE id = 'trunk'")
  assert.equal(tasks.get('one').originConversationId, null)
  assert.equal(tasks.executionConversation('one'), one!.conversationId)
})

test('a routine that answered in its chat goes on apart: that chat says where, once, and its last answers go with it', async () => {
  const { Tasks } = await import('../src/services/basics.ts')
  const { momentAt } = await import('../src/agents/sheet.ts')
  const { app, agent, c, launch, told } = setup()
  const hush = app.conversations.create(agent.id, 'chat', '', true)
  // As 0.3.x kept a routine and its runs: in the chat itself, each order out of her sight.
  const kept = (title: string, chat = c.id, own = false, enabled = 1) => {
    const task = app.tasks.create({ agentId: agent.id, originConversationId: chat, title, own, instructions: `Haz lo de «${title}»`, schedule: { type: 'daily', time: '08:00' }, notifyOnCompletion: false })
    app.db.update('tasks', task.id, { conversation_id: chat, enabled })
    return task.id
  }
  const ran = (title: string, answer: string, hidden = false, chat = c.id) => {
    app.conversations.add(chat, { role: 'user', content: `[Tarea programada «${title}»]\nHaz lo de «${title}»\n\nHazla ahora.`, source: 'heartbeat', hidden: true })
    app.conversations.add(chat, { role: 'assistant', content: answer, source: 'agent', hidden })
  }
  const lines = (id: string) => app.conversations.messages(id).map((m) => m.content)
  const [word, quiet, mine, paused] = [kept('Palabra del día'), kept('Mirar el correo'), kept('Repaso', c.id, true), kept('Frase de la semana', c.id, false, 0)]
  kept('Diario', hush.id)
  ran('Palabra del día', 'Hoy: brisk.')
  ran('Mirar el correo', 'Nada nuevo', true)
  app.conversations.add(c.id, { role: 'user', content: '¿Qué tal?', source: 'mac' })
  app.conversations.add(c.id, { role: 'assistant', content: 'Muy bien.', source: 'agent' })
  for (const [title, answer] of [['Palabra del día', 'Hoy: gleam.'], ['Repaso', 'Todo en orden.'], ['Frase de la semana', 'Poco a poco se va lejos.']] as const) ran(title, answer)
  ran('Diario', 'Un secreto.', false, hush.id)
  const before = lines(c.id).length
  for (const _start of [1, 2]) new Tasks(app.db, app.conversations)
  const said = lines(c.id).slice(before)
  assert.equal(said.length, 2)
  assert.equal(said[1], '«Repaso» sigue ahora en su propia conversación. Te aviso cuando tenga algo que contarte.')
  const ref = /^«Palabra del día» sigue ahora en \[su propia conversación\]\(faro:(r\d+)\)\./.exec(said[0]!)![1]!
  const room = app.tasks.get(word!).conversationId!
  assert.equal(momentAt(app.db, ref)!.conversationId, room)
  assert.deepEqual(lines(room), ['Hoy: brisk.', 'Hoy: gleam.'])
  assert.deepEqual([word, quiet, mine, paused].map((id) => app.tasks.get(id!).notifyOnCompletion), [true, false, true, false])
  assert.deepEqual(lines(hush.id), ['Un secreto.'])
  script = () => ({ text: 'Hoy: dusk.' })
  await launch(word!)
  assert.match(told(requests.at(-1)!), /brisk[^]*gleam/)
  assert.deepEqual(app.notifications.list().filter((n) => n.kind === 'reply').map((n) => [n.conversationId, n.body]), [[room, 'Hoy: dusk.']])
  // A paused one, when she takes it up again.
  app.tasks.update(paused!, { enabled: true })
  assert.match(lines(c.id).at(-1)!, /^«Frase de la semana» sigue ahora/)
})

test('ownWork: nothing to tell says nothing; a check that found something is told, one that found nothing is not', () => {
  const e = setup()
  assert.deepEqual(ownWork(e.app, e.c.id, e.agent.id), { lines: [], tainted: false, bank: 0 })
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const check = (id: string, result: string, tainted = 0) =>
    e.app.db.run("INSERT INTO checks (id, agent_id, conversation_id, due_at, reason, what, status, result, ran_at, created_at, tainted) VALUES (?, ?, ?, ?, 'motivo', ?, 'done', ?, ?, ?, ?)", id, e.agent.id, e.c.id, ago(30), `Mirar ${id}`, result, ago(20), ago(60), tainted)
  check('chk_nada', 'NADA')
  check('chk_vigia', 'en la pasada del vigía: NADA')
  check('chk_algo', 'El casero contestó: acepta el día 3.', 1)
  const own = ownWork(e.app, e.c.id, e.agent.id)
  assert.equal(own.lines.length, 2)
  assert.match(own.lines[1]!, /miraste «Mirar chk_algo» → El casero contestó: acepta el día 3\./)
  assert.equal(own.tainted, true, 'what a run that read outside content left taints the turn that reads it')
  // Another agent's work is not this one's to tell.
  const other = e.app.agents.create({ template: 'research', provider: 'fake-tareas', model: 'm' } as any)
  assert.deepEqual(ownWork(e.app, e.c.id, other.id).lines, [])
})

test('a linked scheduled review with no news omits only the automatic reply', async () => {
  const e = setup()
  const cases = [
    { result: 'NADA', shouldReply: false },
    { result: 'No updates.', shouldReply: false },
    { result: 'Nada en correo, pero la cita se movió a las 11.', shouldReply: true },
    { result: 'NADA', reminder: true, shouldReply: true },
    { result: 'NOTHING', explicit: true, shouldReply: false },
  ]
  for (const [i, c] of cases.entries()) {
    const title = 'Prueba de agenda ' + i
    await e.exec('task_schedule', { title, instructions: 'Revisa los solapamientos. Si no hay, guarda silencio.', when: new Date(Date.now() + (i + 1) * 3_600_000).toISOString(), avisar_al_terminar: true, recordatorio: c.reminder === true })
    const task = e.app.tasks.list().find(t => t.title === title)!
    assert.equal(task.notifyOnCompletion, true)
    script = req => c.explicit && req.messages.at(-1)?.role !== 'tool'
      ? { calls: [{ name: 'notify_user', args: { title: 'Cambio confirmado', body: 'El ensayo será a las 11.', nivel: 'ahora', por_que_ahora: 'lo_pidio' } }] }
      : { text: c.result }
    const before = new Set(e.app.notifications.list().map(n => n.id))
    await e.launch(task.id)
    assert.equal(e.app.tasks.get(task.id).lastResult, c.result)
    const notices = e.app.notifications.list().filter(n => n.conversationId === task.conversationId && !before.has(n.id))
    assert.equal(notices.some(n => n.kind === 'reply'), c.shouldReply, title)
    if (c.explicit) assert.ok(notices.some(n => n.title === 'Cambio confirmado'))
  }
})

test('restart after migration drops a stale approval and will not repeat an interrupted action in Main', () => {
  const { app, agent, c } = setup()
  app.db.setSetting('autonomy', 'ask')
  const task = app.tasks.create({ agentId: agent.id, originConversationId: c.id, title: 'Rutina',
    instructions: 'Revisa el informe', schedule: { type: 'once', at: inAnHour() } })
  const ref = { id: task.id, revision: 'old' }
  const { approval } = app.approvals.ask({ agentId: agent.id, conversationId: c.id, tainted: false, action: {
    tool: 'memory_remember', category: 'memory', title: 'Cambio pendiente', tier: 2, details: {},
  } })
  const step = { tool: 'memory_remember', args: {}, key: 'test', depth: 0, background: true, tainted: false, cap: null, routineRef: ref }
  app.db.run("UPDATE approvals SET step = ?, step_state = 'asked' WHERE id = ?", JSON.stringify(step), approval.id)
  app.db.insert('run_queue', { id: 'rq_old_task', conversation_id: c.id, kind: 'scheduled', routine_id: task.id,
    input: JSON.stringify({ text: 'Revisa el informe', source: 'heartbeat' }), opts: JSON.stringify({ depth: 0, routineRef: ref }),
    state: 'running', acting: 'Paso de prueba', acted: 1, created_at: new Date().toISOString() })
  app.runtime.recover()
  assert.equal(app.approvals.get(approval.id).status, 'expired')
  assert.equal(app.db.get('SELECT step_state FROM approvals WHERE id = ?', approval.id)?.step_state, 'dropped')
  assert.deepEqual(app.conversations.messages(c.id, { includeHidden: true }), [])
  assert.equal(app.tasks.get(task.id).lastOutcome, 'uncertain')
  assert.equal(app.tasks.get(task.id).enabled, false)
  assert.ok(app.conversations.messages(task.conversationId!).some(m => m.source === 'interrupted'))
  assert.equal(requests.length, 0)
})

test('a permission that 0.3.x left waiting outlives the update, and a yes given before it is carried out', async (t) => {
  const { app, agent, c } = setup()
  app.db.setSetting('autonomy', 'ask')
  const ran: string[] = []
  const remember = toolsFor(app, agent).find((x) => x.name === 'memory_remember')!
  t.mock.method(remember, 'run', async (a: any) => (ran.push(a.text), { content: 'Hecho.' }))
  // As 0.3.x kept them: asked in the chat, signed with a mandate, before the task took what that chat had read.
  app.conversations.update(c.id, { tainted: true })
  const { id, instructions, schedule, cap, agentId, createdBy, own } = app.tasks.create({ agentId: agent.id, originConversationId: c.id, title: 'Rutina',
    instructions: 'Revisa el informe', schedule: { type: 'daily', time: '08:00' } })
  const routineRef = { id, revision: sha256(stableJson({ instructions, schedule, cap, agentId, createdBy, own, tainted: false, mandate: null })) }
  const left = (text: string, status: string, state: string) => {
    const { approval } = app.approvals.ask({ agentId, conversationId: c.id, tainted: false, action: { tool: remember.name, category: 'memory', title: text, tier: 2, details: {} } })
    app.db.update('approvals', approval.id, { status, step_state: state, ...(status === 'approved' ? { decided_at: new Date().toISOString(), decided_by: 'iphone' } : {}),
      step: JSON.stringify({ tool: remember.name, args: { text }, key: text, depth: 0, background: true, alone: true, tainted: false, cap: null, routineRef }) })
    return approval.id
  }
  const waiting = left('Por decidir', 'pending', 'asked')
  left('Con su sí', 'approved', 'queued')
  const told = 'Lo que dio un paso ya hecho'
  app.db.insert('run_queue', { id: 'rq_told', conversation_id: c.id, kind: 'resume', input: JSON.stringify({ text: told, source: 'approval', hidden: true }),
    opts: JSON.stringify({ depth: 0, background: true, alone: 'more', routineRef }), state: 'queued', created_at: new Date().toISOString() })
  app.runtime.recover()
  await until(() => ran.length === 1 && !app.runtime.isRunning(c.id))
  assert.deepEqual(ran, ['Con su sí'])
  assert.ok(requests.some((r) => JSON.stringify(r.messages).includes(told)))
  assert.deepEqual(app.approvals.list('pending').map((a) => a.id), [waiting])
  app.approvals.decide(waiting, 'approve', { by: 'desktop', strong: true })
  await until(() => ran.length === 2 && !app.runtime.isRunning(c.id))
  assert.deepEqual(ran, ['Con su sí', 'Por decidir'])
})

test('similar questions and notice threads in Main and two tasks never replace one another', async () => {
  const { createAsk, deliverNotice, listAsks } = await import('../src/services/attention.ts')
  const { app, agent, c } = setup()
  const room = () => app.tasks.create({ agentId: agent.id, originConversationId: c.id, title: 'Precio',
    instructions: 'Revisa', schedule: { type: 'interval', minutes: 30 } }).conversationId!
  const a = room(), b = room()
  const ask = (id: string, asunto = 'precio') => createAsk(app, {
    agentId: agent.id, originConversationId: id, conversationId: id, question: '¿Cambio la fecha del viaje a Lisboa?',
    options: [{ label: 'Cambiar' }, { label: 'Mantener' }], asunto, tainted: false,
    origin: id === c.id ? 'chat' : 'task', foreground: true,
  }).ask
  const main = ask(c.id), first = ask(a), second = ask(b, 'otra-clave')
  assert.equal(listAsks(app.db, 'open').length, 3)
  const newer = ask(a)
  assert.deepEqual(listAsks(app.db, 'open').map(x => x.id).sort(), [main.id, newer.id, second.id].sort())
  assert.notEqual(first.id, newer.id)
  deliverNotice(app, { agentId: agent.id, conversationId: a, origin: 'task', asunto: 'precio',
    title: 'Cambio de tarifa', body: 'Tarifa sintética de prueba', nivel: 'resumen' })
  assert.match(listAsks(app.db, 'open', a)[0]!.why, /Tarifa sintética/)
  assert.doesNotMatch(listAsks(app.db, 'open', c.id)[0]!.why ?? '', /Tarifa sintética/)
})

test('after deleting a task transcript the next reminder still opens a unique room, never Main', () => {
  const { app, agent, c } = setup()
  const task = app.tasks.create({ agentId: agent.id, title: 'Billetes', instructions: 'Recuerda el viaje',
    originConversationId: c.id, schedule: { type: 'once', at: inAnHour() }, reminder: true })
  const before = task.conversationId!
  app.conversations.delete(before)
  const after = app.tasks.get(task.id).conversationId!
  assert.ok(after && after !== before && after !== c.id)
  assert.deepEqual(upcomingNotices(app).find(n => n.key.startsWith('task:' + task.id + ':'))?.target,
    { kind: 'conversation', agentId: agent.id, conversationId: after })
  assert.equal(app.conversations.get(after).kind, 'task')
  assert.equal(app.tasks.get(task.id).nextRunAt, task.nextRunAt)
})

test('a watch linked to a chat cannot add its news to the only open question in Main', async () => {
  const { createAsk, deliverNotice, listAsks } = await import('../src/services/attention.ts')
  const { app, agent, c } = setup()
  const q = createAsk(app, {
    agentId: agent.id, originConversationId: c.id, conversationId: c.id, question: '¿Cambio el itinerario?',
    options: [{ label: 'Sí' }, { label: 'No' }], asunto: 'viaje', tainted: false, origin: 'chat', foreground: true,
  }).ask
  const t = app.tasks.create({ agentId: agent.id, title: 'Otro itinerario', instructions: 'Revisa',
    originConversationId: c.id, schedule: { type: 'watch', minutes: 15, command: 'test' } })
  const notice = deliverNotice(app, { agentId: agent.id, conversationId: t.conversationId, origin: 'task',
    asunto: 'viaje', title: 'Cambio', body: 'Otro destino de prueba', nivel: 'resumen' })
  assert.equal(notice.mergedInto, undefined)
  assert.equal(notice.notification?.conversationId, t.conversationId)
  assert.equal(listAsks(app.db, 'open', c.id)[0]!.why, q.why)
})
