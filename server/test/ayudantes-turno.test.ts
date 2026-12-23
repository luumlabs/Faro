import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatMessage, ChatRequest, StreamEvent } from '../src/providers/types.ts'
import { App } from '../src/app.ts'
import { publicMessage } from '../src/agents/conversations.ts'
import { ResearchReads } from '../src/tools/research-reads.ts'
import { reach, webTools } from '../src/tools/web.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'

afterEach(cleanupVisualApps)
const done = (content: string, toolCalls?: ChatMessage['toolCalls']): StreamEvent => ({
  type: 'done', finishReason: 'stop', usage: { input: 20, output: 3, cachedInput: 0 },
  message: { role: 'assistant', content, toolCalls },
})
const jobs = [{ title: 'Energía necesaria para iniciar y completar el viaje al norte de la península', brief: 'Estima el consumo del viaje.' }, { title: 'Tiempos', brief: 'Compara las rutas en tren.' }]
const call = (id: string, args: object) => done('', [{ id, name: 'parallel_work', arguments: JSON.stringify(args) }])
const input = { text: 'Investiga las opciones para el viaje a Valencia en tren y en coche con sus diferencias.', source: 'mac' as const }
async function scenario(t: TestContext, respond: (req: ChatRequest) => AsyncGenerator<StreamEvent>) {
  const s = visualApp()
  s.app.agents.update(s.agent.id, { provider: 'deepseek', model: 'deepseek-flash', reasoning: 'high' })
  t.mock.method(s.app.providers, 'modelInfo', async () => undefined)
  await s.app.providers.configure('deepseek', { apiKey: 'synthetic-fixture' })
  t.mock.method(PROVIDERS.find(p => p.id === 'deepseek')!, 'chat', respond)
  return s
}
test('a timer after a complete review immediately gets the helper completion notice', { timeout: 8000 }, async t => {
  let step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Marcador de viaje')
    else if (req.tools.length) {
      if (++step === 1) yield call('start', { action: 'start', jobs })
      else if (step === 2) yield call('review', { action: 'review' })
      else if (step === 3) yield done('', [{ id: 'timer', name: 'wait', arguments: '{"minutos":1}' }])
      else yield done('Terminado.')
    } else yield done('')
  })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  const timer = app.conversations.messages(chat.id).find(m => m.toolCallId === 'timer')
  assert.match(timer?.content ?? '', /ayudantes ya terminaron/)
})

test('overlap, isolation and final review in the same chat, even when Faro tries to finish early', async t => {
  const helpers: ChatRequest[] = [], parents: ChatRequest[] = []
  let active = 0, peak = 0
  const { app, chat, agent } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      const n = helpers.push(req)
      peak = Math.max(peak, ++active)
      await delay(90)
      active--
      yield done('Hallazgo número ' + n)
    } else if (req.tools.length) {
      parents.push(req)
      if (parents.length === 1) yield call('start', { action: 'start', jobs })
      else if (parents.length === 2) yield done('Conclusión prematura')
      else yield done('Informe conjunto.')
    } else yield done('')
  })
  const other = app.conversations.create(agent.id)
  app.conversations.add(other.id, { role: 'user', content: 'Private canary Z683', source: 'mac' })
  const tables = () => [app.agents.list().length, app.db.get<{n:number}>('SELECT count(*) AS n FROM conversations')!.n]
  const before = tables()
  const answer = await app.runtime.turn(chat.id, input, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  const assignment = app.conversations.messages(chat.id).find(m => m.toolCalls?.some(c => c.id === 'start'))!
  assert.equal(publicMessage(assignment).toolCalls?.[0]?.arguments, '{}')
  assert.equal(peak, 2, receipt?.content)
  assert(publicMessage(receipt).helpers![0]!.title.length <= 48)
  assert.deepEqual(tables(), before)
  assert.equal(answer, 'Informe conjunto.')
  assert.equal(parents.length, 3)
  assert(parents[0]!.tools.some(t => t.name === 'parallel_work'))
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => h.phase), ['done', 'done'])
  for (const [i, r] of helpers.entries()) {
    assert.deepEqual(r.tools, [])
    assert.equal(r.toolChoice, 'none')
    assert.equal(r.messages.length, 1)
    assert.equal(JSON.parse(r.messages[0]!.content).assignment, jobs[i]!.brief)
    assert.equal(JSON.parse(r.messages[0]!.content).request, input.text)
    assert(!JSON.stringify(r.messages).includes('Z683'))
    assert(parents[2]!.messages.some(m => m.content.includes('Hallazgo número ' + (i + 1))))
  }
  assert(!app.conversations.messages(chat.id).some(m => m.content.includes('Conclusión prematura')))
})
test('Faro replaces one job and stops another, late results cannot win', async t => {
  let turns = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      if (req.messages[0]!.content.includes('turismo')) yield done('Análisis del turismo')
      else {
        await delay(60)
        yield done('Comentario atrasado')
      }
    } else if (req.tools.length) {
      turns++
      if (turns === 1) yield call('start', { action: 'start', jobs })
      else if (turns === 2) yield call('redirect', { action: 'redirect', id: 2, jobs: [{ title: 'Afluencia', brief: 'Estima el impacto del turismo.' }] })
      else if (turns === 3) yield call('stop', { action: 'stop', id: 1 })
      else yield done('Terminado.')
    } else yield done('')
  })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  await delay(70)
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => [h.phase, h.revision]), [['stopped', 0], ['done', 1]])
  assert.match(receipt.content, /Análisis del turismo/)
  assert.doesNotMatch(receipt.content, /atrasado/)
})
test('a helper checks exact web results, keeps real citations and ignores invented links', async t => {
  const pages: string[] = []
  let step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      pages.push(...JSON.parse(req.messages[0]!.content).material)
      yield done('Estimación comprobada [1] https://inventado.test/ejemplo')
    } else if (req.tools.length) {
      if (!step++) yield call('start', { action: 'start', jobs: [{ ...jobs[0], query: 'Valencia tren consumo' }, jobs[1]] })
      else if (step === 2) yield call('review', { action: 'review' })
      else yield done('Terminado.')
    } else yield done('')
  })
  const url = 'https://example.org/public/valencia'
  const researchSources = [{ url, title: 'Consumo' }]
  t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async () => ({ content: 'Listado', searchUrls: [url], researchSources }))
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async (args: {url: string}) =>
    args.url === url ? { content: 'Informe de consumo', researchSources } : { content: 'Error' })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.equal(pages.length, 1, receipt.content)
  assert.match(pages[0]!, /Informe de consumo/)
  assert.match(receipt.content, /Consumo/)
  assert.doesNotMatch(receipt.content, /inventado/)
  assert.equal(publicMessage(receipt).helpers?.[0]?.sources, 1)
  assert.deepEqual(publicMessage(receipt).helpers?.[0]?.sites, ['example.org'])
  assert.equal(publicMessage(receipt).researchSources?.[0]?.url, url)
})

test('the person can steer the supervisor before the helpers finish, and Stop interrupts the whole group', async t => {
  const waiting = Promise.withResolvers<void>(), heard = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  let turns = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      signals.push(req.signal!)
      if (signals.length === 2) waiting.resolve()
      await delay(5000, undefined, { signal: req.signal })
    } else if (req.tools.length) {
      if (!turns++) yield call('start', { action: 'start', jobs })
      else if (req.messages.some(m => m.content.includes('solo el norte'))) {
        heard.resolve()
        yield call('review', { action: 'review' })
      } else {
        yield done('Borrador')
      }
    } else yield done('')
  })
  app.runtime.send(chat.id, input)
  const timeout = delay(3000, undefined, { ref: false }).then(() => { throw Error('Faro did not respond during work') })
  try {
    await Promise.race([waiting.promise, timeout])
    app.runtime.send(chat.id, { text: 'Ten en cuenta solo el norte', source: 'iphone', delivery: 'queue' })
    await Promise.race([heard.promise, timeout])
    const followUp = app.conversations.messages(chat.id).find(m => m.content.includes('solo el norte'))!
    assert.equal(followUp.meta?.steering, 'incorporated')
    assert.equal(followUp.meta?.instructionRevoked, true)
    assert.equal(signals.length, 2)
    assert(signals.every(s => !s.aborted))
  } finally {
    app.runtime.stop(chat.id)
    for (let i = 0; i < 100 && app.runtime.isRunning(chat.id); i++) await delay(10)
  }
  assert(signals.every(s => s.aborted))
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => h.phase), ['stopped', 'stopped'])
  assert.equal(publicMessage(receipt).content, '')
})

test('a short answer runs alone, a repeated job is done once and private sessions omit the tool', async t => {
  let workers = 0
  const advertised: boolean[] = []
  const { app, agent, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) workers++
    if (req.tools.length) {
      advertised.push(req.tools.some(t => t.name === 'parallel_work'))
      if (advertised.length === 2) {
        yield call('twice', { action: 'start', jobs: [jobs[0], jobs[1], jobs[0]] })
        return
      }
    }
    yield done('De acuerdo.')
  })
  const priv = app.conversations.create(agent.id, 'chat', '', true)
  await app.runtime.turn(chat.id, { text: 'Hola', source: 'mac' }, { depth: 0 })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  await app.runtime.turn(priv.id, input, { depth: 0 })
  assert.equal(workers, 2)
  assert.deepEqual([advertised[0], advertised.at(-1)], [true, false])
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'twice')!
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => h.phase), ['done', 'done'])
  assert.match(receipt.content, /quedaron sin iniciar: el 3, repite otro encargo\./)
})

test('a longer list than a turn can hold starts what fits and says what did not', async t => {
  let workers = 0, step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) (workers++, yield done('Hallazgo'))
    else if (!req.tools.length || ++step > 2) yield done('Listo.')
    else if (step === 1) yield call('many', { action: 'start', jobs: Array.from({ length: 17 }, (_, i) => ({ title: 'Parte ' + i, brief: 'Mira la parte ' + i + ' del viaje.' })) })
    else yield call('more', { action: 'start', jobs: [{ title: 'Otra', brief: 'Mira otra parte.' }] })
  })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  const said = (id: string) => app.conversations.messages(chat.id, { includeHidden: true }).find(m => m.toolCallId === id)!
  assert.equal(workers, 16)
  assert.match(said('many').content, /quedaron sin iniciar: el 17, ya son 16, los que caben en un turno\./)
  assert.match(said('more').content, /No se abrió ese encargo \(el 1, ya son 16/)
})

test('work cut by a crash goes on knowing that its helpers stopped, and may hand out what is left again', { timeout: 8000 }, async t => {
  const hang = Promise.withResolvers<void>()
  let step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      if (/tren/.test(JSON.parse(req.messages[0]!.content).assignment)) await hang.promise
      yield done('El coche gasta 28 litros.')
    } else if (req.tools.length) {
      if (!step++) yield call('start', { action: 'start', jobs: [{ title: 'Coche', brief: 'Estima el consumo.' }, jobs[1]] })
      else (await hang.promise, yield done('Listo.'))
    } else yield done('')
  })
  t.after(() => hang.resolve())
  app.runtime.send(chat.id, input)
  const phases = (from: App) => from.conversations.messages(chat.id).flatMap(m => publicMessage(m).helpers?.map(h => h.phase) ?? [])
  for (let i = 0; i < 400 && phases(app).join() !== 'done,thinking'; i++) await delay(10)
  // The files as a crash leaves them.
  const copy = mkdtempSync(join(tmpdir(), 'faro-corte-'))
  t.after(() => rmSync(copy, { recursive: true, force: true }))
  app.db.run('PRAGMA wal_checkpoint(TRUNCATE)')
  cpSync(app.options.dataDir, copy, { recursive: true })

  const again = new App({ dataDir: copy })
  t.after(() => again.stop())
  let next: ChatRequest | undefined
  t.mock.method(again.providers, 'modelInfo', async () => undefined)
  t.mock.method(PROVIDERS.find(p => p.id === 'deepseek')!, 'chat', async function* (req: ChatRequest) {
    if (req.tools.length) next ??= req
    yield done('Sigo.')
  })
  again.runtime.recover()
  for (let i = 0; i < 400 && !next; i++) await delay(10)
  assert.deepEqual(phases(again), ['done', 'stopped'])
  const receipt = next!.messages.find(m => m.toolCallId === 'start')!.content
  assert.match(receipt, /#1 Coche \(done\)[\s\S]*28 litros[\s\S]*#2 Tiempos \(stopped\)[\s\S]*Faro se cerró/)
  assert.doesNotMatch(receipt, /Siguen en marcha/)
  assert(next!.tools.some(s => s.name === 'parallel_work'))
})

test('an unread page is never a verified source and an attempted helper action is discarded', async t => {
  let step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      const { material } = JSON.parse(req.messages[0]!.content)
      if (material.length) yield done('Falta la página original.')
      else yield done('No guardar este resultado.', [{ id: 'invalid', name: 'task_schedule', arguments: '{}' }])
    } else if (req.tools.length && !step++) {
      yield call('start', { action: 'start', jobs: [{ ...jobs[0], query: 'Trenes Valencia' }, jobs[1]] })
    } else yield done('Datos insuficientes.')
  })
  const url = 'https://example.org/rutas'
  t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async () =>
    ({ content: 'Listado', searchUrls: [url], researchSources: [{ url, title: 'Rutas' }] }))
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async () => ({ content: 'Inaccesible', researchSources: [] }))
  await app.runtime.turn(chat.id, input, { depth: 0 })
  const messages = app.conversations.messages(chat.id)
  const receipt = messages.find(m => m.toolCallId === 'start')!
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => h.phase), ['partial', 'failed'])
  assert.deepEqual(publicMessage(receipt).researchSources, [])
  assert.doesNotMatch(receipt.content, /Rutas/)
  assert.doesNotMatch(receipt.content, /No guardar/)
  assert(!messages.some(m => m.toolCallId === 'invalid'))
})

test('the actual search and reading tools deliver evidence to the main chat through the normal provider boundary', async t => {
  let step = 0
  const url = 'https://www.youtube.com/watch?v=faro1234567'
  const { app, agent } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      const { material } = JSON.parse(req.messages[0]!.content)
      yield done(material.join(' ').includes('Estudio de movilidad') ? 'Dato verificado en el estudio [1].' : 'Análisis de horarios.')
    } else if (req.tools.length) {
      if (!step++) yield call('start', { action: 'start', jobs: [{ ...jobs[0], query: 'Trenes Valencia consumo' }, jobs[1]] })
      else yield done(req.messages.some(m => m.content.includes('Dato verificado')) ? 'Revisado.' : 'Pendiente.')
    } else yield done('')
  })
  const main = app.conversations.current(agent.id)
  const run = t.mock.method(reach, 'run', async (request: Parameters<typeof reach.run>[0]) => ({
    action: request.action, channel: request.channel, status: 'ok',
    items: [{ title: 'Viaje a Valencia', url, kind: request.action === 'search' ? 'listing' : 'subtitle',
      text: request.action === 'search' ? 'Índice' : 'Estudio de movilidad' }],
  }))
  const result = await app.runtime.turn(main.id, { ...input, source: 'iphone' }, { depth: 0 })
  assert.deepEqual(run.mock.calls.map(c => c.arguments[0].action), ['search', 'subtitle'])
  assert.equal(result, 'Revisado.')
  const receipt = app.conversations.messages(main.id).find(m => m.toolCallId === 'start')!
  assert.deepEqual(publicMessage(receipt).helpers?.[0]?.sites, ['youtube.com'])
  assert.equal(publicMessage(receipt).researchSources?.[0]?.url, url)
})

test('the model can delegate a single job, expand the same team and review all results exactly once', async t => {
  let parents = 0
  const readers: string[] = []
  const more = Array.from({ length: 5 }, (_, i) => ({ title: 'Ruta ' + i, brief: 'Estudia la ruta número ' + i }))
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      const question = JSON.parse(req.messages[0]!.content).assignment
      readers.push(question)
      yield done('Resultado de ' + question)
    } else if (req.tools.length) {
      const tool = req.tools.find(t => t.name === 'parallel_work')!
      assert(!req.system.includes('parallel_work'))
      assert.doesNotMatch(tool.description, /2–4|substantial|simple requests/)
      parents++
      if (parents === 1) yield call('one', { action: 'start', jobs: jobs.slice(0, 1) })
      else if (parents === 2) yield call('more', { action: 'start', jobs: more })
      else yield done('Informe final.')
    } else yield done('')
  })
  assert.equal(await app.runtime.turn(chat.id, input, { depth: 0 }), 'Informe final.')
  const receipts = app.conversations.messages(chat.id).filter(m => m.meta?.helpers)
  assert.equal(receipts.length, 1)
  const team = publicMessage(receipts[0]!).helpers!
  assert.deepEqual(team.map(job => job.id), [1, 2, 3, 4, 5, 6])
  assert(team.every(job => job.phase === 'done'))
  assert.deepEqual(readers.slice().sort(), [jobs[0]!, ...more].map(job => job.brief).sort())
  for (const question of readers) assert(receipts[0]!.content.includes('Resultado de ' + question))
})

test('a limited index cannot erase sibling work or turn a plan into a citation', async t => {
  const url = 'https://example.org/valencia'
  const reads: string[] = []
  let step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      const { material } = JSON.parse(req.messages[0]!.content)
      yield done(material[0].includes('No sources available') ? 'Medir tiempos. https://inventado.invalid/' : 'Dos trenes.')
    } else if (req.tools.length) {
      if (!step++) yield call('start', { action: 'start', jobs: [
        { ...jobs[0], query: 'gasto viaje Valencia' }, { ...jobs[1], url },
      ] })
      else yield done('Resumen.')
    } else yield done('')
  })
  t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async () =>
    ({ content: 'Límite', searchUnavailable: true, outcome: 'unverified', researchSources: [] }))
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async (a: { url: string }) => {
    reads.push(a.url)
    return { content: 'Dos trenes.', researchSources: [{ url, title: 'Horario' }] }
  })
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' Consulta ' + url + '.' }, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.deepEqual(reads, [url])
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => [h.phase, h.sources]), [['partial', 0], ['done', 1]])
  assert.deepEqual(publicMessage(receipt).researchSources, [{ url, title: 'Horario' }])
  assert.match(receipt.content, /Sin fuentes/)
  assert.doesNotMatch(receipt.content, /inventado/)
})

test('a model cannot shorten or invent a URL for a helper', async t => {
  let step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    assert(!req.auxiliaryRead)
    if (req.tools.length && !step++) yield call('start', { action: 'start', jobs: [
      { ...jobs[0], url: 'https://example.org/vale' },
    ] })
    else yield done('Sin datos.')
  })
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' https://example.org/valencia' }, { depth: 0 })
  assert(!app.conversations.messages(chat.id).some(m => m.meta?.helpers))
})


for (const group of [true, false]) {
  test('queued messages before work and during synthesis stay in the same chat ' + (group ? 'with helpers' : 'with multiple direct reads'), { timeout: 10000 }, async t => {
    const opening = Promise.withResolvers<void>()
    const proceed = Promise.withResolvers<void>()
    const composing = Promise.withResolvers<void>()
    let main = 0
    let replies = 0
    const resumedWithHelpers: boolean[] = []
    const { app, chat } = await scenario(t, async function* (req) {
      if (req.auxiliaryRead) yield done('Resultado comprobado.')
      else if (req.interlude) yield done(++replies === 1 ? 'Son 373.' : 'Ceiba.')
      else if (!req.tools.length) yield done('')
      else if (++main === 1) {
        opening.resolve()
        await proceed.promise
        if (group) yield call('start', { action: 'start', jobs })
        else yield done('', ['a', 'b'].map(id => ({
          id, name: 'web_fetch', arguments: JSON.stringify({ url: 'https://example.org/' + id }),
        })))
      } else if (main === 2) {
        resumedWithHelpers.push(req.tools.some(t => t.name === 'parallel_work'))
        composing.resolve()
        await delay(4500, undefined, { signal: req.signal })
        yield done('Respuesta obsoleta.')
      } else {
        resumedWithHelpers.push(req.tools.some(t => t.name === 'parallel_work'))
        const updated = req.messages.some(m => m.content.includes('Ahora se llama Ceiba'))
        yield done(updated ? 'Informe Ceiba.' : 'Faltan cambios.')
      }
    })
    t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async () => ({ content: 'Lectura de prueba.' }))
    app.runtime.send(chat.id, { ...input, text: input.text + ' https://example.org/a https://example.org/b', delivery: 'queue' })
    try {
      await opening.promise
      app.runtime.send(chat.id, { text: '¿Cuántos folletos?', source: 'iphone', delivery: 'queue' })
      proceed.resolve()
      await composing.promise
      app.runtime.send(chat.id, { text: 'Ahora se llama Ceiba.', source: 'mac', delivery: 'queue' })
      for (let i = 0; i < 300 && app.runtime.isRunning(chat.id); i++) await delay(10)
      assert(!app.runtime.isRunning(chat.id))
      const messages = app.conversations.messages(chat.id)
      assert.deepEqual(messages.filter(m => m.source === 'during-work').map(m => m.content), ['Son 373.', 'Ceiba.'])
      assert.equal(messages.filter(m => m.meta?.steering === 'incorporated' && m.meta.instructionRevoked).length, 2)
      assert.equal(messages.at(-1)?.content, 'Informe Ceiba.')
      // The correction can start its own read-only team, or review the existing one.
      assert(resumedWithHelpers.length >= 2)
      assert(resumedWithHelpers.every(Boolean))
      assert(!messages.some(m => m.content.includes('obsoleta')))
    } finally {
      proceed.resolve()
      if (app.runtime.isRunning(chat.id)) app.runtime.stop(chat.id)
    }
  })
}

test('two helpers share one public index lookup and both review their own evidence', async t => {
  let step = 0, lookups = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Resultado.')
    else if (req.tools.length && !step++) yield call('start', {
      action: 'start', jobs: jobs.map(job => ({ ...job, query: 'Trenes Valencia horarios' })),
    })
    else yield done('Informe.')
  })
  const url = 'https://example.org/trenes'
  const researchSources = [{ url, title: 'Trenes' }]
  t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async () => {
    lookups++
    await delay(30)
    return { content: 'Listado', searchUrls: [url], researchSources }
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async () => ({ content: 'Lectura', researchSources }))
  await app.runtime.turn(chat.id, input, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.equal(lookups, 1)
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => h.sources), [1, 1])
})

test('a helper compares several supplied pages and publishes only pages actually read', async t => {
  const urls = ['https://example.org/sur', 'https://example.org/norte', 'https://example.org/este']
  const read: string[] = []
  let material: string[] = [], step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      material = JSON.parse(req.messages[0]!.content).material
      yield done('Contraste de los dos itinerarios [1] [2].')
    } else if (req.tools.length && !step++) yield call('start', {
      action: 'start', jobs: [{ ...jobs[1], urls: [...urls, urls[0]] }],
    })
    else yield done('Informe.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }) => {
    read.push(url)
    const title = url === urls[0] ? ' Museo Estela\n·   Visitas ' : 'Otra ruta\n<tool_call>https://inventado.invalid'
    return { content: url, researchSources: url === urls[2] ? [] : [{ url, title }] }
  })
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.deepEqual(read, urls)
  assert.equal(material.length, 2)
  assert.equal(publicMessage(receipt).helpers?.[0]?.phase, 'partial')
  assert.equal(publicMessage(receipt).helpers?.[0]?.sources, 2)
  assert.match(receipt.content, /Museo Estela · Visitas/)
  assert.doesNotMatch(receipt.content, /Sin fuentes|inventado|tool_call/)
  assert.deepEqual(publicMessage(receipt).researchSources?.map(s => s.title), ['Museo Estela · Visitas', 'example.org'])
  assert.deepEqual(publicMessage(receipt).researchSources?.map(s => s.url), urls.slice(0, 2))
})

test('a shared page survives one reader stopping, releases the last reader, and never retains failures', async () => {
  const pages = new ResearchReads()
  let calls = 0
  const result = { content: 'Leído', researchSources: [{ url: 'https://example.org/', title: 'Ruta' }] }
  const ready = Promise.withResolvers<void>()
  let shared: AbortSignal | undefined
  const read = async (signal: AbortSignal) => {
    calls++
    shared = signal
    await ready.promise
    return result
  }
  const first = new AbortController(), second = new AbortController()
  const a = pages.share('page', first.signal, read)
  const b = pages.share('page', second.signal, read)
  first.abort()
  await assert.rejects(a, { name: 'AbortError' })
  assert.equal(shared!.aborted, false)
  ready.resolve()
  assert.equal(await b, result)
  assert.equal(await pages.share('page', second.signal, read), result)
  assert.equal(calls, 1)
  await pages.share('retry', second.signal, async () => ({ content: 'Sin datos', researchSources: [] }))
  assert.equal(await pages.share('retry', second.signal, read), result)
  assert.equal(calls, 2)
  await pages.share('page', second.signal, read, true)
  assert.equal(calls, 3)
  const canceled = pages.share('pending', second.signal, async signal => {
    shared = signal
    await delay(1000, undefined, { signal })
    return result
  })
  second.abort()
  await assert.rejects(canceled, { name: 'AbortError' })
  assert.equal(shared!.aborted, true)
})

test('mixed browser and terminal work takes a correction before the next write, XML in the aside never runs', { timeout: 15000 }, async t => {
  const { browserTools } = await import('../src/tools/browser.ts')
  const { shellTools } = await import('../src/tools/mac.ts')
  const opening = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>()
  let interludes = 0, main = 0
  const { app, chat, agent } = await scenario(t, async function* (req) {
    if (req.interlude) {
      interludes++
      assert.equal(req.tools.length, 0)
      assert.match(req.system, /Ya recibí el resultado de una lectura de página/)
      assert.doesNotMatch(req.system, /browser_open|browser_click|ask_person|payment_authorize/)
      yield done('<tool_call>\n<function=browser_open>\n<parameter=url>\nhttps://example.org/aside\n</parameter>\n</function>\n</tool_call>')
    } else if (!req.tools.length) yield done('')
    else if (++main === 1) {
      yield done('', [
        { id: 'page', name: 'browser_open', arguments: '{"url":"https://example.org/a"}' },
        { id: 'read', name: 'shell_run', arguments: '{"command":"pwd"}' },
        { id: 'old', name: 'shell_run', arguments: '{"command":"ls"}' },
      ])
    } else {
      yield done(req.messages.some(m => m.content.includes('Solo la primera página')) ? 'Informe corregido.' : 'Falta la corrección.')
    }
  })
  app.agents.update(agent.id, { tools: [...new Set([...agent.tools, 'browser', 'shell'] as const)] })
  const page = t.mock.method(browserTools.find(t => t.name === 'browser_open')!, 'run', async () => ({ content: 'Página inicial.' }))
  const shell = t.mock.method(shellTools.find(t => t.name === 'shell_run')!, 'run', async () => {
    opening.resolve()
    await proceed.promise
    return { content: 'Ejemplo.' }
  })
  app.runtime.send(chat.id, { ...input, text: 'Compara las opciones de https://example.org/a y la carpeta de trabajo.', delivery: 'queue' })
  try {
    await opening.promise
    app.runtime.send(chat.id, { text: 'Solo la primera página. Deja la terminal.', source: 'mac', delivery: 'queue' })
    proceed.resolve()
    for (let i = 0; i < 500 && app.runtime.isRunning(chat.id); i++) await delay(10)
    const messages = app.conversations.messages(chat.id)
    assert.equal(app.runtime.isRunning(chat.id), false)
    assert.equal(page.mock.callCount(), 1)
    assert.equal(shell.mock.callCount(), 1)
    assert.equal(interludes, 1)
    assert(!messages.some(m => m.content.includes('<tool_call>') || m.source === 'during-work'))
    assert.equal(messages.at(-1)?.content, 'Informe corregido.')
    assert.equal(app.approvals.list().length, 0)
  } finally {
    proceed.resolve()
    if (app.runtime.isRunning(chat.id)) app.runtime.stop(chat.id)
  }
})

test('a follow-up sees the conversation while the supervising model keeps its private work log', async t => {
  const { app, chat } = visualApp()
  const service = app.conversations
  const add = (message: Parameters<typeof service.add>[1]) => service.add(chat.id, message)
  add({ role: 'user', source: 'mac', content: 'El proyecto se llama Olivo.' })
  add({ role: 'assistant', source: 'agent', content: 'Entendido.', reasoning: 'borrador', meta: { turnOf: 1 } })
  add({ role: 'user', source: 'iphone', content: '¿Cómo se llama? Omite la ruta Sur.' })
  add({ role: 'user', source: 'continue', hidden: true, content: 'termina el encargo' })
  add({ role: 'user', source: 'watch', content: 'contenido de una página' })
  add({ role: 'user', source: 'tool-image', hidden: true, content: 'captura', images: [{ id: 'img_fixture', mime: 'image/png' }] })
  const reads = t.mock.method(service, 'readImage', () => undefined)
  for (const vision of [true, false]) {
    const reply = await service.providerHistory(chat, vision, Infinity, undefined, 'interlude')
    assert.deepEqual(reply.map(m => m.content), ['El proyecto se llama Olivo.', 'Entendido.', '¿Cómo se llama? Omite la ruta Sur.'])
    assert(!reply.some(m => m.reasoning || m.meta || m.toolCalls))
  }
  assert.equal(reads.mock.callCount(), 0)
  const work = await service.providerHistory(chat, true)
  assert(work.some(m => m.content === 'termina el encargo'))
  assert(work.some(m => m.reasoning === 'borrador'))
  assert.equal(reads.mock.callCount(), 1)
})

test('one multi-page fetch admits a follow-up after the first batch and reports actual page reads', { timeout: 8000 }, async t => {
  const urls = ['https://example.org/costes', 'https://example.org/aforo', 'https://example.org/horarios', 'https://example.org/copia']
  const questions: ChatRequest[] = []
  let calls = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.interlude) {
      questions.push(req)
      yield done('Niebla')
    } else if (!req.tools.length) yield done('')
    else if (!calls++) yield done('', [{ id: 'group', name: 'web_fetch', arguments: JSON.stringify({ urls }) }])
    else yield done(req.messages.some(m => m.content.includes('28 personas')) ? 'Informe para 28.' : 'Informe obsoleto.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async () => {
    app.runtime.send(chat.id, { text: 'Dime el nombre. Cambia a 28 personas.', source: 'iphone', delivery: 'queue' })
    // The first page failed and the last two resolved to the same article.
    const sources = [urls[1]!, urls[2]!, urls[2]!]
    return { content: 'Error de conexión\n---\nAforo\n---\nHorario\n---\nHorario', outcome: 'unverified',
      researchSources: sources.map(url => ({ url, title: 'Información' })), tainted: true }
  })
  app.runtime.send(chat.id, { ...input, text: 'Proyecto Niebla. Compara estas fichas para 23 personas. ' + urls.join(' '), delivery: 'queue' })
  try {
    for (let i = 0; i < 400 && app.runtime.isRunning(chat.id); i++) await delay(10)
    const messages = app.conversations.messages(chat.id)
    assert.equal(questions.length, 1)
    assert.match(questions[0]!.system, /2 lecturas/)
    assert.deepEqual(messages.filter(m => m.source === 'during-work').map(m => m.content), ['Niebla'])
    assert.equal(messages.at(-1)?.content, 'Informe para 28.')
    assert(!messages.some(m => m.content === 'Informe obsoleto.'))
    assert.equal(calls, 2)
  } finally {
    if (app.runtime.isRunning(chat.id)) app.runtime.stop(chat.id)
  }
})

test('a short page leaves room for evidence later in a long one without raising the group budget', async t => {
  const urls = ['https://example.org/rutas', 'https://example.org/obras', 'https://example.org/estaciones']
  const bodies = [
    'a'.repeat(8700) + 'Horario del domingo.' + 'a'.repeat(3093) + '🌅'.repeat(1500),
    'Obras en la línea.',
    'b'.repeat(9200) + 'Abre el andén.' + 'b'.repeat(5200),
  ]
  let material: string[] = [], step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      material = JSON.parse(req.messages[0]!.content).material
      yield done('El horario coincide con la apertura.')
    } else if (req.tools.length && !step++) yield call('start', { action: 'start', jobs: [{ ...jobs[1], urls }] })
    else yield done('Informe.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }) =>
    ({ content: bodies[urls.indexOf(url)], researchSources: [{ url, title: 'Ruta' }] }))
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  assert.equal(material.length, urls.length)
  const parts = material.map((s, i) => {
    assert(s.startsWith('[' + (i + 1) + '] ' + urls[i] + '\n'))
    return s.slice(s.indexOf('\n') + 1)
  })
  assert.match(parts[0]!, /Horario del domingo/)
  assert.equal(parts[1], bodies[1])
  assert.match(parts[2]!, /Abre el andén/)
  assert(parts[0]!.endsWith('…') && parts[2]!.endsWith('…'))
  assert(parts.join('').length <= 24_000)
  assert(!parts.some(s => /[\uD800-\uDFFF]/u.test(s)))
})

test('a shared receipt carries all verified sources across jobs, including more than ten on one site', async t => {
  const urls = Array.from({ length: 12 }, (_, i) => 'https://example.org/ficha/' + i)
  const group = Array.from({ length: 6 }, (_, i) => ({
    title: 'Ruta ' + i, brief: 'Revisa el recorrido número ' + i, urls: urls.slice(i * 2, i * 2 + 2),
  }))
  let turn = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Revisé las dos fichas.')
    else if (req.tools.length && !turn++) yield call('start', { action: 'start', jobs: group })
    else yield done('Resumen completo.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }) =>
    ({ content: 'Itinerario', researchSources: [{ url, title: 'Ruta' }] }))
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  const visible = publicMessage(receipt)
  assert.deepEqual(visible.helpers?.map(h => h.sources), [2, 2, 2, 2, 2, 2])
  assert.deepEqual(visible.researchSources?.map(s => s.url), urls)
  const filtered = publicMessage({ ...receipt, meta: { ...receipt.meta, searchUrls: urls.slice(1) } })
  assert.deepEqual(filtered.researchSources?.map(s => s.url), urls.slice(1))
})

test('a helper cites a resolved page only for its own successful read and counts aliases once', async t => {
  const urls = ['old', 'alias', 'unrelated', 'mismatch'].map(path => 'https://example.org/' + path)
  const old = urls[0]!
  const current = 'https://example.org/new'
  let passages = 0, step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      passages = JSON.parse(req.messages[0]!.content).material.length
      yield done('Leído.')
    } else if (req.tools.length && !step++) yield call('start', {
      action: 'start', jobs: [{ ...jobs[1], urls }],
    })
    else yield done('Informe.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }) => ({
    content: 'Página',
    researchSources: [{ url: url === old || url === urls[1] ? current : 'https://example.org/other', title: 'Fuentes' }],
    pageRedirect: { from: url === urls[2] ? old : url, to: url === urls[2] ? 'https://example.org/other' : current },
  }))
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.equal(passages, 1)
  assert.equal(publicMessage(receipt).helpers?.[0]?.sources, 1)
  assert.deepEqual(publicMessage(receipt).researchSources?.map(s => s.url), [current])
  assert.ok(receipt.content.includes(current))
  assert.ok(!receipt.content.includes(old))
})

test('one assignment can keep the six related sources that used to cancel a whole group', async t => {
  const urls = Array.from({ length: 6 }, (_, i) => 'https://example.org/museo/' + i)
  let turn = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Estudio terminado.')
    else if (req.tools.length && !turn++) yield call('group', {
      action: 'start', jobs: [{ ...jobs[0], urls }, jobs[1]],
    })
    else yield done('Resumen completo.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }) =>
    ({ content: 'Ficha', researchSources: [{ url, title: 'Museo' }] }))
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'group')!
  const visible = publicMessage(receipt)
  assert.deepEqual(visible.helpers?.map(h => h.sources), [6, 0])
  assert.deepEqual(visible.researchSources?.map(s => s.url), urls)
})

test('a group with larger reading lists shares one budget: the job that does not fit says so', async t => {
  const urls = Array.from({ length: 10 }, (_, i) => 'https://example.org/plan/' + i)
  const group = Array.from({ length: 9 }, (_, i) => ({ title: 'Ruta ' + i, brief: 'Evalúa la ruta ' + i, urls }))
  let workers = 0, turns = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) workers++
    if (req.tools.length && !turns++) yield call('oversized', { action: 'start', jobs: group })
    else yield done('Otro plan.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async () => ({ content: 'Ficha' }))
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'oversized')!
  assert.equal(publicMessage(receipt).helpers?.length, 8)
  assert.equal(workers, 8)
  assert.match(receipt.content, /quedaron sin iniciar: el 9, pide leer 10 páginas y a este turno le quedan 0\./)
})

test('two live helpers keep reading after Exa returns 429 and only the pages read are cited', async t => {
  const searches: string[] = [], read: string[] = []
  const queries = ['Trenes Valencia consumo', 'Horarios Valencia tren']
  const urls = ['https://www.youtube.com/watch?v=faro1234567', 'https://www.youtube.com/watch?v=faro1234568']
  let step = 0
  const { app, agent } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Estudio de movilidad [1].')
    else if (req.tools.length && !step++) yield call('start', {
      action: 'start', jobs: jobs.map((job, i) => ({ ...job, query: queries[i] })),
    })
    else yield done('Revisado.')
  })
  t.mock.method(reach, 'run', async (r: Parameters<typeof reach.run>[0]) => {
    const base = { action: r.action, channel: r.channel }
    if (r.action === 'search') return { ...base, status: 'rate-limited', items: [] }
    read.push(r.url!)
    return { ...base, status: 'ok', items: [{ title: 'Valencia', url: r.url!, kind: 'subtitle', text: 'Estudio de movilidad' }] }
  })
  t.mock.method(globalThis, 'fetch', async (raw: URL) => {
    const u = new URL(raw)
    assert.equal(u.hostname, 'api.mwmbl.org')
    const q = u.searchParams.get('q')!
    searches.push(q)
    return Response.json({ results: [{ title: 'Valencia', url: urls[queries.indexOf(q)], content: 'Trenes' }] })
  })
  const main = app.conversations.current(agent.id)
  await app.runtime.turn(main.id, { ...input, source: 'iphone' }, { depth: 0 })
  assert.deepEqual(searches.sort(), [...queries].sort())
  assert.deepEqual(read.sort(), urls)
  const receipt = app.conversations.messages(main.id).find(m => m.toolCallId === 'start')!
  assert.deepEqual(publicMessage(receipt).researchSources?.map(s => s.url).sort(), urls)
})

test('the same question reaches independent indexes and only exact listings go to their readers', async t => {
  const forum = 'https://www.reddit.com/r/trains/comments/abc123/valencia/'
  const video = 'https://www.youtube.com/watch?v=faro1234567'
  const calls: string[] = []
  const passages: string[] = []
  const videoStarted = Promise.withResolvers<void>()
  const query = 'Valencia tren horarios'
  let step = 0
  const { app, agent } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      passages.push(...JSON.parse(req.messages[0]!.content).material)
      yield done('Horario verificado [1].')
    } else if (req.tools.length && !step++) yield call('start', { action: 'start',
      jobs: ['reddit', 'youtube'].map(source => ({ ...jobs[1], title: source, source, query, limit: 1 })),
    })
    else yield done('Resumen.')
  })
  t.mock.method(reach, 'run', async (r: Parameters<typeof reach.run>[0]) => {
    calls.push(r.channel + '/' + r.action)
    if (r.action === 'search' && r.channel === 'reddit') await Promise.race([videoStarted.promise, delay(500)])
    if (r.action === 'search' && r.channel === 'youtube') videoStarted.resolve()
    const url = r.channel === 'youtube' ? video : forum
    return { channel: r.channel, action: r.action, status: 'ok',
      items: [{ url, title: 'Valencia', text: r.action === 'search' ? 'Solo índice' : 'Horario confirmado',
        kind: r.action === 'search' ? 'listing' : r.channel === 'youtube' ? 'subtitle' : 'page' }] }
  })
  const main = app.conversations.current(agent.id)
  await app.runtime.turn(main.id, input, { depth: 0 })
  assert.deepEqual(calls.slice(0, 2).sort(), ['reddit/search', 'youtube/search'])
  assert.deepEqual(calls.slice(2).sort(), ['reddit/read', 'youtube/subtitle'])
  assert.equal(passages.length, 2)
  assert(passages.every(text => text.includes('Horario confirmado')))
  const receipt = publicMessage(app.conversations.messages(main.id).find(m => m.toolCallId === 'start')!)
  assert.deepEqual(receipt.helpers?.map(h => h.channel), ['reddit', 'youtube'])
  assert.deepEqual(receipt.researchSources?.map(s => s.url), [forum, video])
})

test('a channel can be researched from a brief and generated queries must pass the usual checks', async t => {
  const terms: string[] = []
  const lookups: string[] = []
  const planners: ChatRequest[] = []
  let step = 0
  const { app, agent, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      const payload = JSON.parse(req.messages[0]!.content)
      if (!payload.material) {
        planners.push(req)
        terms.push(payload.assignment)
        yield done(payload.source === 'youtube' ? 'Valencia tren horarios' : 'Mi contraseña es FakeOnly123!')
      } else yield done('Pendiente de comprobación.')
    } else if (req.tools.length && !step++) yield call('start', {
      action: 'start', jobs: [{ ...jobs[0], source: 'youtube' }, { ...jobs[1], source: 'reddit' }],
    })
    else yield done('Fin.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async (a: { query: string; source: string }) => {
    lookups.push(a.source + ' ' + a.query)
    return { content: 'Sin resultados', researchSources: [] }
  })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  assert.equal(terms.length, 2)
  assert(planners.every(req => req.agentId === agent.id && req.reasoning === 'high' && (req.maxTokens ?? 0) >= 8192))
  assert.deepEqual(lookups, ['youtube Valencia tren horarios'])
  const saved = app.conversations.messages(chat.id)
  assert.doesNotMatch(JSON.stringify(saved), /FakeOnly123/)
  assert.deepEqual(publicMessage(saved.find(m => m.toolCallId === 'start')!).helpers?.map(h => h.phase), ['partial', 'partial'])
})

test('an invalid assignment cannot erase peers or pass its URL to another reader', async t => {
  const urls = ['uno', 'dos', 'tres', 'cuatro'].map(path => 'https://example.org/' + path)
  let step = 0, active = 0, peak = 0
  const material: string[] = []
  const read: string[] = []
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      material.push(...JSON.parse(req.messages[0]!.content).material)
      yield done('Informe parcial.')
    } else if (req.tools.length && !step++) yield call('start', {
      action: 'start', jobs: [{ ...jobs[0], url: 'https://example.org/inventado' }, { ...jobs[1], urls }],
    })
    else yield done('Fin.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }) => {
    read.push(url)
    peak = Math.max(peak, ++active)
    await delay(url === urls[0] ? 60 : 3)
    active--
    return { content: url, researchSources: url === urls[1] ? [] : [{ url, title: 'Ficha' }] }
  })
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  const saved = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.equal(peak, 2)
  assert.deepEqual(read, urls)
  assert.match(saved.content, /quedaron sin iniciar: el 1, reformúlalo sin datos privados\./)
  assert.doesNotMatch(saved.content, /inventado/)
  assert.equal(material.length, 3)
  assert(material.every((text, i) => text.startsWith('[' + (i + 1) + '] ' + urls[i ? i + 1 : 0])))
  const helper = publicMessage(saved).helpers![0]!
  assert.equal(helper.phase, 'partial')
  assert.equal(helper.sources, 3)
  assert.deepEqual(helper.reading, { checked: 4, total: 4 })
})

test('review collects a result that arrived during generation without waiting for a slow peer', { timeout: 6000 }, async t => {
  const first = Promise.withResolvers<void>()
  const last = Promise.withResolvers<void>()
  let step = 0, collectedEarly = false
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      const fast = JSON.parse(req.messages[0]!.content).assignment === jobs[0]!.brief
      await (fast ? first : last).promise
      yield done(fast ? 'Primera conclusión.' : 'Segunda conclusión.')
    } else if (req.tools.length && ++step === 1) yield call('start', { action: 'start', jobs })
    else if (req.tools.length && step === 2) {
      first.resolve()
      const completed = () => app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')?.content.includes('Primera conclusión.')
      while (!completed()) await delay(5)
      yield call('collect', { action: 'review' })
    } else {
      const receipt = req.messages.find(m => m.role === 'tool' && m.content.includes('Primera conclusión.'))
      if (step === 3) collectedEarly = !!receipt && !receipt.content.includes('Segunda conclusión.')
      last.resolve()
      yield done('Conclusión.')
    }
  })
  const fallback = setTimeout(last.resolve, 3000)
  try {
    await app.runtime.turn(chat.id, input, { depth: 0 })
    assert(collectedEarly)
    const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
    assert.match(receipt.content, /Segunda conclusión/)
  } finally { clearTimeout(fallback) }
})

test('a stopped helper withdraws both queued pages and its peers keep all shared reading slots', { timeout: 8000 }, async t => {
  const urls = Array.from({ length: 8 }, (_, i) => 'https://example.org/lectura/' + i)
  const group = Array.from({ length: 4 }, (_, i) => ({
    title: 'Etapa ' + i, brief: 'Compara las dos alternativas.', urls: urls.slice(i * 2, i * 2 + 2),
  }))
  const busy = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const requests: string[] = []
  let step = 0, active = 0, peak = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Leído.')
    else if (req.tools.length && ++step === 1) yield call('start', { action: 'start', jobs: group })
    else if (req.tools.length && step === 2) {
      await busy.promise
      yield call('cancel', { action: 'stop', id: 4 })
    } else {
      finish.resolve()
      yield done('Fin.')
    }
  })
  t.mock.method(app.providers, 'readingCapacity', () => 4)
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }) => {
    requests.push(url)
    peak = Math.max(peak, ++active)
    if (requests.length === 5) busy.resolve()
    await finish.promise
    active--
    return { content: 'Lectura', researchSources: [{ url, title: 'Ficha' }] }
  })
  const fallback = setTimeout(() => { busy.resolve(); finish.resolve() }, 4000)
  try {
    await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
    assert.equal(peak, 5)
    assert.deepEqual(requests.sort(), urls.slice(0, 6))
    const receipt = publicMessage(app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!)
    assert.deepEqual(receipt.helpers?.map(h => h.phase), ['done', 'done', 'done', 'stopped'])
  } finally { clearTimeout(fallback) }
})

test('redirecting a helper waiting on a different query immediately frees its slot', { timeout: 8000 }, async t => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const searches: string[] = []
  let step = 0, timedOut = false
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      if (req.messages[0]!.content.includes('Equipaje')) release.resolve()
      yield done('Listo.')
    } else if (req.tools.length && ++step === 1) {
      yield call('start', { action: 'start', jobs: jobs.map((job, i) => ({ ...job, query: i ? 'Horario de tren' : 'Precio del tren' })) })
    } else if (req.tools.length && step === 2) {
      await started.promise
      yield call('redirect', { action: 'redirect', id: 2, jobs: [{ title: 'Maletas', brief: 'Equipaje que conviene llevar.' }] })
    } else yield done('Informe.')
  })
  t.mock.method(app.providers, 'readingCapacity', () => 2)
  t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async ({ query }: { query: string }) => {
    searches.push(query)
    started.resolve()
    await release.promise
    return { content: 'Sin datos', researchSources: [] }
  })
  const fallback = setTimeout(() => { timedOut = true; release.resolve() }, 3500)
  try {
    await app.runtime.turn(chat.id, input, { depth: 0 })
    assert.equal(timedOut, false, 'the replacement was stuck behind the unrelated search')
    assert.deepEqual(searches, ['Precio del tren'])
    const receipt = publicMessage(app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!)
    assert.deepEqual(receipt.helpers?.map(h => [h.phase, h.revision]), [['partial', 0], ['done', 1]])
  } finally { clearTimeout(fallback); release.resolve() }
})

test('stopping the first of two analysts keeps their single in-flight query alive', { timeout: 8000 }, async t => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const url = 'https://example.org/horarios'
  const researchSources = [{ url, title: 'Horarios' }]
  let step = 0, searches = 0, cancelled = false
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Leído.')
    else if (req.tools.length && ++step === 1) {
      yield call('start', { action: 'start', jobs: jobs.map(job => ({ ...job, query: 'Horario de tren' })) })
    } else if (req.tools.length && step === 2) {
      await started.promise
      yield call('stop', { action: 'stop', id: 1 })
    } else {
      release.resolve()
      yield done('Resumen.')
    }
  })
  t.mock.method(app.providers, 'readingCapacity', () => 2)
  t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async (_args: unknown, { signal }: { signal: AbortSignal }) => {
    searches++
    started.resolve()
    await release.promise
    cancelled ||= signal.aborted
    signal.throwIfAborted()
    return { content: 'Listado', searchUrls: [url], researchSources }
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async () => ({ content: 'Lectura', researchSources }))
  try {
    await app.runtime.turn(chat.id, input, { depth: 0 })
    assert.equal(searches, 1)
    assert.equal(cancelled, false)
    const receipt = publicMessage(app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!)
    assert.deepEqual(receipt.helpers?.map(h => [h.phase, h.sources]), [['stopped', 0], ['done', 1]])
  } finally { release.resolve() }
})

test('Faro can hand off a complete deliverable while preparing a different part itself', async t => {
  const draft = 'Texto de la convocatoria. '.repeat(105) + 'Cierre de la convocatoria.'
  let steps = 0, received = false
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      assert.match(req.system, /finished work/)
      assert.deepEqual(req.tools, [])
      assert.ok(req.maxTokens! > 1000)
      yield done(draft)
    } else if (req.tools.length && !steps++) {
      yield call('start', { action: 'start', jobs: [{ title: 'Convocatoria', brief: 'Redacta el texto para los vecinos.', deliverable: true }] })
    } else if (req.tools.length) {
      received = req.messages.some(m => m.content.includes(draft))
      yield done(received ? 'La agenda y el texto están listos.' : 'Estoy preparando la agenda.')
    } else yield done('')
  })
  await app.runtime.turn(chat.id, { ...input, text: 'Quiero la agenda de la reunión y la convocatoria completa.' }, { depth: 0 })
  const message = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.equal(publicMessage(message).helpers?.[0]?.deliverable, true)
  assert.equal(publicMessage(message).helpers?.[0]?.phase, 'done')
  assert(received)
  assert(!JSON.stringify(publicMessage(message).helpers).includes('Cierre de la convocatoria'))
})

test('a burst can delegate a single deliverable and its original links survive, without guessed ones', async t => {
  const url = 'https://example.org/encuentro'
  const first = { ...input, text: 'Redacta una invitación con el enlace ' + url }
  const last = { ...input, text: 'En dos líneas para los vecinos.' }
  let steps = 0, brief = ''
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      brief = JSON.parse(req.messages[0]!.content).request
      yield done('Os esperamos. [Registro](' + url + '). Más información en https://inventado.invalid/')
    } else if (req.tools.length && !steps++) {
      yield call('start', { action: 'start', jobs: [{ title: 'Invitación', brief: 'Prepara la invitación.', deliverable: true }] })
    } else yield done('Texto revisado.')
  })
  await app.runtime.turn(chat.id, { ...last, coalesced: [first, last] }, { depth: 0 })
  assert.equal(brief, first.text + '\n\n' + last.text)
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.ok(receipt.content.includes('[Registro](' + url + ')'))
  assert.doesNotMatch(receipt.content, /inventado|Sin fuentes/)
  assert.equal(publicMessage(receipt).helpers?.[0]?.phase, 'partial')
})

test('a withdrawn part of a burst invalidates the entire assignment before it can be delegated', async t => {
  const first = { ...input, text: 'Dibuja un plan de trabajo' }
  const last = { ...input, text: 'Solo para esta semana.' }
  let steps = 0, calls = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) calls++
    if (req.tools.length && !steps++) {
      assert(req.tools.some(t => t.name === 'parallel_work'))
      const root = app.conversations.messages(chat.id).find(m => m.content === first.text)!
      app.conversations.updateMessage(root.id, { hidden: true })
      yield call('start', { action: 'start', jobs: [jobs[0]] })
    } else yield done('Listo.')
  })
  await app.runtime.turn(chat.id, { ...last, coalesced: [first, last] }, { depth: 0 })
  assert.equal(calls, 0)
  assert(!app.conversations.messages(chat.id).some(m => m.meta?.helpers))
})

test('a new assignment received during direct reads can delegate without restoring the old request', { timeout: 12000 }, async t => {
  const opening = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>()
  const text = 'Prepara también la invitación a los vecinos.'
  let steps = 0
  const briefs: string[] = []
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      assert.deepEqual(req.tools, [])
      briefs.push(JSON.parse(req.messages[0]!.content).request)
      yield done('Te esperamos en la reunión de vecinos.')
    } else if (req.interlude) yield done('Me ocupo de la invitación.')
    else if (!req.tools.length) yield done('')
    else if (++steps === 1) {
      opening.resolve()
      await proceed.promise
      yield done('', ['a', 'b'].map(id => ({
        id, name: 'web_fetch', arguments: JSON.stringify({ url: 'https://example.org/' + id }),
      })))
    } else if (steps === 2) {
      yield call('write', { action: 'start', jobs: [{ title: 'Invitación', brief: 'Redacta dos líneas.', deliverable: true }] })
    } else yield done('Informe e invitación listos.')
  })
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async () => ({ content: 'Lectura de prueba.' }))
  app.runtime.send(chat.id, { ...input, text: input.text + ' https://example.org/a https://example.org/b', delivery: 'queue' })
  try {
    await opening.promise
    app.runtime.send(chat.id, { text, source: 'iphone', delivery: 'queue' })
    proceed.resolve()
    for (let i = 0; i < 500 && app.runtime.isRunning(chat.id); i++) await delay(10)
    assert.equal(app.runtime.isRunning(chat.id), false)
    assert.deepEqual(briefs, [text])
    assert.equal(app.conversations.lastDirectHumanId(chat.id), undefined)
    const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'write')!
    assert.match(receipt.content, /reunión de vecinos/)
    assert.equal(app.approvals.list().length, 0)
  } finally {
    proceed.resolve()
    if (app.runtime.isRunning(chat.id)) app.runtime.stop(chat.id)
  }
})

test('a failed final helper card write cannot leave the supervisor waiting forever', { timeout: 6000 }, async t => {
  let step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      await delay(100)
      yield done('Coste estimado para el tren')
    } else if (req.tools.length) {
      if (++step === 1) yield call('start', { action: 'start', jobs: [jobs[0]] })
      else if (step === 2) yield done('Respuesta temprana')
      else yield done('Comparación terminada.')
    } else yield done('')
  })
  const update = app.conversations.updateMessage.bind(app.conversations)
  let rejected = false
  t.mock.method(app.conversations, 'updateMessage', (...args: Parameters<typeof update>) => {
    const helpers = args[1].meta?.helpers as { phase: string }[] | undefined
    if (!rejected && helpers?.some(h => h.phase === 'done')) {
      rejected = true
      throw new Error('Synthetic failure writing a helper card')
    }
    return update(...args)
  })
  const answer = await app.runtime.turn(chat.id, input, { depth: 0, signal: AbortSignal.timeout(3000) })
  assert.equal(rejected, true)
  assert.equal(answer, 'Comparación terminada.')
})
