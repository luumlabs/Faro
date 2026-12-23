import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/* Frente «motor», segunda tanda: el arranque, el olvido, el techo de pasos y los pasos que no salen de Faro. */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'

type Reply = { text?: string; calls?: { name: string; args: unknown }[]; hold?: Promise<unknown> }
let script: (req: ChatRequest) => Reply | Promise<Reply> = () => ({ text: 'Vale' })
const requests: ChatRequest[] = []
let calls = 0

PROVIDERS.push({
  id: 'fake-mt2',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  description: '',
  cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    requests.push(JSON.parse(JSON.stringify({ ...req, signal: undefined, onRetry: undefined })))
    const r = await script(req)
    if (r.hold) await r.hold
    const n = ++calls
    yield {
      type: 'done',
      finishReason: r.calls?.length ? 'tool_calls' : 'stop',
      usage: { input: 100, output: 10, cachedInput: 0 },
      message: { role: 'assistant', content: r.text ?? '', toolCalls: r.calls?.map((c, i) => ({ id: `m${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })) },
    }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(f: () => boolean, ms = 4000) {
  const end = Date.now() + ms
  while (!f() && Date.now() < end) await sleep(10)
  assert.ok(f(), 'until: timed out')
}
function gate() {
  let open!: () => void
  const p = new Promise<void>((r) => (open = r))
  return { p, open }
}

function setup() {
  requests.length = 0
  script = () => ({ text: 'Vale' })
  const dir = mkdtempSync(join(tmpdir(), 'faro-mt2-'))
  const app = new App({ dataDir: dir })
  app.db.setSetting('memory.model', { provider: 'fake-mt2', model: 'm' })
  app.db.setSetting('memory.reflectDelayMs', 3_600_000)
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  const mk = (template: string, extra: any = {}) => app.agents.create({ template, provider: 'fake-mt2', model: 'm', reasoning: 'off', ...extra } as any)
  const faro = mk('main', { role: 'main' })
  const chat = app.conversations.create(faro.id)
  const cleanup = async () => {
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  }
  return { app, faro, chat, mk, cleanup }
}

test('arranque (A003): lo que dejó el proceso anterior se sigue recuperando', async () => {
  const { app, faro, chat, cleanup } = setup()
  app.db.setSetting('paused', false)
  // A message queued by the previous process and never read.
  app.db.run(
    "INSERT INTO run_queue (id, conversation_id, kind, input, opts, state, created_at) VALUES ('q1', ?, 'person', ?, '{}', 'queued', ?)",
    chat.id,
    JSON.stringify({ text: 'Hola de antes', source: 'app' }),
    new Date().toISOString(),
  )
  const left = app.runtime.leftover()
  assert.equal(left.rows.length, 1)
  app.runtime.recover(left)
  await until(() => requests.length >= 1 && !app.runtime.isRunning(chat.id))
  assert.ok(app.conversations.messages(chat.id).some((m: any) => m.role === 'user' && m.content === 'Hola de antes'))
  assert.equal(app.db.get('SELECT 1 FROM run_queue WHERE id = ?', 'q1'), undefined)
  void faro
  await cleanup()
})

test('detener un turno retira lo que ese turno preguntó, no lo que preguntaron otros turnos del chat (A059)', async () => {
  const { app, faro, chat, cleanup } = setup()
  app.db.setSetting('autonomy', 'ask')
  const tool: any = { name: 'audit_send', group: 'messages', describe: (a: any) => ({ tool: 'audit_send', category: 'messages', tier: 2, title: `Enviar ${a.to}`, details: {} }), run: async () => ({ content: 'ok' }) }
  const rt: any = app.runtime
  const ctx = (signal: AbortSignal) => ({ app, agent: faro, conversationId: chat.id, runId: 'r', signal, depth: 0, background: false, tainted: false })
  const hers = new AbortController()
  await rt.execute({ id: 'c1', name: 'audit_send', arguments: JSON.stringify({ to: 'Ana' }) }, [tool], ctx(hers.signal))
  const routine = new AbortController()
  await rt.execute({ id: 'c2', name: 'audit_send', arguments: JSON.stringify({ to: 'Luis' }) }, [tool], ctx(routine.signal))
  routine.abort(new Error('Detenido por tu persona'))
  await sleep(30)
  const rows = app.db.all<any>('SELECT title, status, decided_by FROM approvals ORDER BY created_at')
  assert.equal(rows.find((r) => r.title === 'Enviar Ana').status, 'pending', 'her own ask stays')
  assert.equal(rows.find((r) => r.title === 'Enviar Luis').status, 'expired', 'the stopped turn’s ask goes')
  // «Detener» itself still withdraws the whole conversation.
  rt.stop(chat.id)
  assert.equal(app.db.get<any>("SELECT status FROM approvals WHERE title = 'Enviar Ana'")!.status, 'expired')
  await cleanup()
})

test('what she writes while a routine, a background or a capped turn runs in her chat waits and gets a turn of its own right after, in her context: that turn does not read it mid-turn (A060)', async () => {
  for (const opts of [{ background: true, alone: 'routine' }, { background: true }, { cap: ['memory'] }]) {
    const { app, chat, cleanup } = setup()
    const rt: any = app.runtime
    const h = gate()
    let n = 0
    script = async () => (++n === 1 ? { calls: [{ name: 'memory_search', args: { query: 'x' } }], hold: h.p } : { text: 'Vale' })
    // The routine's turn, as runTask queues it (or another turn that is not hers).
    rt.enqueue(chat.id, { kind: 'resume', input: { text: '(rutina)', source: 'task', hidden: true }, opts: { depth: 0, ...opts } })
    await until(() => requests.length === 1)
    rt.enqueue(chat.id, { kind: 'person', input: { text: 'Añade la cena del viernes', source: 'mac' }, opts: { depth: 0 } })
    h.open()
    await until(() => !app.runtime.isRunning(chat.id))
    const sees = (r: ChatRequest) => JSON.stringify(r.messages).includes('Añade la cena del viernes')
    const label = JSON.stringify(opts)
    assert.equal(sees(requests[1]!), false, `${label}: the turn's second step does not read her message`)
    const hers = requests.at(-1)!
    assert.equal(sees(hers), true, `${label}: her message gets a turn of its own`)
    assert.ok(!hers.background && !hers.alone, `${label}: her turn runs in her context, not the background one`)
    assert.equal(app.conversations.messages(chat.id).filter((m: any) => m.content === 'Añade la cena del viernes').length, 1)
    await cleanup()
  }
})

test('what she writes while her own turn works is still read at its next step (A1)', async () => {
  const { app, chat, cleanup } = setup()
  const h = gate()
  let n = 0
  script = async () => (++n === 1 ? { calls: [{ name: 'memory_search', args: { query: 'x' } }], hold: h.p } : { text: 'Vale' })
  app.runtime.send(chat.id, { text: 'Busca la cena', source: 'mac' })
  await until(() => requests.length === 1)
  app.runtime.send(chat.id, { text: 'Y la del sábado', source: 'mac' })
  h.open()
  await until(() => !app.runtime.isRunning(chat.id))
  assert.equal(JSON.stringify(requests[1]!.messages).includes('Y la del sábado'), true, 'her own turn reads it at its next step')
  assert.equal(requests.length, 2, 'no extra turn')
  await cleanup()
})

test('«Borrar todo» no arranca un turno nuevo ni avisa por lo que cortó (A094)', async () => {
  const { eraseAll } = await import('../src/gate/privacy.ts')
  const { app, faro, chat, cleanup } = setup()
  const h = gate()
  script = async () => ({ text: 'Hoteles', hold: h.p })
  const task = app.tasks.create({ agentId: faro.id, title: 'Hoteles en Lima', instructions: 'Busca hoteles', schedule: { type: 'daily', time: '08:00' } })
  const running = app.runtime.runTask(task)
  await until(() => requests.length === 1)
  const erasing = eraseAll(app, {})
  // Something she was waiting for in her chat arrives meanwhile.
  assert.equal(app.runtime.resume(chat.id, '[Clave guardada]', 'provider-key', false), false)
  await sleep(60)
  h.open()
  await erasing
  await running
  await sleep(100)
  assert.equal(requests.length, 1, 'no turn started in her chat with the history that was being erased')
  assert.equal(app.notifications.list().filter((n: any) => /No salió|No pude hacer/.test(n.title)).length, 0, 'no notice about what the erase cut')
  await cleanup()
})

test('una pasada de fondo cortada por su techo de pasos no cuenta como «NADA»: conserva su transcripción y no cierra revisiones (A095)', async () => {
  const { backgroundRun } = await import('../src/services/vigia.ts')
  const { app, faro, cleanup } = setup()
  script = () => ({ calls: [{ name: 'memory_search', args: { query: 'x' } }] })
  const res = await backgroundRun(app, { agentId: faro.id, text: '[Vigía · pasada de fondo] mira', kind: 'vigia' })
  // It did not finish looking, but nothing broke: not a failure of Faro's health (R4-PASS).
  assert.equal(res.status, 'incomplete')
  assert.match(res.text, /límite de \d+ pasos/)
  assert.equal(app.db.get<{ status: string }>('SELECT status FROM background_runs ORDER BY started_at DESC LIMIT 1')!.status, 'incomplete')
  const { health } = await import('../src/services/health.ts')
  assert.equal(health(app.db).state('background'), 'ok')
  const conv = app.db.get<{ id: string }>("SELECT id FROM conversations WHERE agent_id = ? AND kind != 'chat'", faro.id)
  assert.ok(app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', conv!.id)!.n > 0, 'its messages are kept')
  // A pass that does answer «NADA» is still quiet.
  script = () => ({ text: 'NADA' })
  assert.equal((await backgroundRun(app, { agentId: faro.id, text: '[Vigía · pasada de fondo] mira', kind: 'vigia' })).status, 'quiet')
  await cleanup()
})

test('a pass its step ceiling cut after it told her and planned a check, as its closing warning asks, ends acted: a check of its own is done with what it told, and the vigía reads its window again later (R4-PASS)', async () => {
  const V = await import('../src/services/vigia.ts')
  const R = await import('../src/services/rhythm.ts')
  const { app, faro, mk, cleanup } = setup()
  // memory_search until the closing warning, then notify_user, then plan_check: its last two steps both call tools.
  const warned = (req: ChatRequest) => req.messages.some((m) => m.role === 'user' && /Te quedan dos pasos en esta pasada/.test(String(m.content)))
  const told = (req: ChatRequest) => req.messages.some((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.name === 'notify_user'))
  script = (req) => ({
    calls: [!warned(req) ? { name: 'memory_search', args: { query: 'correo' } } : !told(req) ? { name: 'notify_user', args: { title: 'Te contestó el casero', body: 'Dice que el martes.', nivel: 'resumen' } } : { name: 'plan_check', args: { en_minutos: 60, motivo: 'Por si contesta más', que_mirar: 'Si el casero dijo algo más' } }],
  })
  const notices = () => app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications')!.n

  // A pass on its own.
  const res = await V.backgroundRun(app, { agentId: faro.id, text: '[Vigía · pasada de fondo] mira', kind: 'vigia' })
  assert.equal(res.status, 'acted')
  assert.equal(res.notified, 1)
  const row = app.db.get<{ status: string; notified: number }>('SELECT status, notified FROM background_runs ORDER BY started_at DESC LIMIT 1')!
  assert.equal(row.status, 'acted')
  assert.equal(row.notified, 1)
  const conv = app.db.get<{ id: string }>("SELECT id FROM conversations WHERE agent_id = ? AND kind != 'chat'", faro.id)!
  assert.ok(app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', conv.id)!.n > 0, 'its transcript is kept')

  // A planned check (another agent, so its conversation starts empty): done, with the notice it gave, not retried.
  const worker = mk('research')
  const made = V.planCheck(app, { agentId: worker.id, conversationId: null, inMinutes: 60, reason: 'Por si contesta', what: 'Si contestó el casero' })
  app.db.run('UPDATE checks SET due_at = ? WHERE id = ?', new Date(Date.now() - 60_000).toISOString(), made.check.id)
  const before = notices()
  assert.equal(V.runDueChecks(app), 1)
  const check = () => app.db.get<{ status: string; notified: number; looks: number; retry_at: string | null; attempts: number }>('SELECT * FROM checks WHERE id = ?', made.check.id)!
  await until(() => check().status !== 'running' && check().status !== 'pending')
  assert.equal(check().status, 'done')
  assert.equal(check().notified, 1)
  assert.equal(check().looks, 1)
  assert.equal(check().retry_at, null)
  assert.equal(notices(), before + 1, 'one notice, given once')

  // The vigía: written down as acted, but it did not finish looking, so its window stays where it was (the next pass
  // reads what this one did not reach) and it is not started again at the next beat.
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  app.db.setSetting('rhythm.quiet', { start: `${pad((now.getHours() + 2) % 24)}:00`, end: `${pad((now.getHours() + 8) % 24)}:00` })
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db).quiet, now))
  const last = new Date(now.getTime() - 4 * 3_600_000).toISOString()
  app.db.setSetting('vigia.lastRunAt', last)
  app.db.run('DELETE FROM messages WHERE conversation_id = ?', conv.id)
  const started = await V.maybeVigia(app, now)
  assert.ok(started)
  const vigia = await started!.run
  assert.deepEqual([vigia.status, vigia.cut], ['acted', true])
  assert.equal(app.db.setting('vigia.lastRunAt', ''), last)
  assert.equal(app.db.setting('vigia.retryAt', ''), new Date(now.getTime() + R.vigiaConfig(app.db).everyHours * 3_600_000).toISOString())

  // Only planning the next look, the warning's other way out, is also what it was asked to do.
  app.db.run('DELETE FROM messages WHERE conversation_id = ?', conv.id)
  script = (req) => ({ calls: [!warned(req) ? { name: 'memory_search', args: { query: 'correo' } } : { name: 'plan_check', args: { en_minutos: 90, motivo: 'Por si llega', que_mirar: 'Si llegó el paquete' } }] })
  const planned = await V.backgroundRun(app, { agentId: faro.id, text: '[Vigía · pasada de fondo] mira', kind: 'vigia' })
  assert.equal(planned.status, 'acted')
  assert.equal(planned.notified, 0)
  await cleanup()
})

test('a vigía pass its step ceiling cut after a notice about something else leaves the checks folded into it pending, to be looked at again, and its window where it was (R4-PASS)', async () => {
  const V = await import('../src/services/vigia.ts')
  const R = await import('../src/services/rhythm.ts')
  const { health } = await import('../src/services/health.ts')
  const { app, faro, cleanup } = setup()
  // A check Faro planned for itself, due now: the next vigía pass takes it in.
  const made = V.planCheck(app, { agentId: faro.id, conversationId: null, inMinutes: 60, reason: 'Por si contesta', what: 'Si contestó el casero' })
  const now = new Date()
  app.db.run('UPDATE checks SET due_at = ? WHERE id = ?', new Date(now.getTime() - 60_000).toISOString(), made.check.id)
  const pad = (n: number) => String(n).padStart(2, '0')
  app.db.setSetting('rhythm.quiet', { start: `${pad((now.getHours() + 2) % 24)}:00`, end: `${pad((now.getHours() + 8) % 24)}:00` })
  app.db.setSetting('rhythm.lastWakeDay', R.wakeDay(R.rhythm(app.db).quiet, now))
  const last = new Date(now.getTime() - 4 * 3_600_000).toISOString()
  app.db.setSetting('vigia.lastRunAt', last)
  // It tells her about something else at once, then keeps searching until its step ceiling, never planning anything.
  const told = (req: ChatRequest) => req.messages.some((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.name === 'notify_user'))
  script = (req) => ({ calls: [!told(req) ? { name: 'notify_user', args: { title: 'Llegó el paquete', body: 'Está en conserjería.', nivel: 'resumen' } } : { name: 'memory_search', args: { query: 'correo' } }] })
  const started = await V.maybeVigia(app, now)
  assert.ok(started)
  const res = await started!.run
  // Nothing broke: written down as acted, with its notice, and not a failure of Faro's health.
  assert.deepEqual([res.status, res.notified, res.cut], ['acted', 1, true])
  assert.equal(health(app.db).state('background'), 'ok')
  // The check it never reached is not closed, nor credited with that notice: it is looked at again in a few minutes.
  const check = app.db.get<{ status: string; looks: number; notified: number; retry_at: string | null }>('SELECT status, looks, notified, retry_at FROM checks WHERE id = ?', made.check.id)!
  assert.deepEqual([check.status, check.looks, check.notified], ['pending', 0, 0])
  assert.ok(check.retry_at && Date.parse(check.retry_at) > Date.now(), 'tried again later')
  // The vigía's window stays where it was, and it waits its usual interval before looking again.
  assert.equal(app.db.setting('vigia.lastRunAt', ''), last)
  assert.equal(app.db.setting('vigia.retryAt', ''), new Date(now.getTime() + R.vigiaConfig(app.db).everyHours * 3_600_000).toISOString())
  await cleanup()
})

test('lo que solo escribe el estado de Faro (una memoria, una preferencia, una imagen) no cuenta como «actuó fuera de Faro» (A128)', async () => {
  const { changesOutside } = await import('../src/agents/step-guards.ts')
  const { toolsFor } = await import('../src/tools/registry.ts')
  const { app, faro, chat, cleanup } = setup()
  const ctx: any = { app, agent: faro, conversationId: chat.id, runId: 'r', signal: new AbortController().signal, depth: 0, background: true, tainted: true }
  const tools = toolsFor(app, app.agents.get(faro.id))
  for (const name of ['memory_remember', 'preference_save', 'agent_note']) {
    const tool = tools.find((t: any) => t.name === name)!
    const action = await tool.describe(name === 'preference_save' ? { instruccion: 'x', texto: 'x' } : { content: 'x', note: 'x' }, ctx)
    assert.ok(action.tier >= 1, `${name} asks for tier ≥ 1 in a tainted run`)
    assert.equal(changesOutside(action), false, name)
  }
  assert.equal(changesOutside({ tool: 'image_generate', tier: 1, category: 'images' }), false)
  // What does reach outside still counts, and a vault edit (her notes) is not Faro's own state.
  assert.equal(changesOutside({ tool: 'vault_edit', tier: 1, category: 'memory' }), true)
  assert.equal(changesOutside({ tool: 'mail_send', tier: 2, category: 'messages' }), true)
  await cleanup()
})

test('un resultado en cola cuando ella olvida un dato se lee ya limpio: la copia en memoria sigue a la fila (A122)', async () => {
  const { app, faro, cleanup } = setup()
  const mem = app.memory.remember({ content: 'Toma levotiroxina cada mañana por el hipotiroidismo', sensitive: true })
  const c = app.conversations.create(faro.id, 'task', 'Seguimiento')
  const h = gate()
  script = async () => ({ text: 'Vale', hold: h.p })
  app.runtime.resume(c.id, 'Arranque', 'continue', false)
  await until(() => app.runtime.isRunning(c.id) && requests.length === 1)
  app.runtime.resume(c.id, 'Resultado: la dosis de levotiroxina cada mañana por el hipotiroidismo es 50 µg.', 'agent:Investigador', false)
  app.memory.forget(mem.id)
  requests.length = 0
  h.open()
  await until(() => !app.runtime.isRunning(c.id))
  assert.ok(requests.length >= 1, 'the queued result still gets its turn')
  assert.equal(/levotiroxina/.test(JSON.stringify(requests.map((r) => r.messages))), false, 'the forgotten text did not reach the model')
  assert.equal(app.db.all<any>('SELECT context, content FROM messages WHERE conversation_id = ?', c.id).some((m) => /levotiroxina/.test(`${m.context}${m.content}`)), false, 'nor was it stored')
  await cleanup()
})

/** What POST /api/pause does, both ways. */
function pauseFaro(app: any, paused: boolean) {
  app.db.setSetting('paused', paused)
  if (paused) for (const c of app.runtime.running()) app.runtime.stop(c)
  else app.runtime.resumeHeld()
}

test('«Pausar Faro» during a routine that had acted: once resumed it goes on in its conversation where it was, without repeating what it did or being reported as cut (R4-PAUSE)', async () => {
  const { app, faro, cleanup } = setup()
  const task = app.tasks.create({ agentId: faro.id, title: 'Responder correos', instructions: 'Responde a los correos nuevos', schedule: { type: 'daily', time: '08:00' } })
  app.db.run('UPDATE tasks SET next_run_at = ? WHERE id = ?', new Date(Date.now() - 60_000).toISOString(), task.id)
  const rt = app.runtime as any
  let sent = 0
  // What runGranted does for a step outside Faro (an email sent).
  rt.execute = async (_call: unknown, _tools: unknown, ctx: { conversationId: string }) => {
    rt.active.get(ctx.conversationId).currentItem.acted = true
    sent++
    return { content: 'Enviado' }
  }
  // First a step that acts, then a reply that only ends when the turn is cut.
  script = (req) =>
    !req.messages.some((m) => m.role === 'tool')
      ? { calls: [{ name: 'task_list', args: {} }] }
      : { hold: new Promise((_, reject) => req.signal?.addEventListener('abort', () => reject(req.signal!.reason))) }
  const running = app.runtime.runTask(app.tasks.get(task.id))
  await until(() => sent === 1 && requests.length === 2)
  pauseFaro(app, true)
  await running
  assert.ok(!app.activity.list(20).some((a: any) => a.kind === 'uncertain'), 'not marked uncertain')
  assert.ok(!app.notifications.list().some((n: any) => /se interrumpió/.test(n.title)), 'no notice that it was cut')
  assert.equal(app.tasks.get(task.id).lastResult ?? null, null, 'not settled while paused')
  const held = app.db.get<{ opts: string; routine_id: string }>("SELECT opts, routine_id FROM run_queue WHERE kind = 'scheduled'")!
  assert.equal(held.routine_id, task.id)
  assert.deepEqual([JSON.parse(held.opts).round, JSON.parse(held.opts).actedBefore, JSON.parse(held.opts).alone], [1, true, 'more'], 'the next round of the same run')
  const conv = app.tasks.get(task.id).conversationId ?? app.db.get<{ id: string }>("SELECT id FROM conversations WHERE agent_id = ? AND kind = 'task'", faro.id)!.id

  requests.length = 0
  script = () => ({ text: 'Terminé lo que faltaba' })
  pauseFaro(app, false)
  await until(() => app.tasks.get(task.id).lastResult === 'Terminé lo que faltaba')
  assert.equal(requests.length, 1)
  const last = requests[0]!.messages.filter((m) => m.role === 'user').at(-1)!
  assert.match(String(last.content), /Sigue exactamente donde lo dejaste, sin repetir lo que ya está hecho/)
  assert.ok(requests[0]!.messages.some((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.name === 'task_list')), 'in its conversation, with what it already did')
  assert.equal(sent, 1, 'what it did is not done again')
  assert.ok(!app.tasks.due().some((t) => t.id === task.id), 'not due again from the start')
  assert.ok(app.conversations.messages(conv).some((m: any) => m.source === 'note' && /sigo con «Responder correos» donde lo dejé/.test(m.content)))
  await until(() => !app.runtime.running().length)
  assert.equal(app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM run_queue')!.n, 0)
  await cleanup()
})

test('a routine the pause cut after it acted, with Faro restarted while still paused, waits for her and then goes on (R4-PAUSE)', async () => {
  const { app, faro, cleanup } = setup()
  const task = app.tasks.create({ agentId: faro.id, title: 'Publicar novedades', instructions: 'Publica', schedule: { type: 'daily', time: '08:00' } })
  app.db.run('UPDATE tasks SET next_run_at = ? WHERE id = ?', new Date(Date.now() - 60_000).toISOString(), task.id)
  const c = app.conversations.get(task.conversationId!)
  app.db.insert('run_queue', { id: 'rq_p', conversation_id: c.id, kind: 'scheduled', routine_id: task.id, input: JSON.stringify({ text: '(Faro estuvo en pausa mientras trabajabas en esto. Sigue exactamente donde lo dejaste.)', source: 'continue', hidden: true }), opts: '{"depth":0,"round":1,"actedBefore":true}', created_at: new Date().toISOString() })
  app.db.setSetting('paused', true)
  script = () => ({ text: 'Publicado lo que faltaba' })
  app.runtime.recover()
  assert.ok(app.db.get("SELECT 1 FROM run_queue WHERE id = 'rq_p'"), 'kept while paused')
  assert.ok(!app.activity.list(20).some((a: any) => a.kind === 'uncertain'))
  assert.equal(requests.length, 0)
  pauseFaro(app, false)
  await until(() => app.tasks.get(task.id).lastResult === 'Publicado lo que faltaba')
  assert.match(String(requests[0]!.messages.filter((m) => m.role === 'user').at(-1)!.content), /Sigue exactamente donde lo dejaste/)
  await until(() => !app.runtime.running().length)
  await cleanup()
})

test('a forget while a step waits for her yes keeps the step as asked and says on its card, and in the forget\'s answer, that it still carries what she forgot (A122, variant c)', async () => {
  const { coreTools } = await import('../src/tools/core.ts')
  const { forgetSummary } = await import('../src/memory/forget.ts')
  const { bus } = await import('../src/bus.ts')
  const { app, chat, cleanup } = setup()
  const tool = coreTools.find((t) => t.name === 'notify_user')!
  const original = { describe: tool.describe, run: tool.run }
  app.db.setSetting('autonomy', 'ask')
  // A step outside Faro that asks her first (a message to send).
  ;(tool as any).describe = () => ({ tool: 'notify_user', category: 'messages', tier: 2, title: 'Escribir a Ana', details: {}, askAlways: true })
  ;(tool as any).run = () => ({ content: 'Enviado' })
  const updates: any[] = []
  const off = bus.subscribe((e: any) => e.type === 'approval.updated' && updates.push(e.approval))
  try {
    const mem = app.memory.remember({ content: 'Toma levotiroxina cada mañana por el hipotiroidismo', sensitive: true })
    const body = 'Ana: tomo levotiroxina cada mañana por el hipotiroidismo, por eso llego tarde.'
    script = (req) => (req.messages.some((m) => m.role === 'tool') ? { text: 'Te lo he pedido.' } : { calls: [{ name: 'notify_user', args: { title: 'Para Ana', body } }] })
    app.runtime.send(chat.id, { text: 'Escríbele a Ana por qué llego tarde', source: 'mac' })
    await until(() => !!app.db.get("SELECT 1 FROM approvals WHERE status = 'pending'") && !app.runtime.isRunning(chat.id))
    const approvalId = app.db.get<{ id: string }>("SELECT id FROM approvals WHERE status = 'pending'")!.id

    const report = app.memory.forget(mem.id)
    assert.equal(report.kept.actions, 1)
    assert.match(forgetSummary(report), /1 acción\(es\) que esperan tu aprobación y aún lo llevan/)
    // The card is still there, and says so.
    const approval = app.approvals.get(approvalId)
    assert.equal(approval.status, 'pending', 'not withdrawn')
    assert.equal(app.runtime.marked(approval).carriesForgotten, true)
    assert.ok(updates.some((a) => a.id === approvalId && a.carriesForgotten === true), 'her screens hear it')
    // What it will do is kept as it was asked.
    const step = [...(app.runtime as any).open].find((s: any) => s.approvalId === approvalId)
    assert.equal(step.args.body, body)
    // A forget that has nothing to do with it marks nothing.
    const other = app.memory.remember({ content: 'Le gusta el café sin azúcar' })
    assert.equal(app.memory.forget(other.id).kept.actions ?? 0, 0)
  } finally {
    off()
    Object.assign(tool, original)
    await cleanup()
  }
})
