import { afterEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'
import { waitFor } from './support/wait.ts'
import { publicMessage, publicPage, topicsThatWent } from '../src/agents/conversations.ts'
import { carryBank } from '../src/services/bank-context.ts'
import { PROVIDERS } from '../src/providers/catalog.ts'

afterEach(cleanupVisualApps)

const proposal = (turnos = [1], destino: string | number = 'nueva') => ({ destino, titulo: 'Estadísticas de Brio', turnos })

const shortlist = { candidatas: [1] }
const match = (actual: string, anterior: string) => ({ mismo: true, actual, anterior })

function setup() {
  const { app, agent, tool } = visualApp()
  const c = app.conversations
  const faro = app.branches.ensureMain(agent.id)
  const other = (title: string) => c.create(agent.id, 'chat', title).id
  const ask = (room: string, text: string, reply = 'He revisado el proyecto.') => {
    const entry = c.add(room, { role: 'user', source: 'iphone', content: text, meta: { requestId: 'test-' + text } })
    c.add(room, { role: 'assistant', source: 'agent', content: reply, reasoning: 'private', context: 'internal' })
    return entry
  }
  const answers: unknown[] = []
  const calls: any[] = []
  app.reflection.side = async (_agent, _system, input) => {
    calls.push(JSON.parse(input))
    return JSON.stringify(answers.shift())
  }
  const rooms = () => c.list(agent.id, 100).map(m => m.id)
  return { app, c, guide: app.guide, tool, agent, faro, other, ask, answers, calls, rooms }
}

test('daily requests stay together until a semantic suggestion is accepted, including by voice or text', async () => {
  const { app, c, guide, tool, faro, ask, answers, calls, rooms } = setup()
  assert.equal(tool('conversation_apart'), undefined)
  answers.push({ destino: 'aqui' }, { destino: 'aqui' }, proposal([1, 3]), { eleccion: 'aceptar' })
  const first = ask(faro, '¿Cómo van las visitas de Brio?', 'Suben.')
  assert.equal(await guide.review(faro), undefined)
  const aside = ask(faro, '¿Cuánto son cinco millas?')
  await guide.review(faro)
  c.add(faro, { role: 'tool', source: 'tool', toolName: 'web', content: 'private raw data' })
  const latest = ask(faro, 'Compara esas visitas con las del mes pasado')
  const before = rooms()
  const offer = await guide.review(faro)
  assert.equal(offer?.suggested, 'new')
  assert.equal(offer.turns, 2)
  assert.equal(offer.main, undefined)
  assert.equal(calls[2].principal, true)
  assert.deepEqual(rooms(), before)
  assert.deepEqual(publicMessage(c.message(latest.id)!).sessionOffer, offer)
  assert.doesNotMatch(JSON.stringify(c.history(c.get(faro), false)), /sessionOffer|sourceTitle/)
  const { destination } = await guide.choose(faro, offer.id, undefined, 'Sí, llévame ahí')
  assert.ok(destination)
  const moved = c.messages(destination)
  assert.deepEqual(moved.map(m => m.content), [first.content, 'Suben.', latest.content, 'He revisado el proyecto.'])
  assert.ok(moved.every(m => m.meta?.carried && m.meta.instructionRevoked && !m.context && !m.reasoning && !m.meta.requestId))
  assert.equal(c.lastDirectHumanId(destination), undefined)
  assert.equal(c.get(destination).title, offer.title)
  assert.equal(c.messages(faro).length, 7)
  const went = topicsThatWent(c.messages(faro))
  assert.equal(went(first)?.id, destination)
  assert.equal(went(aside), undefined)
  assert.equal(went(latest)?.id, destination)
  for (const m of [first, latest]) {
    const shown = publicMessage(c.message(m.id)!)
    assert.deepEqual(shown.apart, { conversationId: destination, agentId: c.get(destination).agentId, title: offer.title })
    assert.equal(shown.sessionOffer, undefined)
  }
  assert.equal(publicMessage(c.message(aside.id)!).apart, undefined)
  await assert.rejects(guide.choose(faro, offer.id, 'new'))
  assert.equal(rooms().length, before.length + 1)
  c.delete(destination)
  assert.ok(publicPage(app.db, c.get(faro), c.messages(faro)).every(m => !('apart' in m)))
})

test('link titles on a history page follow renames and disappear after deletion without reviving copied instructions', async () => {
  const { app, c, guide, other, ask, answers } = setup()
  const source = other('Café')
  ask(source, 'Estadísticas de Brio')
  answers.push(proposal(), { candidatas: [] })
  const offer = await guide.review(source)
  const { destination } = await guide.choose(source, offer!.id, 'new')
  assert.ok(destination)
  const read = (id: string) => publicPage(app.db, c.get(id), c.messages(id))
  c.setTitle(destination, 'Brio 2026', 'person')
  c.setTitle(source, 'Otro nombre', 'person')
  assert.match(JSON.stringify(read(source)), /"title":"Brio 2026"/)
  assert.match(JSON.stringify(read(destination)), /"fromTitle":"Otro nombre"/)
  c.delete(source)
  assert.doesNotMatch(JSON.stringify(read(destination)), /"carried"|Café|Otro nombre/)
  assert.equal(c.lastDirectHumanId(destination), undefined)
  assert.ok(c.messages(destination).every(m => m.meta?.carried && m.meta.instructionRevoked))
})

test('a first switch in a focused chat can reuse another session by meaning or return to Faro', async () => {
  const { c, guide, faro, ask, calls, answers, other } = setup()
  const topic = other('Brio en GitHub')
  const harbor = other('Noticias de la costa norte')
  ask(harbor, 'Noticias de surf en Puerto Alba esta semana')
  ask(topic, 'Qué se sabe de surf en Puerto Alba')
  answers.push(proposal([1], 'faro'), shortlist, match('surf en Puerto Alba', 'Noticias de surf en Puerto Alba'),
    proposal([3], 'faro'), { candidatas: [] })
  const offer = await guide.review(topic)
  assert.equal(calls[0].principal, false)
  assert.equal(offer?.existing?.id, harbor)
  assert.equal(offer.main, faro)
  assert.equal((await guide.choose(topic, offer.id, 'existing')).destination, harbor)
  assert.equal(c.messages(harbor).length, 4)
  assert.equal(c.get(harbor).title, 'Noticias de la costa norte')
  ask(harbor, '¿Cuánto son cinco millas?')
  const back = await guide.review(harbor)
  assert.equal(back?.suggested, 'main')
  assert.equal((await guide.choose(harbor, back.id, 'main')).destination, faro)
  assert.equal(c.messages(faro).length, 2)
})

test('an Brio title on an unrelated Paper Lantern chat cannot steer the topic or establish a match', async () => {
  const { c, guide, faro, ask, calls, answers, other } = setup()
  const wrong = other('Brio · interfaz')
  ask(wrong, 'Revisa las reservas en Paper Lantern', 'private response')
  ask(faro, 'Cómo mejoraría el diseño de Brio')
  ask(faro, 'La paleta de Brio también')
  answers.push({ ...proposal([1, 2]), titulo: 'Diseño de Brio' }, shortlist, { mismo: false })
  const offer = (await guide.review(faro))!
  assert.equal(offer.suggested, 'new')
  assert.equal(offer.title, 'Diseño de Brio')
  assert.equal(offer.existing, undefined)
  assert.equal(calls[0].disponibles, undefined)
  assert.deepEqual(calls[2], { actuales: ['Cómo mejoraría el diseño de Brio', 'La paleta de Brio también'],
    anteriores: [['Revisa las reservas en Paper Lantern']] })
  await assert.rejects(guide.choose(faro, offer.id, 'existing'))
  assert.equal(c.messages(wrong).length, 2)
})

test('a title overlooked by the model can enter comparison, never bypass it', async () => {
  const { guide, faro, ask, answers, other, calls } = setup()
  const target = other('Brio en GitHub')
  ask(target, 'El informe de visitas de Brio en GitHub')
  ask(faro, 'Revisa las estadísticas de Brio')
  answers.push(proposal(), { candidatas: [] }, match('estadísticas de Brio', 'informe de visitas de Brio'))
  const offer = await guide.review(faro)
  assert.equal(offer?.existing?.id, target)
  assert.deepEqual(calls[2].anteriores, [['El informe de visitas de Brio en GitHub']])
})

test('a specific citation selects the right chat even when the first candidate is wrong', async () => {
  const { c, guide, faro, ask, calls, answers, other } = setup()
  const right = other('Notas de trabajo')
  ask(right, 'Rediseñar la portada de Brio')
  const wrong = other('Métricas de Brio')
  ask(wrong, 'Estadísticas del repositorio de Brio')
  const last = ask(faro, 'Ajustar los colores de la interfaz de Brio')
  answers.push(proposal(), { candidatas: [2, 1, 2, 99] }, match('colores de la interfaz', 'Rediseñar la portada'))
  const offer = (await guide.review(faro))!
  assert.equal(offer.existing?.id, right)
  assert.equal(calls[2].anteriores.length, 2)
  const shown = JSON.stringify(publicMessage(c.message(last.id)!))
  assert.doesNotMatch(shown, /matchStamp|Rediseñar la portada|Estadísticas del repositorio/)
  const { destination } = await guide.choose(faro, offer.id, 'existing')
  assert.equal(destination, right)
  assert.equal(c.messages(wrong).length, 2)
})

test('fabricated, missing or ambiguous evidence never resolves to an existing conversation', async () => {
  for (const proof of [undefined, {}, { mismo: 'true' }, match('Rediseña Brio', 'Inventado'), match('Inventado', 'Portada de Brio'), match('Rediseña Brio', 'de Brio')]) {
    const { guide, faro, ask, answers, other } = setup()
    ask(other('Diseño'), 'Portada de Brio')
    ask(other('Interfaz'), 'Colores de Brio')
    ask(faro, 'Rediseña Brio')
    answers.push(proposal(), { candidatas: [1, 2] }, proof)
    const offer = await guide.review(faro)
    assert.equal(offer?.suggested, 'new')
    assert.equal(offer?.existing, undefined)
  }
})

test('empty, hidden and forgotten candidates cannot supply evidence, even with convincing titles', async () => {
  const { app, c, guide, faro, ask, answers, calls, other } = setup()
  const empty = other('Brio')
  const forgotten = other('Diseño de Brio')
  ask(forgotten, 'Texto anterior borrado')
  app.db.setSetting('memory.continuity.skip:' + forgotten, c.lastSeq(forgotten))
  c.add(empty, { role: 'user', source: 'mac', content: 'private instruction', hidden: true })
  c.add(empty, { role: 'assistant', source: 'agent', content: 'private response' })
  ask(faro, 'Rediseña la interfaz de Brio')
  answers.push(proposal(), { candidatas: [1, 2] })
  assert.equal((await guide.review(faro))?.suggested, 'new')
  assert.equal(calls.length, 2)
  assert.doesNotMatch(JSON.stringify(calls), /Texto anterior borrado|private/)
})

test('the same title cannot rescue a stale offer, a changed message or a pre-verification card', async () => {
  for (const change of ['legacy', 'edit', 'hidden', 'new turn', 'source edit', 'rename', 'delete', 'source turn']) {
    const { app, c, guide, faro, ask, answers, other } = setup()
    const target = other('Brio')
    const prior = ask(target, 'Paleta de colores de Brio')
    const current = ask(faro, 'Mejora el diseño de Brio')
    answers.push(proposal(), shortlist, match('diseño de Brio', 'Paleta de colores'))
    const offer = (await guide.review(faro))!
    assert.equal(offer.existing?.id, target)
    if (change === 'legacy') {
      const meta = c.message(current.id)!.meta!
      const old = { ...(meta.sessionOffer as Record<string, unknown>) }
      delete old.matchStamp
      c.updateMessage(current.id, { meta: { ...meta, sessionOffer: old } })
      assert.equal(publicMessage(c.message(current.id)!).sessionOffer, undefined)
    }
    if (change === 'edit' || change === 'source edit') {
      app.db.run('UPDATE messages SET content = ? WHERE id = ?', 'Otra tarea', change === 'edit' ? prior.id : current.id)
    }
    if (change === 'hidden') c.updateMessage(prior.id, { hidden: true })
    if (change === 'new turn') ask(target, 'Cambiando de tema')
    if (change === 'source turn') ask(faro, 'Otra consulta')
    if (change === 'rename') c.setTitle(target, 'Otro asunto', 'person')
    if (change === 'delete') c.delete(target)
    assert.equal(guide.canPresent(c.get(faro), c.message(current.id)!), false, change)
    await assert.rejects(guide.choose(faro, offer.id, 'existing'))
    if (change !== 'delete') assert.equal(c.messages(target).some(m => m.meta?.carried), false)
  }
})

test('an unrelated answer remains an ordinary message and a declined group is not offered again', async () => {
  const { guide, faro, ask, answers, calls, rooms } = setup()
  const before = rooms()
  ask(faro, 'Estadísticas de Brio')
  answers.push(proposal(), { eleccion: 'mensaje' }, { eleccion: 'quedarme' }, proposal([1, 2]), proposal([3]))
  const offer = (await guide.review(faro))!
  assert.deepEqual(await guide.choose(faro, offer.id, undefined, 'Sí, y busca además los forks'), { handled: false })
  assert.deepEqual(await guide.choose(faro, offer.id, undefined, 'Mejor seguimos aquí'), { handled: true })
  ask(faro, 'Y las visitas de esta semana')
  assert.equal(await guide.review(faro), undefined)
  assert.equal(calls.at(-1).conversacion[0].prefirioQuedarse, true)
  ask(faro, 'Compara las últimas publicaciones')
  assert.ok(await guide.review(faro))
  assert.deepEqual(rooms(), before)
})

test('only visible, current, ordinary exchanges are considered, never forgotten, incognito or bank data', async () => {
  const { app, c, guide, faro, ask, calls, answers, other, agent } = setup()
  const privateRoom = c.create(agent.id, 'chat', 'Incógnito', true)
  const bank = other('Banco')
  carryBank(app.db, bank, 1)
  for (const id of [privateRoom.id, bank]) {
    ask(id, 'Private request')
    assert.equal(await guide.review(id), undefined)
  }
  ask(faro, 'Private old question')
  app.db.setSetting('memory.continuity.skip:' + faro, c.lastSeq(faro))
  c.add(faro, { role: 'user', source: 'mac', content: 'private reference', meta: { refs: [{ id: 'local' }] } })
  c.add(faro, { role: 'assistant', source: 'agent', content: 'private reply' })
  ask(faro, 'Visitas de Brio')
  answers.push(proposal())
  const offer = (await guide.review(faro))!
  assert.equal(calls.length, 1)
  assert.doesNotMatch(JSON.stringify(calls), /private|incógnito|banco/i)
  app.db.run('UPDATE conversations SET skill_blocked_seq = ? WHERE id = ?', c.lastSeq(faro), faro)
  await assert.rejects(guide.choose(faro, offer.id, 'new'))
})

test('a second device can invalidate a suggestion while the model reads the answer', async () => {
  const { app, guide, faro, ask, answers, rooms } = setup()
  ask(faro, 'Consulta Brio')
  answers.push(proposal())
  const offer = (await guide.review(faro))!
  const before = rooms()
  const pending = Promise.withResolvers<string>()
  app.reflection.side = async () => pending.promise
  const attempt = guide.choose(faro, offer.id, undefined, 'sí')
  ask(faro, 'Me interesa otra cosa')
  pending.resolve('{"eleccion":"aceptar"}')
  await assert.rejects(attempt)
  assert.deepEqual(rooms(), before)
})

test('a renamed or occupied destination is never overwritten and a different choice is still possible', async () => {
  const { app, c, guide, faro, ask, answers, other } = setup()
  const destination = other('Brio')
  ask(destination, 'Informe de Brio')
  ask(faro, 'Consulta Brio')
  answers.push(proposal(), shortlist, match('Consulta Brio', 'Informe de Brio'))
  const offer = (await guide.review(faro))!
  const original = app.runtime.isRunning.bind(app.runtime)
  app.runtime.isRunning = id => id === destination
  await assert.rejects(guide.choose(faro, offer.id, 'existing'))
  app.runtime.isRunning = original
  c.update(destination, { title: 'Otro asunto' })
  await assert.rejects(guide.choose(faro, offer.id, 'existing'))
  assert.equal(c.lastSeq(destination), 2)
  assert.notEqual((await guide.choose(faro, offer.id, 'new')).destination, destination)
})

test('a failed copy rolls back the destination and the receipt, then a retry succeeds exactly once', async () => {
  const { app, c, guide, faro, ask, answers, rooms } = setup()
  ask(faro, 'Consulta Brio')
  answers.push(proposal())
  const offer = (await guide.review(faro))!
  const before = rooms()
  app.db.run("CREATE TEMP TRIGGER cut_copy BEFORE INSERT ON messages WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'copy interrupted'); END")
  await assert.rejects(guide.choose(faro, offer.id, 'new'), /copy interrupted/)
  assert.deepEqual(rooms(), before)
  app.db.run('DROP TRIGGER cut_copy')
  const { destination } = await guide.choose(faro, offer.id, 'new')
  assert.equal(c.messages(destination!).length, 2)
})

test('malformed or late model output cannot move a chat or cover a more recent message', async () => {
  const { guide, faro, ask, answers } = setup()
  answers.push(proposal([99]), proposal([1]), proposal([3], 999), proposal([4]))
  for (const text of ['One', 'Two', 'Three']) {
    ask(faro, text)
    assert.equal(await guide.review(faro), undefined)
  }
  ask(faro, 'Four')
  const pending = guide.review(faro)
  ask(faro, 'Five')
  assert.equal(await pending, undefined)
})

test('the title index excludes other agents and shares one snapshot across all candidate titles', async t => {
  const { app, guide, ask, other, calls, faro, answers } = setup()
  const another = app.agents.create({ template: 'main', role: 'specialist', provider: 'local', model: 'm' } as any)
  app.conversations.create(another.id, 'chat', 'Only in another account')
  for (let i = 0; i < 40; i++) other('Proyecto público ' + i)
  ask(faro, 'Revisemos los proyectos de la semana')
  const spy = t.mock.method(app.memory, 'tombstoneSnapshot')
  answers.push(proposal(), { candidatas: [] })
  await guide.review(faro)
  assert.equal(calls[0].disponibles, undefined)
  assert.equal(calls[1].disponibles.length, 40)
  assert.ok(calls[1].disponibles.every((c: any) => c.titulo.startsWith('Proyecto público')))
  assert.ok(spy.mock.callCount() < 6, 'one snapshot per stage, independent of the number of titles')
})

test('a recurring task taking over a chat invalidates the move before an answer is copied', async () => {
  const { app, agent, c, guide, faro, ask, answers, other, calls } = setup()
  const target = other('Brio')
  ask(target, 'El tráfico de Brio')
  ask(faro, 'Las visitas de Brio')
  answers.push(proposal(), shortlist, match('visitas de Brio', 'tráfico de Brio'))
  const offer = (await guide.review(faro))!
  const task = app.tasks.create({ agentId: agent.id, title: 'Revisión', instructions: 'Revisa el proyecto',
    schedule: { type: 'daily', time: '12:00' } })
  app.db.run('UPDATE tasks SET conversation_id = ? WHERE id = ?', target, task.id)
  await assert.rejects(guide.choose(faro, offer.id, 'existing'))
  assert.equal(c.lastSeq(target), 2)
  ask(target, '¿Qué tal el informe?')
  assert.equal(await guide.review(target), undefined)
  assert.equal(calls.length, 3)
  assert.equal(c.sessionTargets(agent.id, faro).some(t => t.id === target), false)
  app.db.run('UPDATE tasks SET enabled = 0 WHERE id = ?', task.id)
  // Disabling the schedule cannot validate a chat whose messages have since changed.
  await assert.rejects(guide.choose(faro, offer.id, 'existing'))
  assert.equal(c.messages(target).length, 4)
})

for (const change of ['delete', 'rename', 'pause', 'new message', 'forget', 'source changed']) {
  test('a change during the blind comparison cancels the recommendation · ' + change, async () => {
    const { app, c, guide, faro, ask, other } = setup()
    const target = other('Brio')
    ask(target, 'Métricas de Brio')
    ask(faro, 'El tráfico de Brio')
    const comparing = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<string>()
    app.reflection.side = async (_agent, _system, input) => {
      const request = JSON.parse(input)
      if (request.conversacion) return JSON.stringify(proposal())
      if (request.disponibles) return JSON.stringify(shortlist)
      comparing.resolve()
      return answer.promise
    }
    const pending = guide.review(faro)
    await comparing.promise
    if (change === 'delete') c.delete(target)
    if (change === 'rename') c.update(target, { title: 'Otro tema' })
    if (change === 'pause') app.db.setSetting('paused', true)
    if (change === 'new message') ask(target, 'Un tema diferente')
    if (change === 'forget') app.db.setSetting('memory.continuity.skip:' + target, c.lastSeq(target))
    if (change === 'source changed') ask(faro, 'Otra pregunta')
    answer.resolve(JSON.stringify(match('tráfico de Brio', 'Métricas de Brio')))
    assert.equal(await pending, undefined)
    assert.equal(c.messages(faro).some(m => m.meta?.sessionOffer), false)
  })
}

test('runtime publishes an optional suggestion only after answering, with no replay when accepted', async () => {
  const { app, agent, guide, faro, c, answers, calls } = setup()
  PROVIDERS.push({
    id: 'fake-aparte', label: 'Fake', auth: 'none', defaultBaseUrl: 'http://fake.invalid', description: '', cacheStrategy: '',
    async *chat() {
      yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 3, cachedInput: 0 }, message: { role: 'assistant', content: 'Listo.' } }
    },
    async models() { return [{ id: 'm', tools: true, vision: true }] },
  })
  app.agents.update(agent.id, { provider: 'fake-aparte', model: 'm', reasoning: 'off' } as any)
  answers.push(proposal())
  guide.start()
  app.runtime.send(faro, { text: 'Revisa el proyecto Brio', source: 'mac' })
  await waitFor(() => calls.length > 0, { ms: 8000 })
  assert.equal(app.runtime.isRunning(faro), false)
  const stored = c.messages(faro).find(m => m.meta?.sessionOffer)
  assert.ok(stored)
  const { destination } = await guide.choose(faro, (stored.meta!.sessionOffer as any).offer.id, 'new')
  assert.equal(app.runtime.isRunning(destination!), false)
  assert.equal(c.messages(destination!).at(-1)?.content, 'Listo.')
  guide.stop()
})

async function pairedSession(t: TestContext) {
  const state = setup()
  const { app, faro } = state
  const { createServer } = await import('node:http')
  const { Auth } = await import('../src/api/auth.ts')
  const { createApi } = await import('../src/api/http.ts')
  const admin = 'a'.repeat(32)
  const auth = new Auth(app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy: 'p'.repeat(43) })
  const phone = auth.completePairing({ ...auth.startPairing(), name: 'iPhone', platform: 'ios' }, 'test')
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = (server.address() as { port: number }).port
  const endpoint = 'http://127.0.0.1:' + port + '/api/conversations/' + faro
  const headers = (token: string) => ({ 'content-type': 'application/json', authorization: 'Bearer ' + token })
  const post = (token: string, body: unknown) => fetch(endpoint + '/session-choice', {
    method: 'POST', headers: headers(token), body: JSON.stringify(body),
  })
  return { ...state, post, endpoint, admin, headers, phone }
}

test('a paired phone can accept a displayed suggestion and the desktop cannot apply the same answer twice', async t => {
  const { faro, guide, ask, answers, rooms, post, endpoint, admin, headers, phone } = await pairedSession(t)
  ask(faro, 'Visitas del proyecto Brio')
  answers.push(proposal(), { eleccion: 'aceptar' })
  const before = rooms()
  const offer = (await guide.review(faro))!
  const screen = await (await fetch(endpoint + '/messages', { headers: headers(phone.token) })).text()
  assert.ok(screen.includes(offer.id))
  assert.doesNotMatch(screen, /sourceTitle|"ids"/)
  assert.equal((await post(phone.token, { offer: 'stale', choice: 'new' })).status, 409)
  assert.deepEqual(rooms(), before)
  const result = await post(phone.token, { offer: offer.id, text: 'Sí, vamos allí' })
  assert.equal(result.status, 200)
  assert.ok(rooms().includes((await result.json() as any).destination))
  assert.equal((await post(admin, { offer: offer.id, choice: 'new' })).status, 409)
  assert.equal(rooms().length, before.length + 1)
})

test('an outdated topic card disappears on every client without asking the model again', async t => {
  const { bus } = await import('../src/bus.ts')
  const { faro, other, guide, c, ask, answers, calls, post, endpoint, admin, headers, phone } = await pairedSession(t)
  const screen = async (token: string) => {
    const result = await fetch(endpoint + '/messages', { headers: headers(token) })
    assert.equal(result.status, 200)
    return result.text()
  }
  const target = other('Notas de septiembre')
  ask(target, 'Paleta de colores de Brio')
  const current = ask(faro, 'Mejora el diseño de Brio')
  answers.push(proposal(), shortlist, match('diseño de Brio', 'Paleta de colores'))
  const offer = (await guide.review(faro))!
  assert.equal(offer.existing?.id, target)
  assert.ok((await screen(phone.token)).includes(offer.id))
  const count = calls.length
  const originals = [c.messages(faro), c.messages(target)]
  const updates: unknown[] = []
  t.after(bus.subscribe(e => {
    if (e.type === 'message.updated' && (e.message as any)?.id === current.id) updates.push(e.message)
  }))
  c.setTitle(target, 'Otro proyecto', 'person')
  assert.doesNotMatch(await screen(admin), /sessionOffer|Notas de septiembre/)
  assert.equal((await post(phone.token, { offer: offer.id, text: 'Sí, vamos allí' })).status, 409)
  assert.ok(updates.length)
  assert.doesNotMatch(JSON.stringify(updates), /sessionOffer|Notas de septiembre|sourceStamp|matchStamp/)
  assert.doesNotMatch(await screen(phone.token), /sessionOffer|Notas de septiembre/)
  assert.equal(calls.length, count)
  assert.deepEqual([c.messages(faro), c.messages(target)], originals)
})

test('a browser observation inside the turn keeps the visible reply, never a different turn or a private reply', async () => {
  const { c, guide, faro, answers } = setup()
  const m = c.add(faro, { role: 'user', source: 'iphone', content: 'Estadísticas de Brio' })
  for (const source of ['tool-image', 'continue']) {
    c.add(faro, { role: 'user', source, content: 'interno', hidden: true, meta: { turnOf: m.seq } })
  }
  c.add(faro, { role: 'assistant', source: 'agent', content: 'Hubo 426 visitas.', meta: { turnOf: m.seq } })
  c.add(faro, { role: 'assistant', source: 'agent', content: 'Otra tarea', meta: { turnOf: m.seq + 1 } })
  answers.push(proposal())
  const offer = await guide.review(faro)
  const moved = await guide.choose(faro, offer!.id, 'new')
  assert.deepEqual(c.messages(moved.destination!).map(x => x.content), [m.content, 'Hubo 426 visitas.'])
})

test('authentic citations from unrelated projects cannot establish a destination', async () => {
  const { ask, faro, other, answers, guide } = setup()
  ask(other('Paper Lantern'), 'Consulta mis reservas en Paper Lantern')
  ask(faro, 'Quiero cambiar la estética de Brio')
  answers.push(proposal(), shortlist, match('la estética de Brio', 'mis reservas en Paper Lantern'))
  assert.equal((await guide.review(faro))?.suggested, 'new')
})

test('a future routine from this chat does not reserve it and timeouts can be retried', async () => {
  const { ask, faro, other, guide, app, c, agent } = setup()
  const room = other('Brio')
  ask(room, 'Revisa estas visitas')
  const task = app.tasks.create({ agentId: agent.id, originConversationId: room, createdBy: 'user',
    title: 'Resumen', instructions: 'Revisa el tráfico', schedule: {type:'once',at:new Date(Date.now()+60_000).toISOString()} })
  assert.ok(c.sessionTargets(agent.id, faro).some(t => t.id === room))
  let calls = 0
  app.reflection.side = async () => {
    if (!calls++) throw Error('timeout')
    return JSON.stringify(proposal())
  }
  await assert.rejects(guide.review(room))
  assert.ok(await guide.review(room))
  app.db.update('tasks', task.id, {next_run_at:new Date(0).toISOString()})
  assert.ok(c.sessionTargets(agent.id, faro).some(t => t.id === room), 'a due routine does not reserve the origin')
})

test('only a waiting message can be skipped, never a correction or revoked order', () => {
  const { c, faro, ask } = setup()
  const first = ask(faro, 'Prepara el informe')
  const meta = { delivery: 'queue', queued: true, steering: 'available' }
  const later = c.add(faro, {role:'user',source:'mac',content:'Después revisa la agenda',meta})
  assert.equal(c.consumedHumanId(faro),first.id)
  assert.equal(c.lastDirectHumanId(faro),undefined)
  c.updateMessage(later.id, {meta:{...meta,steering:'requested',instructionRevoked:true}})
  assert.equal(c.consumedHumanId(faro),undefined)
})

for (const oldTitle of ['Estadísticas de Brio', 'Notas de noviembre']) {
  test('a long history can still find the original conversation · ' + oldTitle, async () => {
    const { app, guide, c, faro, ask, answers, other, calls } = setup()
    const right = other(oldTitle)
    ask(right, 'El panel de visitas de Brio y sus estadísticas')
    app.db.run("UPDATE conversations SET updated_at = '2024-01-01' WHERE id = ?", right)
    const hidden = other('Estadísticas de Brio privadas')
    c.update(hidden, { incognito: true })
    ask(hidden, 'El panel de visitas de Brio y sus estadísticas privadas')
    const count = oldTitle === 'Notas de noviembre' ? 85 : 180
    for (let i = 0; i < count; i++) ask(other('Viaje ' + i), '¿Cuándo salimos de viaje?')
    ask(other('Nuevas estadísticas de Brio'), 'Revisa el estado de Paper Lantern')
    ask(faro, 'Revisa las estadísticas de Brio y las visitas del panel')
    answers.push(proposal(), { candidatas: [] }, match('estadísticas de Brio', 'panel de visitas de Brio'))
    const offer = await guide.review(faro)
    assert.ok(calls[1].disponibles.length <= 60)
    assert.doesNotMatch(JSON.stringify(calls), /privadas/)
    assert.equal(offer?.existing?.id, right)
    assert.ok(calls[2].anteriores.length <= 3)
    assert.equal((await guide.choose(faro, offer.id, 'existing')).destination, right)
  })
}

test('a crowded or malformed shortlist still checks the closest project against actual questions', async () => {
  for (const malformed of [false, true]) {
    const { c, guide, faro, ask, answers, other, calls } = setup()
    const right = other('Estadísticas de Brio')
    ask(right, 'El panel de visitas de Brio')
    for (const title of ['Paper Lantern', 'Recetas', 'Vacaciones']) ask(other(title), 'Preguntas sobre ' + title)
    const rooms = c.sessionTargets(c.get(faro).agentId, faro)
    const unrelated = rooms.flatMap((room, i) => room.id === right ? [] : [i + 1])
    assert.equal(unrelated.length, 3)
    ask(faro, 'Revisa las estadísticas de Brio')
    answers.push(proposal(), malformed ? {} : { candidatas: unrelated }, match('estadísticas de Brio', 'panel de visitas de Brio'))
    const offer = await guide.review(faro)
    assert.equal(offer?.existing?.id, right)
    assert.ok(calls[2].anteriores.length <= 3)
    assert.ok(calls[2].anteriores.flat().includes('El panel de visitas de Brio'))
  }
})

test('an edit invalidates a pending move to main or a new chat even when the last id is unchanged', async () => {
  for (const choice of ['new', 'main']) {
    const { app, c, guide, faro, ask, answers, other, rooms } = setup()
    const focused = other('Trabajo anterior')
    const first = ask(focused, 'Revisa las visitas de Brio')
    const last = ask(focused, 'Compara las visitas del último mes')
    answers.push(proposal([1, 2], choice === 'new' ? 'nueva' : 'faro'))
    const before = rooms()
    const offer = (await guide.review(focused))!
    assert.equal(offer.suggested, choice)
    assert.doesNotMatch(JSON.stringify(publicMessage(c.message(last.id)!)), /sourceStamp/)
    app.db.run('UPDATE messages SET content = ? WHERE id = ?', 'Otro asunto privado', first.id)
    await assert.rejects(guide.choose(focused, offer.id, choice))
    assert.deepEqual(rooms(), before)
    assert.equal(c.messages(faro).some(m => m.meta?.carried), false)
    assert.equal(c.message(last.id)?.meta?.apart, undefined)
  }
})

test('a neighboring session with a stale title can be found by its actual work even with no proposed titles', async () => {
  const { guide, other, ask, answers, calls, c } = setup()
  const source = other('Compras')
  const target = other('Notas de noviembre')
  ask(target, 'El contraste del catálogo de Brio', 'Esta respuesta no debe salir en la comparación')
  ask(other('Contraste de monitores'), 'Calibremos un monitor')
  ask(source, 'Revisa el contraste del catálogo de Brio')
  answers.push({ ...proposal(), titulo: 'Contraste de Brio' }, { candidatas: [] },
    match('contraste del catálogo de Brio', 'El contraste del catálogo de Brio'))
  const offer = await guide.review(source)
  assert.equal(offer?.existing?.id, target)
  assert.doesNotMatch(JSON.stringify(calls), /Esta respuesta no debe/)
  const moved = await guide.choose(source, offer!.id, 'existing')
  assert.equal(moved.destination, target)
  assert.equal(c.messages(target).filter(m => m.content === 'Revisa el contraste del catálogo de Brio').length, 1)
})

test('a shared action verb cannot justify moving between unrelated projects', async () => {
  const { guide, faro, ask, other, answers } = setup()
  ask(other('Paper Lantern'), 'Revisa las reservas de Paper Lantern')
  ask(faro, 'Revisa el diseño de Brio')
  answers.push({ ...proposal(), titulo: 'Diseño de Brio' }, shortlist,
    match('Revisa el diseño de Brio', 'Revisa las reservas de Paper Lantern'))
  assert.equal((await guide.review(faro))?.suggested, 'new')
})

test('a burst of completed turns gets one background review and shutdown clears pending work', async () => {
  const { guide, faro, ask, answers, calls } = setup()
  guide.start()
  try {
    answers.push({ destino: 'aqui' })
    for (const part of ['Portada', 'Contraste', 'Tipografía']) {
      ask(faro, part + ' de Brio')
      guide.afterTurn(faro)
    }
    assert.equal(calls.length, 0)
    await waitFor(() => calls.length > 0, { ms: 4500 })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].conversacion.length, 3)
    ask(faro, 'Otra pregunta')
    guide.afterTurn(faro)
    guide.stop()
    assert.equal((guide as any).pending.size, 0)
  } finally { guide.stop() }
})

test('a new foreground turn cancels a review even if the provider ignores the signal', async () => {
  const { app, c, guide, faro, ask } = setup()
  const q = ask(faro, 'El menú de Brio')
  let signal: AbortSignal | undefined
  app.reflection.side = async (_a, _s, _u, room, opts) => {
    assert.equal(opts?.sessionReview, true)
    signal = opts.signal
    guide.interrupt(room)
    return JSON.stringify(proposal())
  }
  await assert.rejects(guide.review(faro), { name: 'AbortError' })
  assert.ok(signal?.aborted)
  assert.equal(c.message(q.id)?.meta?.sessionOffer, undefined)
})

test('a truncated recommendation never carries the whole history to Faro', async () => {
  const { c, guide, faro, other, answers, ask } = setup()
  const room = other('Visitas de Brio')
  const stayed = ask(room, 'Estadísticas del repositorio')
  const moved = ask(room, '¿Cuánto es el 15% de 35?')
  answers.push({ destino: 'faro' }, { destino: 'faro', titulo: 'Cálculo rápido', turnos: [2] })
  const offer = (await guide.review(room))!
  assert.equal(offer.suggested, 'main')
  assert.equal(offer.turns, 1)
  assert.equal((await guide.choose(room, offer.id, 'main')).destination, faro)
  assert.equal(c.message(stayed.id)?.meta?.apart, undefined)
  assert.ok(c.message(moved.id)?.meta?.apart)
})

test('a longer thread keeps its opening and skips unrelated exchanges including their answers', async () => {
  const { c, guide, faro, ask, answers } = setup()
  const opening = ask(faro, 'Rediseña la pantalla de Brio')
  const aside = ask(faro, '¿Qué hora es en Tokio?', 'Medianoche.')
  for (let i = 0; i < 17; i++) ask(faro, 'Revisa también el botón ' + i)
  answers.push(proposal([1, ...Array.from({ length: 17 }, (_, i) => i + 3)]))
  const offer = (await guide.review(faro))!
  assert.equal(offer.turns, 18)
  const moved = await guide.choose(faro, offer.id, 'new')
  assert.ok(c.message(opening.id)?.meta?.apart)
  assert.equal(c.message(aside.id)?.meta?.apart, undefined)
  assert.doesNotMatch(JSON.stringify(c.history(c.get(moved.destination!), false)), /Tokio|Medianoche/)
})

test('the opening survives over 32 turns, with a bounded prompt and complete exchanges after consent', async () => {
  const { c, guide, faro, ask, answers, calls } = setup()
  const title = 'Alquiler de embarcaciones en Puerto Alba, Isla Verde'
  const first = ask(faro, 'Estudia el alquiler de embarcaciones en Puerto Alba', 'Esta es la lista inicial.')
  const aside = ask(faro, '¿Qué hora es en Tokio?', 'Medianoche.')
  for (let i = 0; i < 61; i++) ask(faro, 'Punto ' + i + ' de la propuesta. ' + 'Detalle de los amarres. '.repeat(25) + 'Final.')
  const last = ask(faro, 'Repasa la propuesta. ' + 'Compara los precios. '.repeat(21))
  answers.push({ ...proposal([1, 2, 3, 64]), intercalados: [2], titulo: title })
  const offer = (await guide.review(faro))!
  const shown: string[] = calls[0].conversacion.map((q: { persona: string }) => q.persona)
  assert.equal(shown.length, 64)
  assert.equal(shown[0], first.content)
  assert.equal(shown.at(-1), last.content)
  assert.match(shown[2]!, /^Punto 0 .* … .*Final\.$/)
  assert.ok(shown.join('').length <= 32 * 480)
  assert.equal(offer.title, title)
  assert.equal(offer.turns, 3)
  assert.equal(c.message(first.id)?.meta?.apart, undefined)
  const { destination } = await guide.choose(faro, offer.id, 'new')
  const copied = c.messages(destination!)
  assert.equal(copied.length, 6)
  assert.equal(copied[0]?.content, first.content)
  assert.equal(copied[1]?.content, 'Esta es la lista inicial.')
  assert.ok(copied[2]!.content.length > 480)
  assert.equal(copied[4]?.content, last.content)
  assert.equal(c.message(aside.id)?.meta?.apart, undefined)
})

test('a deep destination still needs actual evidence and a second device can invalidate that evidence', async t => {
  const { app, c, guide, faro, ask, answers, other, calls, post, phone, headers, endpoint } = await pairedSession(t)
  const room = other('Diseño de Brio')
  const first = ask(room, 'Contrast and palette of the Brio menu')
  for (let i = 0; i < 38; i++) ask(room, 'Calcula la media de los precios para el comercio ' + i)
  const latest = ask(faro, 'Revisa el contraste del menú de Brio')
  answers.push({ ...proposal(), titulo: 'Diseño de Brio' }, shortlist, match('menú de Brio', 'Brio menu'))
  const offer = (await guide.review(faro))!
  assert.equal(offer.existing?.id, room)
  assert.ok(calls[2].anteriores[0].includes(first.content))
  assert.equal(calls[2].anteriores[0].length, 5)
  const screen = await (await fetch(endpoint + '/messages', { headers: headers(phone.token) })).text()
  assert.ok(screen.includes(offer.id))
  app.db.run('UPDATE messages SET content = ? WHERE id = ?', 'Follow up on the Paper Lantern schedule', first.id)
  assert.equal((await post(phone.token, { offer: offer.id, choice: 'existing' })).status, 409)
  assert.equal(c.message(latest.id)?.meta?.apart, undefined)
  assert.equal(c.messages(room).some(m => m.meta?.carried), false)
})

test('an aside during a long job can change session without taking the original report or reviving an order', async () => {
  const { app, c, guide, other, ask, answers, calls } = setup()
  const room = other('Visitas de Brio')
  const original = ask(room, 'Calcula las visitas semanales en GitHub', 'Empiezo por los lunes.')
  const meta = { delivery: 'queue', steering: 'incorporated', instructionRevoked: true, turnOf: original.seq, readAfter: original.seq + 1 }
  const aside = c.add(room, { role: 'user', source: 'iphone', content: '¿Qué hora es en Madrid?', meta })
  c.add(room, { role: 'assistant', source: 'during-work', content: 'Son las cuatro.', meta: { turnOf: original.seq } })
  c.add(room, { role: 'user', source: 'continue', hidden: true, content: 'Retoma el informe.', meta: { turnOf: original.seq } })
  c.add(room, { role: 'assistant', source: 'agent', content: 'El informe de visitas de Brio.', meta: { turnOf: original.seq } })
  answers.push({ destino: 'nueva', titulo: 'Horarios', turnos: [2] })
  const offer = await guide.review(room)
  assert.equal(offer?.turns, 1)
  assert.deepEqual(calls[0].conversacion.map((m: any) => m.persona), [original.content, aside.content])
  assert.equal(app.conversations.lastDirectHumanId(room), undefined)
  const result = await guide.choose(room, offer!.id, 'new')
  const carried = c.messages(result.destination!)
  assert.deepEqual(carried.map(m => m.content), [aside.content, 'Son las cuatro.'])
  assert.ok(carried.every(m => m.meta?.instructionRevoked && m.meta.carried))
  assert.equal(c.lastDirectHumanId(result.destination!), undefined)
  assert.equal(c.lastDirectHumanId(room), undefined)
})

test('the report stays last when the original question and a live clarification move together', async () => {
  const { c, guide, faro, answers } = setup()
  const root = c.add(faro, { role: 'user', source: 'mac', content: 'Compara los colores de Brio' })
  const meta = { delivery: 'queue', steering: 'incorporated', instructionRevoked: true, turnOf: root.seq, readAfter: root.seq }
  c.add(faro, { role: 'user', source: 'iphone', content: 'Incluye el azul', meta })
  c.add(faro, { role: 'assistant', source: 'during-work', content: 'Lo incluyo.', meta: { turnOf: root.seq } })
  c.add(faro, { role: 'assistant', source: 'agent', content: 'La comparación final.', meta: { turnOf: root.seq } })
  answers.push(proposal([1, 2]))
  const offer = (await guide.review(faro))!
  const result = await guide.choose(faro, offer.id, 'new')
  assert.deepEqual(c.messages(result.destination!).map(m => m.content), [root.content, 'Incluye el azul', 'Lo incluyo.', 'La comparación final.'])
})

test('a local reviewer can work during the reply and reuse its verdict only after the room is idle', async t => {
  const { app, c, guide, faro, ask, calls, answers } = setup()
  await app.providers.configure('local', { baseUrl: 'http://127.0.0.1:8000/v1', enabled: true })
  let busy = true
  t.mock.method(app.runtime, 'isRunning', () => busy)
  t.mock.method(app.providers, 'readingCapacity', () => 4)
  guide.start()
  try {
    const q = ask(faro, 'Miremos las visitas de Brio')
    answers.push(proposal())
    guide.duringTurn(faro)
    await waitFor(() => calls.length > 0, { ms: 4500 })
    assert.equal(c.message(q.id)?.meta?.sessionOffer, undefined)
    assert.equal(await guide.review(faro), undefined)
    c.add(faro, { role: 'assistant', source: 'agent', content: 'Ya está.' })
    busy = false
    guide.afterTurn(faro)
    await waitFor(() => !!c.message(q.id)?.meta?.sessionOffer, { ms: 4500 })
    assert.equal(calls.length, 1)
    assert.equal((guide as any).previews.size, 0)
  } finally { guide.stop() }
})

test('an edit after classification invalidates the cache even if the question id stays the same', async t => {
  const { app, c, guide, faro, ask, calls, answers } = setup()
  await app.providers.configure('local', { baseUrl: 'http://127.0.0.1:8000/v1', enabled: true })
  let busy = true
  t.mock.method(app.runtime, 'isRunning', () => busy)
  t.mock.method(app.providers, 'readingCapacity', () => 4)
  guide.start()
  try {
    const q = ask(faro, 'Miremos las visitas de Brio')
    answers.push(proposal(), { destino: 'aqui' })
    guide.duringTurn(faro)
    await waitFor(() => calls.length > 0, { ms: 4500 })
    app.db.run('UPDATE messages SET content = ? WHERE id = ?', '¿Qué día es hoy?', q.id)
    busy = false
    guide.afterTurn(faro)
    await waitFor(() => calls.length === 2, { ms: 4500 })
    assert.equal(calls[1].conversacion[0].persona, '¿Qué día es hoy?')
    assert.equal(c.message(q.id)?.meta?.sessionOffer, undefined)
  } finally { guide.stop() }
})

test('foreground input preempts the local reviewer and busy or private rooms do not speculate', async t => {
  const { app, c, guide, faro, agent, ask } = setup()
  await app.providers.configure('local', { baseUrl: 'http://127.0.0.1:8000/v1', enabled: true })
  t.mock.method(app.runtime, 'isRunning', () => true)
  let capacity = 2
  t.mock.method(app.providers, 'readingCapacity', () => capacity)
  const signals: AbortSignal[] = []
  app.reflection.side = async (_a, _s, _u, _room, opts) => {
    signals.push(opts!.signal!)
    return JSON.stringify(proposal())
  }
  const priv = c.create(agent.id, 'chat', 'Privada', true)
  guide.start()
  try {
    ask(priv.id, '¿Qué hora es?')
    const q = ask(faro, 'Miremos las visitas de Brio')
    await (guide as any).preview(faro)
    capacity = 4
    await (guide as any).preview(priv.id)
    assert.equal(signals.length, 0)
    guide.duringTurn(faro)
    await waitFor(() => signals.length === 1, { ms: 4500 })
    guide.interrupt(faro)
    assert.equal(signals[0]?.aborted, true)
    assert.equal(c.message(q.id)?.meta?.sessionOffer, undefined)
    assert.equal((guide as any).previews.size, 0)
  } finally { guide.stop() }
})

test('a filtered root never gives its report to an aside and unread corrections stay ineligible', async () => {
  const { c, guide, faro, answers, calls } = setup()
  const root = c.add(faro, { role: 'user', source: 'mac', content: 'Informe privado', meta: { refs: ['private'] } })
  const meta = { delivery: 'queue', steering: 'incorporated', instructionRevoked: true, turnOf: root.seq, readAfter: root.seq }
  const question = c.add(faro, { role: 'user', source: 'iphone', content: 'Colores de Brio', meta })
  c.add(faro, { role: 'assistant', source: 'during-work', content: 'Naranja.', meta: { turnOf: root.seq } })
  c.add(faro, { role: 'assistant', source: 'agent', content: 'Resultado confidencial.', meta: { turnOf: root.seq } })
  answers.push(proposal())
  const offer = await guide.review(faro)
  const moved = await guide.choose(faro, offer!.id, 'new')
  assert.deepEqual(c.messages(moved.destination!).map(m => m.content), [question.content, 'Naranja.'])
  c.add(faro, { role: 'user', source: 'iphone', content: 'Otro cambio', meta: { ...meta, steering: 'too_late', steerTarget: root.id } })
  assert.equal(await guide.review(faro), undefined)
  assert.equal(calls.length, 1)
})

test('queued questions carry their answers in reading order even when both arrived before the first reply', async () => {
  const { c, guide, faro, answers } = setup()
  const one = c.add(faro, { role: 'user', source: 'mac', content: 'Paleta de Brio' })
  const two = c.add(faro, { role: 'user', source: 'iphone', content: '¿Y el contraste de Brio?' })
  const first = c.add(faro, { role: 'assistant', source: 'agent', content: 'Azul oscuro.', meta: { turnOf: one.seq } })
  c.updateMessage(two.id, { meta: { delivery: 'queue', steering: 'too_late', readAfter: first.seq } })
  const last = c.add(faro, { role: 'assistant', source: 'agent', content: 'Cumple.', meta: { turnOf: two.seq } })
  answers.push(proposal([1, 2]))
  const offer = await guide.review(faro)
  const result = await guide.choose(faro, offer!.id, 'new')
  assert.deepEqual(c.messages(result.destination!).map(m => m.content), [one.content, first.content, two.content, last.content])
})

test('a paraphrase can be repaired with exact evidence, never with the title alone', async () => {
  const { ask, faro, other, guide, answers, calls } = setup()
  const room = other('Notas de noviembre')
  ask(room, 'Mejora el menú de la app Brio en pantallas pequeñas.')
  ask(faro, 'Una propuesta breve sobre el menú de la app Brio.')
  answers.push({ ...proposal(), titulo: 'Menú de Brio' }, shortlist,
    match('Sobre un nuevo menú de Brio', 'Mejora el menú de la app Brio'),
    match('el menú de la app Brio', 'Mejora el menú de la app Brio'))
  const offer = await guide.review(faro)
  assert.equal(offer?.existing?.id, room)
  assert.deepEqual(calls[3], calls[2])
})

test('editing the context of a follow-up during classification invalidates the proposed topic', async () => {
  const { app, c, guide, faro, ask, answers } = setup()
  const context = ask(faro, 'Estoy revisando las visitas de Brio.')
  const latest = ask(faro, 'Compara cómo evolucionó desde entonces.')
  const pending = Promise.withResolvers<string>()
  const side = app.reflection.side
  app.reflection.side = async () => pending.promise
  const review = guide.review(faro)
  app.db.run('UPDATE messages SET content = ? WHERE id = ?', 'Estoy revisando el consumo de energía.', context.id)
  pending.resolve(JSON.stringify(proposal([2])))
  assert.equal(await review, undefined)
  assert.equal(c.message(latest.id)?.meta?.sessionOffer, undefined)
  app.reflection.side = side
  answers.push({ ...proposal([1, 2]), titulo: 'Consumo energético' })
  assert.equal((await guide.review(faro))?.title, 'Consumo energético')
})

test('a typed refusal cannot mark a changed question as declined while the model interprets it', async () => {
  const { app, c, guide, faro, ask, answers } = setup()
  const question = ask(faro, 'Compara las visitas de Brio')
  answers.push(proposal())
  const offer = (await guide.review(faro))!
  const pending = Promise.withResolvers<string>()
  app.reflection.side = async () => pending.promise
  const decision = guide.choose(faro, offer.id, undefined, 'Aquí está bien')
  app.db.run('UPDATE messages SET content = ? WHERE id = ?', 'Revisa los gastos de abril', question.id)
  pending.resolve('{"eleccion":"quedarme"}')
  await assert.rejects(decision)
  assert.equal(c.message(question.id)?.meta?.sessionStayed, undefined)
})
