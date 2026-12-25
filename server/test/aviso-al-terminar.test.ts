import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { App as AppT } from '../src/app.ts'
import type { ChatRequest } from '../src/providers/types.ts'

/*
 * «Faro terminó» (services/notices.ts answerReady): when the turn she asked for ends and she is not there to see
 * it, one notice with the first sentence of the answer, which opens that conversation.
 *   - none when she is at one of her devices and it was quick, when the run was Faro's own (a pass, a routine), or
 *     when the agent already rang for it (notify_user, a question);
 *   - work that failed, or that a restart cut in the middle of a step, says that it stopped halfway and why;
 *   - not yet while the work only waits on her (a permission, a window she was handed): then with the turn that
 *     ends it;
 *   - what a lock screen shows of it is what any notice shows; at night it arrives without a sound.
 * Code decides all of it: nothing here is asked of a model.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { bus } = await import('../src/bus.ts')
const { pushService } = await import('../src/services/push.ts')
const { targetOf } = await import('../../shared/notice-target.ts')
const { handoffThread } = await import('../src/services/handoff.ts')
const { setNativeControl } = await import('../src/services/native-view-state.ts')
const { firstSentence, LONG_RUN_MS, watchNotices } = await import('../src/services/notices.ts')
const { coreTools } = await import('../src/tools/core.ts')
const { boot, model } = await import('./support/faro.ts')
const { until } = await import('./support/wait.ts')

const ADMIN = 'a'.repeat(32)
const KEY = 'k'.repeat(43)
const viaTsnet = () => ({ 'x-faro-proxy-key': KEY, 'x-faro-tailnet-user': 'lupe@example.com', 'x-faro-tailnet-node': 'faro-iphone.tail1234.ts.net', 'x-faro-tailnet-addr': '100.64.0.7', 'x-faro-via': 'tailscale' })
const listen = (server: Server): Promise<number> => new Promise((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
const open: (() => void)[] = []
after(() => open.forEach((close) => close()))

function scheduledRoom(app: InstanceType<typeof App>, agentId: string, title = 'Inventario del taller') {
  const task = app.tasks.create({ agentId, title, instructions: 'Cuenta las muestras.', schedule: { type: 'daily', time: '11:00' } })
  return app.conversations.get(task.conversationId!)
}

async function setup(taskRoom = false) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-termino-'))
  const app = new App({ dataDir: dir })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'm', reasoning: 'off' })
  let at = Date.now()
  const push = pushService(app, { clock: () => at, clearDelayMs: 50 })
  const handle = createApi(app, new Auth(app.db, { admin: ADMIN, strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy: KEY }), { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  const port = await listen(server)
  const call = async (method: string, path: string, o: { token?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined })
    return { status: r.status, json: (await r.json().catch(() => null)) as any }
  }
  /** A phone paired through the tailnet: its id. */
  const phone = async () => {
    const start = await call('POST', '/api/pair/start', { token: ADMIN, body: { mode: 'tailscale' } })
    const done = await call('POST', '/api/pair/complete', { headers: viaTsnet(), body: { secret: start.json.secret, name: 'iPhone de Lupe', platform: 'ios' } })
    assert.equal(done.status, 200)
    app.notifications.markRead('all')
    return done.json.device.id as string
  }
  const off = watchNotices(app)
  const c = taskRoom ? scheduledRoom(app, agent.id) : app.conversations.create(agent.id)
  let run = 0
  const tick = () => new Promise((r) => setTimeout(r, 3))
  /** She writes (now, or so long ago), Faro answers, and the run ends. Each turn at its own millisecond, as in life. */
  const turn = async (answer: string | undefined, o: { source?: string; msAgo?: number; error?: string; conversationId?: string } = {}) => {
    await tick()
    const conversationId = o.conversationId ?? c.id
    bus.publish({ type: 'message.created', message: { role: 'user', source: o.source ?? 'mac', conversationId, createdAt: new Date(Date.now() - (o.msAgo ?? 0)).toISOString() } })
    await tick()
    if (answer !== undefined) app.conversations.add(conversationId, { role: 'assistant', content: answer, source: 'agent' })
    bus.publish({ type: 'run.finished', conversationId, agentId: agent.id, runId: `run_${++run}`, error: o.error })
  }
  const asks = async (source = 'iphone') => {
    await tick()
    bus.publish({ type: 'message.created', message: { role: 'user', source, conversationId: c.id, createdAt: new Date().toISOString() } })
    await tick()
  }
  const finish = () => bus.publish({ type: 'run.finished', conversationId: c.id, agentId: agent.id, runId: `run_${++run}` })
  const replies = () => app.notifications.list().filter((n) => n.kind === 'reply')
  let closed = false
  open.push(() => {
    if (closed) return
    closed = true
    off()
    push.stop()
    server.closeAllConnections()
    server.close()
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { app, agent, push, phone, c, turn, asks, finish, replies, call, clock: (ms: number) => (at += ms) }
}

test('the first sentence of an answer, as plain words', () => {
  assert.equal(firstSentence('Listo: pagué los 10,99 € de Apple Music con la Visa. El recibo está abajo.\n\n- Detalle'), 'Listo: pagué los 10,99 € de Apple Music con la Visa.')
  // A word or two is not yet what it did: the sentence after goes with it.
  assert.equal(firstSentence('**Hecho.** Te dejo el recibo. Y además te cuento cómo fue todo lo demás, con detalle.'), 'Hecho. Te dejo el recibo. Y además te cuento cómo fue todo lo demás, con detalle.')
  assert.equal(firstSentence('Listo. Abrí la página y la dejé como ves en la captura. Hubo un contratiempo.'), 'Listo. Abrí la página y la dejé como ves en la captura.')
  assert.equal(firstSentence('## Resultado\n\nTodo pagado; mira [el recibo](https://music.apple.com/r/1).'), 'Resultado Todo pagado; mira el recibo.')
  assert.equal(firstSentence('- Pagado\n- Recibo guardado'), 'Pagado Recibo guardado')
  assert.equal(firstSentence('```\nls -la\n```\nNo encontré el archivo'), 'No encontré el archivo')
  assert.equal(firstSentence('¿Lo pago con la Visa o con la Mastercard?'), '¿Lo pago con la Visa o con la Mastercard?')
  const long = firstSentence(`${'muy '.repeat(60)}largo.`)
  assert.ok(long.length <= 120 && long.endsWith('…'))
  assert.equal(firstSentence('   '), '')
})

test('she is not there when the turn she asked for ends: one notice, «terminó» and the first sentence, that opens that conversation', async () => {
  const { app, agent, c, turn, replies } = await setup()
  await turn('Listo: pagué los 10,99 € de Apple Music con la Visa. Hubo un contratiempo: la página pidió volver a entrar, y entré con tu cuenta del Cofre.')
  const [n] = replies()
  assert.equal(replies().length, 1)
  assert.equal(n!.title, `${agent.name} terminó`)
  assert.equal(n!.body, 'Listo: pagué los 10,99 € de Apple Music con la Visa.')
  assert.equal(n!.preview, 'Listo: pagué los 10,99 € de Apple Music con la Visa.')
  assert.equal(n!.alert, true, 'it rings: she asked for it')
  assert.deepEqual(targetOf(n!), { kind: 'conversation', agentId: agent.id, conversationId: c.id })
  // The same run never says it twice.
  bus.publish({ type: 'run.finished', conversationId: c.id, agentId: agent.id, runId: 'run_1' })
  assert.equal(replies().length, 1)
  assert.equal(app.notifications.list().length, 1)
})

test('she is there and it was quick: nothing; it took long: the notice, wherever she is', async () => {
  const { app, agent, push, phone, turn, replies, clock } = await setup()
  // At the Mac (unlocked, in use).
  push.setMac(true)
  await turn('Son 42.')
  assert.equal(replies().length, 0, 'a quick answer is seen on screen')
  // The Mac's word goes stale: she has left it.
  clock(160_000)
  await turn('Son 43.')
  assert.equal(replies().length, 1)
  // Faro in front on her iPhone.
  const id = await phone()
  push.setPhoneState(id, true)
  await turn('Son 44.')
  assert.equal(replies().length, 1, 'nothing new: she is looking at it on the phone')
  push.setPhoneState(id, false)
  await turn('Son 45.')
  assert.equal(replies().length, 2)
  // A long run ends with its notice even with her at a device: she may have looked away (her apps say it quietly, or
  // not at all when that conversation is on screen).
  push.setMac(true)
  const other = app.conversations.create(agent.id)
  await turn('Terminé el informe.', { msAgo: LONG_RUN_MS + 5_000, conversationId: other.id })
  assert.equal(replies().length, 3)
  assert.equal(replies()[0]!.conversationId, other.id)
})

test('she wrote as it worked and put the phone away: its answer is told as it comes, and then how the work ended, unless that was all', async () => {
  const { app, agent, push, phone, c, asks, finish, replies } = await setup()
  /** What it answers in the middle of its work (agents/runtime.ts). */
  const meanwhile = (content: string) => app.conversations.add(c.id, { role: 'assistant', source: 'agent', content, meta: { answers: 'msg_hers' } })
  const waiting = () => replies().filter((n) => !n.read).map((n) => [n.title, n.body])
  await asks()
  meanwhile('Sí, se lo mandé esta mañana. Sigo esperando a que contesten.')
  assert.deepEqual(waiting(), [[`${agent.name} te contestó`, 'Sí, se lo mandé esta mañana. Sigo esperando a que contesten.']])
  // Its own words on the way to a step are nobody's answer.
  app.conversations.add(c.id, { role: 'assistant', source: 'agent', content: 'Abro la página.', toolCalls: [{ id: 'k', name: 'browser_snapshot', arguments: '{}' }] })
  app.conversations.add(c.id, { role: 'assistant', source: 'agent', content: 'Llega el jueves por la mañana.' })
  finish()
  assert.deepEqual(waiting(), [[`${agent.name} terminó`, 'Llega el jueves por la mañana.']], 'one waiting, and the last')
  // Nothing was left to do after it: once is enough.
  await asks()
  const told = replies().length
  meanwhile('Vale, lo dejo aquí y no les escribo más.')
  finish()
  assert.equal(replies().length, told + 1)
  // Nothing of an incognito chat, nor a code sent to her, is said on a lock screen.
  await asks()
  meanwhile('Tu código es 481 592, úsalo antes de que caduque.')
  assert.equal(replies()[0]!.body, 'Tu respuesta está lista.')
  // With Faro in front of her on the phone she reads it there.
  const id = await phone()
  push.setPhoneState(id, true)
  await asks()
  const before = replies().length
  meanwhile('Son 45.')
  assert.equal(replies().length, before)
})

test('only what she asked for, that ended well, and that the agent did not already ring for', async () => {
  const { app, agent, c, turn, asks, finish, replies } = await setup()
  // Faro's own runs (a pass, a routine, another agent) have their own rules.
  for (const source of ['heartbeat', 'scheduled', 'agent:agt_x', 'continue']) await turn('Nada nuevo.', { source })
  assert.equal(replies().length, 0)
  await turn(undefined, { error: 'El modelo no respondió' })
  assert.equal(replies().length, 0, 'a failed run says so in the chat, not as «terminó»')
  // notify_user in that turn: one notice is enough.
  await asks()
  app.notifications.send({ agentId: agent.id, conversationId: c.id, title: 'Encontré vuelos', body: 'Tres opciones' })
  finish()
  assert.equal(replies().length, 0)
  // A turn that ends on a question rings as the question.
  await asks()
  app.notifications.send({ agentId: agent.id, conversationId: c.id, kind: 'ask', title: '¿Visa o Mastercard?', body: 'Para pagar Apple Music' })
  finish()
  assert.equal(replies().length, 0)
  // No words of the agent's (it only acted): the notice still says it is done.
  await turn(undefined)
  assert.equal(replies()[0]?.body, 'Tu respuesta está lista.')
})

test('work that only waits on her is not over: the notice comes with the turn that ends it', async () => {
  const { app, agent, c, turn, asks, finish, replies } = await setup()
  // A step waits for her permission (it has its own notice on her lock screen).
  const real = app.approvals.list.bind(app.approvals)
  ;(app.approvals as any).list = (status?: string) => (status === 'pending' ? [{ id: 'apr_1', conversationId: c.id, status: 'pending' }] : real(status as any))
  await turn('Necesito tu permiso para pagar.')
  assert.equal(replies().length, 0)
  ;(app.approvals as any).list = real
  app.conversations.add(c.id, { role: 'assistant', content: 'Pagado. Aquí tienes el recibo.', source: 'agent' })
  finish()
  assert.equal(replies().length, 1)
  assert.equal(replies()[0]!.body, 'Pagado. Aquí tienes el recibo.')

  // She was handed the browser («Te toca»): its notice is about the window, and the work goes on once she gives it back.
  let left = 'browser'
  app.runtime.isLeftWaiting = (id, surface) => id === c.id && surface === left
  await asks('mac')
  ;(app.bridge as any).personHolds(c.id, 'handoff', 'ctrl_1')
  app.bridge.handoff(c.id, { why: 'Escribe el código en la página' })
  const handed = app.notifications.send({ agentId: agent.id, conversationId: c.id, title: 'Te toca', body: 'Escribe el código en la página', urgency: 'high', thread: handoffThread(c.id) })
  app.notifications.markRead([handed.id])
  finish()
  assert.equal(replies().length, 1, 'not yet, though she has read that notice')
  // «Listo, sigue»: the agent goes on, and its answer is announced.
  left = ''
  app.conversations.add(c.id, { role: 'assistant', content: 'Con el código entré y renové la suscripción.', source: 'agent' })
  finish()
  assert.equal(replies().length, 2)
  assert.equal(replies()[0]!.body, 'Con el código entré y renové la suscripción.')

  // The Mac, the same: what rang was the handoff, not the answer that comes once she gives it back.
  await asks('mac')
  setNativeControl(app, { conversationId: c.id, handoffId: 'hold_1', reason: 'handoff', waiting: false, app: 'Fixture', since: Date.now(), lastActivityAt: Date.now(), resumable: true })
  app.notifications.send({ agentId: agent.id, conversationId: c.id, title: 'Faro te pasa el control de la Mac', body: 'Entra en tu cuenta', urgency: 'high', thread: `computer:${c.id}` })
  left = 'mac'
  finish()
  assert.equal(replies().length, 2, 'not yet')
  left = ''
  app.conversations.add(c.id, { role: 'assistant', content: 'Ya está descargada la factura.', source: 'agent' })
  finish()
  assert.equal(replies().length, 3)
  assert.equal(replies()[0]!.body, 'Ya está descargada la factura.')
})

test('a job that worked the whole day still tells her it is done; a run that began hours after her words does not', async () => {
  const { app, agent, c, replies } = await setup()
  const hour = 3_600_000
  const tick = () => new Promise((r) => setTimeout(r, 3))
  const asked = (conversationId: string, hoursAgo: number) => bus.publish({ type: 'message.created', message: { role: 'user', source: 'iphone', conversationId, createdAt: new Date(Date.now() - hoursAgo * hour).toISOString() } })
  // She asked seven hours ago and the run that ends now began right then: it worked all that time.
  asked(c.id, 7)
  await tick()
  app.conversations.add(c.id, { role: 'assistant', content: 'Terminé las doce tareas del día. El resumen va abajo.', source: 'agent' })
  bus.publish({ type: 'run.finished', conversationId: c.id, agentId: agent.id, runId: 'run_dia', startedAt: new Date(Date.now() - 7 * hour + 2000).toISOString() })
  assert.equal(replies().length, 1)
  assert.match(replies()[0]!.body, /^Terminé las doce tareas del día\./)

  // It asked for her yes seven hours into that work: not over yet, and the answer comes with the turn that ends it.
  const real = app.approvals.list.bind(app.approvals)
  const other = app.conversations.create(agent.id)
  ;(app.approvals as any).list = (status?: string) => (status === 'pending' ? [{ id: 'apr_1', conversationId: other.id, status: 'pending' }] : real(status as any))
  asked(other.id, 7)
  await tick()
  app.conversations.add(other.id, { role: 'assistant', content: 'Necesito tu permiso para enviar el informe.', source: 'agent' })
  bus.publish({ type: 'run.finished', conversationId: other.id, agentId: agent.id, runId: 'run_pide', startedAt: new Date(Date.now() - 7 * hour + 2000).toISOString() })
  assert.equal(replies().length, 1, 'not yet: it waits on her')
  ;(app.approvals as any).list = real
  app.conversations.add(other.id, { role: 'assistant', content: 'Enviado el informe a la oficina.', source: 'agent' })
  bus.publish({ type: 'run.finished', conversationId: other.id, agentId: agent.id, runId: 'run_envia', startedAt: new Date(Date.now() - 7 * hour + 2000).toISOString() })
  assert.equal(replies().length, 2)
  assert.equal(replies()[0]!.body, 'Enviado el informe a la oficina.')

  // A handoff she never came back to: the run that closes it began seven hours after her words. No answer of hers.
  const stale = app.conversations.create(agent.id)
  asked(stale.id, 7)
  await tick()
  app.conversations.add(stale.id, { role: 'assistant', content: 'El permiso caducó sin respuesta.', source: 'agent' })
  bus.publish({ type: 'run.finished', conversationId: stale.id, agentId: agent.id, runId: 'run_tarde', startedAt: new Date().toISOString() })
  assert.equal(replies().length, 2)
  // And a run that does not say when it began is measured to its end, as before.
  asked(stale.id, 7)
  await tick()
  bus.publish({ type: 'run.finished', conversationId: stale.id, agentId: agent.id, runId: 'run_sin_hora' })
  assert.equal(replies().length, 2)
})

test('what the lock screen shows of it is what any notice shows; nothing of an incognito chat is kept; at night it makes no sound', async () => {
  const { app, push, phone, c, turn, replies } = await setup()
  const id = await phone()
  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  // Hours around now, wide enough that neither a change of summer time nor a minute ticking over moves now across an edge.
  const fromNow = (hours: number) => hhmm(new Date(Date.now() + hours * 3_600_000))
  // Her day, whatever hour it is where this runs (it failed after 23:00): her quiet hours are not now.
  app.db.setSetting('rhythm.quiet', { start: fromNow(5), end: fromNow(7) })
  // An answer made after reading a page: no site, no code, on the lock screen.
  app.conversations.update(c.id, { tainted: true })
  await turn('Entra en banco-seguro.example con el código 482913 y confirma.')
  assert.equal(replies()[0]!.preview, 'Entra en … con el código •••• y confirma.')
  let items = push.sync(id).notices
  assert.deepEqual([items[0]!.title.endsWith('terminó'), items[0]!.body, items[0]!.level], [true, 'Entra en … con el código •••• y confirma.', 'active'])
  assert.deepEqual(items[0]!.tap.target, { kind: 'conversation', agentId: replies()[0]!.agentId, conversationId: c.id })
  // Her quiet hours: on the lock screen when she looks, without a sound.
  app.db.setSetting('rhythm.quiet', { start: fromNow(-3), end: fromNow(3) })
  await turn('Terminé de ordenar las fotos.')
  items = push.sync(id).notices
  assert.deepEqual([items[0]!.body, items[0]!.level], ['Terminé de ordenar las fotos.', 'passive'])
  // Incognito: the notice says only that it is done.
  app.conversations.update(c.id, { incognito: true })
  await turn('El diagnóstico dice que no es nada grave.')
  assert.equal(replies()[0]!.body, 'Tu respuesta está lista.')
  assert.ok(!JSON.stringify(app.notifications.list()).includes('diagnóstico'))
})

test('a first sentence that says a secret, a code sent to her or something delicate of hers is not a notice\'s words: the fixed ones go instead', async () => {
  const { app, c, turn, replies } = await setup()
  const { noteHerCodes } = await import('../src/tools/her-codes.ts')
  // What Faro read in her Mensajes a moment ago (five digits: the lock screen's own filter only knows six).
  noteHerCodes(c.id, 'Banco: tu código de acceso es 48213', { sms: 'Banco' })
  for (const answer of [
    'Listo: la contraseña del wifi de casa es gato-azul-77 y ya está apuntada.',
    'El PIN de la alarma es 7731.',
    'La llave gsk_abcdefghijklmnopqrstuvwxyz012345 funciona.',
    'Te llegó 48213 de tu banco.',
    'Tu médica cambió la medicación para la ansiedad; ya pedí la receta.',
    'Tu hipoteca sube en enero, según la carta del banco.',
    // The secret is past where the sentence is cut for a notice: it is looked at whole.
    'Listo, después de revisar con calma todo lo que me pediste esta mañana sobre la casa nueva y la mudanza, la contraseña del wifi es gato-azul-77.',
  ]) {
    await turn(answer)
    assert.deepEqual([replies()[0]!.body, replies()[0]!.preview], ['Tu respuesta está lista.', 'Tu respuesta está lista.'], answer)
  }
  // Without the ids (random hashes that can hold any digits): only what the notices say.
  const kept = JSON.stringify(app.notifications.list(), (k, v) => (['id', 'agentId', 'conversationId', 'thread', 'replacedBy', 'createdAt'].includes(k) ? undefined : v))
  for (const said of ['gato-azul', '7731', 'gsk_', '48213', 'ansiedad', 'hipoteca', 'mudanza']) assert.ok(!kept.includes(said), said)
  // An ordinary sentence is still what the notice says.
  await turn('Listo. Reservé mesa para cuatro el viernes a las 21:00 en La Mar.')
  assert.equal(replies()[0]!.body, 'Listo. Reservé mesa para cuatro el viernes a las 21:00 en La Mar.')
})

test('ready while she was away from the Mac: her phone keeps the notice until she sees it at the Mac, or opens it', async () => {
  const { app, push, phone, turn, replies, call } = await setup()
  const id = await phone()
  const seenFromMac = (ids: string[], read = false) => call('POST', '/api/notifications/seen', { token: ADMIN, body: { ids, read } })
  // She asked from the Mac and left: it says nobody is using it. The answer is ready and her phone has its notice.
  push.setMac(false)
  await turn('Pagado. Aquí tienes el recibo.')
  const notice = replies()[0]!
  assert.deepEqual(push.sync(id).notices.map((n) => n.id), [notice.id])
  assert.deepEqual(push.sync(id, { claim: false }).clear, [], 'the phone keeps it')
  // Back at the Mac, its window says what she sees as soon as she touches it (ui/test/avisos-nadie-delante.test.ts),
  // which may be before the Mac says that she is there.
  await seenFromMac([notice.id])
  assert.equal(app.notifications.get(notice.id)!.seen, true)
  assert.deepEqual(push.sync(id, { claim: false }).clear, [notice.id])
  await turn('Renovada hasta diciembre.')
  const next = replies()[0]!
  await seenFromMac([next.id], true)
  assert.equal(app.notifications.get(next.id)!.read, true)
})

test('lo que Faro cuenta de sí misma sin nivel propio (una rutina que falló, un conector sin sesión) no suena en sus horas tranquilas', async () => {
  const { app, agent, push, phone } = await setup()
  const id = await phone()
  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const fromNow = (hours: number) => hhmm(new Date(Date.now() + hours * 3_600_000))
  const levels = () => Object.fromEntries(push.sync(id).notices.map((x: any) => [x.title, x.level]))
  app.db.setSetting('rhythm.quiet', { start: fromNow(-3), end: fromNow(3) })
  app.notifications.send({ agentId: agent.id, title: 'No pude hacer «Correo»', body: 'El proveedor no contestó' })
  app.notifications.send({ agentId: agent.id, title: 'Falta iniciar sesión', body: 'Notion', kind: 'connector' })
  app.notifications.send({ agentId: agent.id, title: 'Algo urgente', body: 'x', urgency: 'high' })
  assert.deepEqual(levels(), { 'No pude hacer «Correo»': 'passive', 'Falta iniciar sesión': 'passive', 'Algo urgente': 'timeSensitive' })
  // By day they ring as ever.
  app.notifications.markRead('all')
  app.db.setSetting('rhythm.quiet', { start: fromNow(5), end: fromNow(7) })
  app.notifications.send({ agentId: agent.id, title: 'No pude hacer «Agenda»', body: 'x' })
  assert.equal(levels()['No pude hacer «Agenda»'], 'active')
})

/*
 * Several answers can wait in one chat without her writing in between: what Faro does later there (a follow-up it
 * set itself, a queued request). `later` is one of those: an answer and its notice, with no message of hers.
 */
const { followUpDone, answersWaiting } = await import('../src/services/notices.ts')
const tick = () => new Promise((r) => setTimeout(r, 3))
async function later(app: any, agentId: string, conversationId: string, answer: string) {
  await tick()
  const since = Date.now()
  await tick()
  app.conversations.add(conversationId, { role: 'assistant', content: answer, source: 'agent' })
  const task = app.tasks.list(agentId).find((t: { conversationId: string }) => t.conversationId === conversationId)!
  followUpDone(app, conversationId, agentId, since, task.id)
  return { since, taskId: task.id }
}

test('one answer waiting per chat: a newer «terminó» stands for the unread ones before it, in that chat only', async () => {
  const { app, agent, c, replies } = await setup(true)
  const other = scheduledRoom(app, agent.id)
  const left: string[] = []
  const off = bus.subscribe((e: any) => {
    if (e.type === 'notification.read' && Array.isArray(e.ids)) left.push(...e.ids)
  })
  await later(app, agent.id, c.id, 'Primero: encontré tres maletas de cabina.')
  const [first] = replies()
  await later(app, agent.id, other.id, 'En el otro chat: reservé la mesa para las nueve.')
  // A helper's result in the same chat is another kind of answer: it has its own words and nothing replaces it.
  const helper = app.notifications.send({ agentId: agent.id, title: 'Otro: «comparar precios»', body: 'Hecho', kind: 'reply', conversationId: c.id })
  const last = await later(app, agent.id, c.id, 'Después: la mejor es la Alisios, a 54,90 €.')
  off()

  const waiting = replies().filter((n) => !n.read)
  assert.deepEqual(waiting.map((n) => n.body).sort(), ['Después: la mejor es la Alisios, a 54,90 €.', 'En el otro chat: reservé la mesa para las nueve.', 'Hecho'])
  const newest = waiting.find((n) => n.body.startsWith('Después'))!
  const old = app.notifications.get(first!.id)!
  assert.equal(old.read, true, 'the older one of this chat is no longer waiting')
  assert.equal(old.replacedBy, newest.id, 'and it points at the one that stands for it')
  assert.deepEqual(left, [first!.id], 'every device is told to drop it, and only it')
  assert.equal(app.notifications.get(helper.id)!.read, false)
  // The same follow-up heard twice replaces nothing and says nothing again.
  followUpDone(app, c.id, agent.id, last.since, last.taskId)
  assert.equal(replies().filter((n) => !n.read).length, 3)
})

test('an answer she already opened is left as it is: only unread ones are replaced', async () => {
  const { app, agent, c, replies } = await setup(true)
  await later(app, agent.id, c.id, 'Primero: encontré tres maletas de cabina.')
  const [first] = replies()
  app.notifications.markRead([first!.id])
  await later(app, agent.id, c.id, 'Después: la mejor es la Alisios, a 54,90 €.')
  assert.equal(app.notifications.get(first!.id)!.replacedBy ?? null, null)
  assert.equal(replies().filter((n) => !n.read).length, 1)
})

test('a line says how many answers stand behind it, and her next message in that chat resolves them all', async () => {
  const { app, agent, c, asks, replies } = await setup(true)
  const { todayView } = await import('../src/services/today.ts')
  await later(app, agent.id, c.id, 'Primero: encontré tres maletas de cabina.')
  await later(app, agent.id, c.id, 'Después: la mejor es la Alisios, a 54,90 €.')
  await later(app, agent.id, c.id, 'Y además: cabe en cabina en tu aerolínea.')
  // Three answers since she last looked, one notice: the page says so.
  assert.equal(answersWaiting(app.db, c.id), 3)
  const line = (await todayView(app)).notifications.find((n: any) => n.kind === 'reply') as any
  assert.equal(line.answers, 3)
  assert.equal(line.body, 'Y además: cabe en cabina en tu aerolínea.')
  const left: string[] = []
  const off = bus.subscribe((e: any) => {
    if (e.type === 'notification.read' && Array.isArray(e.ids)) left.push(...e.ids)
  })
  // She writes there again: nothing waits in that chat any more, on any device.
  await asks()
  off()
  assert.equal(replies().filter((n) => !n.read).length, 0)
  assert.deepEqual(left, [line.id])
  assert.equal(answersWaiting(app.db, c.id), 0)
  // The next answer starts a new count, and one alone says no number.
  await later(app, agent.id, c.id, 'Lo último: ya está comprada.')
  assert.equal(answersWaiting(app.db, c.id), 1)
  assert.equal(((await todayView(app)).notifications.find((n: any) => n.kind === 'reply') as any).answers, undefined)
})

test('writing in one chat leaves the answer that waits in another', async () => {
  const { app, agent, c, asks, replies } = await setup(true)
  const other = scheduledRoom(app, agent.id)
  await later(app, agent.id, other.id, 'En el otro chat: reservé la mesa para las nueve.')
  await asks()
  assert.equal(replies().filter((n) => !n.read).length, 1)
  assert.equal(replies()[0]!.conversationId, other.id)
  void c
})


test('a stopped run clears the waiting reply without a completion notice and the next answer still notifies', async () => {
  const { app, agent, c, asks, finish, replies, turn } = await setup()
  await asks()
  app.conversations.add(c.id, { role: 'assistant', source: 'stopped', content: 'Todavía estaba contando…' })
  bus.publish({ type: 'run.finished', agentId: agent.id, conversationId: c.id, runId: 'interrumpido', stopped: true })
  finish()
  assert.equal(replies().length, 0)
  await turn('El recuento de las muestras ya está completo.')
  assert.equal(replies().length, 1)
})

test('a completed scheduled job names its own room, with generic wording for protected titles', async () => {
  const { app, agent, c, replies } = await setup()
  const own = scheduledRoom(app, agent.id, 'Catálogo de cerámicas')
  await later(app, agent.id, own.id, 'El catálogo está listo.')
  assert.equal(replies()[0]?.title, 'Tarea terminada · Catálogo de cerámicas')
  assert.equal(replies()[0]?.conversationId, own.id)
  assert.equal(replies().some(n => n.conversationId === c.id), false)
  for (const protectedRoom of [scheduledRoom(app, agent.id, 'Cuenta ficticia usuario@example.invalid'), scheduledRoom(app, agent.id, 'Lista de pigmentos')]) {
    if (protectedRoom.title === 'Lista de pigmentos') app.conversations.update(protectedRoom.id, { tainted: true })
    await later(app, agent.id, protectedRoom.id, 'Detalle de prueba que sólo pertenece a la sala.')
    assert.equal(replies()[0]?.title, 'Tarea terminada')
    assert.equal(replies()[0]?.body, 'Tu respuesta está lista.')
  }
})

/** A model at work until its turn is cut. */
const working = (req: ChatRequest) => new Promise<never>((_resolve, reject) => req.signal?.addEventListener('abort', () => reject(req.signal!.reason), { once: true }))
const replies = (app: AppT) => app.notifications.list().filter((n) => n.kind === 'reply' && !n.read)

test('what she asked for goes on after a restart or a pause, and its end is told as if nothing had happened', async (t) => {
  const { app, agent, dir, idle } = await boot(t)
  const off = watchNotices(app)
  const chat = app.conversations.create(agent.id)
  const asks = async (from: AppT, text: string) => {
    model.reply = working
    const before = model.calls.length
    from.runtime.send(chat.id, { text, source: 'iphone' })
    await until(() => model.calls.length > before)
  }
  await asks(app, 'Busca un hotel en Lisboa y dime')
  app.db.setSetting('paused', true)
  app.runtime.stop(chat.id)
  await idle()
  assert.equal(replies(app).length, 0)
  model.reply = () => 'Encontré tres hoteles en Lisboa, cerca del río.'
  app.db.setSetting('paused', false)
  app.runtime.resumeHeld()
  app.activity.add(null, 'pause', 'Faro volvió a trabajar', { paused: false })
  await idle()
  assert.deepEqual(replies(app).map((n) => n.body), ['Encontré tres hoteles en Lisboa, cerca del río.'])

  await asks(app, 'Ahora uno en Oporto')
  await app.stop()
  off()
  const again = new App({ dataDir: dir })
  const offAgain = watchNotices(again)
  t.after(async () => (offAgain(), await again.stop()))
  model.reply = () => 'En Oporto queda uno libre junto al puente.'
  again.recoverCut()
  await until(() => !again.runtime.isRunning(chat.id))
  assert.deepEqual(replies(again).map((n) => [n.title, n.body]), [[`${agent.name} terminó`, 'En Oporto queda uno libre junto al puente.']])
})

test('work that waits for a word of hers says so wherever she is: cut in the middle of a step, or failed', async (t) => {
  const { app, agent, dir, idle } = await boot(t)
  const off = watchNotices(app)
  const chat = app.conversations.create(agent.id), secret = app.conversations.create(agent.id, 'chat', '', true)
  model.reply = () => Promise.reject(new Error('El servicio no responde'))
  for (const c of [chat, secret]) app.runtime.send(c.id, { text: 'Rellena el formulario del taller', source: 'iphone' })
  await idle()
  const failed = replies(app)
  assert.deepEqual(failed.map((n) => n.title), Array(2).fill(`${agent.name} se quedó a medias`))
  assert.equal(failed.find((n) => n.conversationId === secret.id)!.body, 'Escríbeme en el chat y lo retomo.')
  assert.ok(app.conversations.messages(chat.id).at(-1)!.content.startsWith(failed.find((n) => n.conversationId === chat.id)!.body.replace('…', '')))

  const tool = coreTools.find((x) => x.name === 'notify_user')!
  const original = { describe: tool.describe, run: tool.run }
  t.after(() => void Object.assign(tool, original))
  let acting = false
  Object.assign(tool, {
    describe: () => ({ tool: 'notify_user', category: 'notify', tier: 1, title: 'Enviar el formulario', details: {} }),
    run: (_args: unknown, ctx: any) => new Promise((_resolve, reject) => (acting = true, ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true }))),
  })
  model.reply = () => ({ calls: [{ name: 'notify_user', args: { title: 'x', body: 'y' } }] })
  app.runtime.send(chat.id, { text: 'Inténtalo otra vez', source: 'iphone' })
  assert.equal(replies(app).filter((n) => n.conversationId === chat.id).length, 0, 'writing there resolves the one before')
  await until(() => acting)
  await app.stop()
  off()
  for (const _ of [1, 2]) {
    const again = new App({ dataDir: dir })
    const offAgain = watchNotices(again)
    again.recoverCut()
    await until(() => !again.runtime.isRunning(chat.id))
    assert.deepEqual(replies(again).filter((n) => n.conversationId === chat.id).map((n) => [n.title, n.body]), [[`${agent.name} se quedó a medias`, 'Se interrumpió: Faro se cerró mientras trabajaba en esto.']], 'once, however many times it starts')
    offAgain()
    await again.stop()
  }
})
