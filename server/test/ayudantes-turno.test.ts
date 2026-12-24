import assert from 'node:assert/strict'
import { afterEach, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatMessage, ChatRequest, StreamEvent } from '../src/providers/types.ts'
import type { ToolResult } from '../src/tools/types.ts'
import { publicMessage } from '../src/agents/conversations.ts'
import { ResearchReads } from '../src/tools/research-reads.ts'
import { reach, webTools } from '../src/tools/web.ts'
import { publicIndex, silentIndex } from './support/public-index.ts'
import { archived, articleHtml, publicWeb } from './support/public-web.ts'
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

test('a short answer runs alone, a repeated job starts once and private sessions omit the tool', async t => {
  let workers = 0
  const advertised: boolean[] = []
  const { app, agent, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) workers++
    if (req.tools.length) {
      advertised.push(req.tools.some(t => t.name === 'parallel_work'))
      if (advertised.length === 2) {
        yield call('start', { action: 'start', jobs: [jobs[0], jobs[0]] })
        return
      }
    }
    yield done('De acuerdo.')
  })
  const priv = app.conversations.create(agent.id, 'chat', '', true)
  await app.runtime.turn(chat.id, { text: 'Hola', source: 'mac' }, { depth: 0 })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  await app.runtime.turn(priv.id, input, { depth: 0 })
  assert.equal(workers, 1)
  assert.deepEqual([advertised[0], advertised.at(-1)], [true, false])
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.match(receipt.content, /no empezaron, por su orden: 2 \(repite otro encargo\)/)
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
  const found = publicIndex(t, () => [{ title: 'Viaje a Valencia', url, text: 'Índice' }])
  const run = t.mock.method(reach, 'run', async (_: Parameters<typeof reach.run>[0]) => ({
    status: 'ok',
    items: [{ title: 'Viaje a Valencia', url, kind: 'subtitle', text: 'Estudio de movilidad' }],
  }))
  const result = await app.runtime.turn(main.id, { ...input, source: 'iphone' }, { depth: 0 })
  assert.deepEqual(found.mock.calls.map(c => c.arguments[0].channel), ['web', 'people', 'reddit'])
  assert.deepEqual(run.mock.calls.map(c => c.arguments[0].action), ['subtitle'])
  assert.equal(result, 'Revisado.')
  const receipt = app.conversations.messages(main.id).find(m => m.toolCallId === 'start')!
  assert.match(receipt.content, /Reddit: los buscadores no conocen ningún hilo sobre esto\./, 'the supervisor knows what the helper has from Reddit')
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
    const asides: ChatRequest[] = []
    const { app, chat } = await scenario(t, async function* (req) {
      if (req.auxiliaryRead) yield done('Resultado comprobado.')
      else if (req.interlude) {
        asides.push(req)
        yield done(++replies === 1 ? 'Son 373.' : 'Ceiba.')
      }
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
      // The second begins as the first did, up to where the work was told: a model of hers goes on reading from there.
      const [first, second] = asides
      assert.equal(second!.system, first!.system)
      assert.deepEqual(second!.messages.slice(0, first!.messages.length - 2), first!.messages.slice(0, -2))
      assert(first!.messages.length > 2)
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

test('two helpers who look for the same thing are one search, and both review its pages', async t => {
  let step = 0
  const material: string[] = []
  const { app, agent } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      material.push(JSON.parse(req.messages[0]!.content).material.join('\n'))
      yield done('Resultado.')
    } else if (req.tools.length && !step++) yield call('start', {
      action: 'start', jobs: jobs.map(job => ({ ...job, query: 'Trenes Valencia horarios' })),
    })
    else yield done('Informe.')
  })
  const url = 'https://example.org/trenes'
  const found = publicIndex(t, async ({ channel }) => {
    await delay(30)
    return channel === 'web' ? [{ url, title: 'Trenes', text: 'Índice' }] : []
  })
  const web = publicWeb(t, () => ({ body: articleHtml('Trenes de Valencia') }))
  const main = app.conversations.current(agent.id)
  await app.runtime.turn(main.id, input, { depth: 0 })
  const receipt = app.conversations.messages(main.id).find(m => m.toolCallId === 'start')!
  assert.deepEqual(found.mock.calls.map(c => c.arguments[0].channel), ['web', 'people', 'reddit'])
  assert.deepEqual(web.urls(), [url])
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => h.sources), [1, 1])
  assert(material.length === 2 && material.every(text => text.startsWith('[1] ' + url) && text.includes('operating conditions')))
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

test('a shared page survives one reader stopping, releases the last reader, and never retains failures', async t => {
  const pages = new ResearchReads()
  const read = (key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<ToolResult>, refresh = false) =>
    pages.share(key, signal, load, result => !!result.researchSources?.length, refresh)
  let calls = 0
  const result = { content: 'Leído', researchSources: [{ url: 'https://example.org/', title: 'Ruta' }] }
  const ready = Promise.withResolvers<void>()
  let shared: AbortSignal | undefined
  const load = async (signal: AbortSignal) => {
    calls++
    shared = signal
    await ready.promise
    return result
  }
  const first = new AbortController(), second = new AbortController()
  const a = read('page', first.signal, load)
  const b = read('page', second.signal, load)
  first.abort()
  await assert.rejects(a, { name: 'AbortError' })
  assert.equal(shared!.aborted, false)
  ready.resolve()
  assert.equal(await b, result)
  assert.equal(await read('page', second.signal, load), result)
  const helper = pages.fork()
  helper.asked = 'otra cosa'
  assert.equal(await helper.share('page', second.signal, load, () => true), result)
  assert.equal(pages.asked, undefined, 'a helper looks for something else in the same pages')
  assert.equal(calls, 1)
  await read('retry', second.signal, async () => ({ content: 'Sin datos', researchSources: [] }))
  assert.equal(await read('retry', second.signal, load), result)
  assert.equal(calls, 2)
  await read('page', second.signal, load, true)
  assert.equal(calls, 3)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 16 * 60_000)
  await read('page', second.signal, load)
  assert.equal(calls, 4, 'a reading of long ago is asked again')
  pages.clear()
  await read('page', second.signal, load)
  assert.equal(calls, 5, 'and so is any after a pause')
  const canceled = read('pending', second.signal, async signal => {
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
      // How the work stands is said right before what she asks, and her words stay last.
      assert.deepEqual(req.messages.slice(-2).map(m => m.role), ['assistant', 'user'])
      assert.match(req.messages.at(-2)!.content, /Ya recibí el resultado de una lectura de página/)
      assert.match(req.messages.at(-1)!.content, /^Solo la primera página\. Deja la terminal\./)
      assert.doesNotMatch(req.system, /Ya recibí|browser_open|browser_click|ask_person|payment_authorize/)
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
  // Of a long chat it has the summary, without the skills and words kept in view for the work.
  const folded = { ...chat, summary: 'Hablamos del proyecto Olivo.', summaryUntil: service.messages(chat.id).at(-1)!.seq }
  const [before, , ...rest] = await service.providerHistory(folded, false, Infinity, undefined, 'interlude')
  assert.match(before!.content, /Hablamos del proyecto Olivo\.\n<\/resumen_de_la_conversación_anterior>$/)
  assert.deepEqual(rest, [])
  assert.match((await service.providerHistory(folded, false))[0]!.content, /anterior>\n\n[\s\S]*¿Cómo se llama\? Omite la ruta Sur\./)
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
    assert.match(questions[0]!.messages.at(-2)!.content, /2 lecturas/)
    assert.deepEqual(messages.filter(m => m.source === 'during-work').map(m => m.content), ['Niebla'])
    assert.equal(messages.at(-1)?.content, 'Informe para 28.')
    assert(!messages.some(m => m.content === 'Informe obsoleto.'))
    assert.equal(calls, 2)
  } finally {
    if (app.runtime.isRunning(chat.id)) app.runtime.stop(chat.id)
  }
})

test('a short page leaves its room to the long ones, of which the analyst gets the part about its question', async t => {
  const urls = ['https://example.org/rutas', 'https://example.org/obras', 'https://example.org/estaciones']
  const filler = 'Texto sobre otros asuntos de la comarca. '
  const bodies = [
    '# Rutas\nhttps://example.org/rutas\n\n' + filler.repeat(420) + 'Las rutas en tren salen el domingo a las ocho. ' + filler.repeat(40),
    'Obras en la línea.',
    '# Estaciones\nhttps://example.org/estaciones\n\n' + '🌅'.repeat(9000) + ' Compara las rutas: el tren abre el andén a las siete. ' + '🌅'.repeat(3000),
  ]
  let material: string[] = [], step = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      material = JSON.parse(req.messages[0]!.content).material
      yield done('El horario coincide con la apertura.')
    } else if (req.tools.length && !step++) yield call('start', { action: 'start', jobs: [{ ...jobs[1], urls }] })
    else yield done('Informe.')
  })
  const asked: string[] = []
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url, find }: { url: string; find: string }) => {
    asked.push(find)
    return { content: bodies[urls.indexOf(url)], researchSources: [{ url, title: 'Ruta' }] }
  })
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  assert.deepEqual(asked, urls.map(() => jobs[1]!.brief), 'a page is read for what the job asks')
  assert.equal(material.length, urls.length)
  const parts = material.map((s, i) => {
    assert(s.startsWith('[' + (i + 1) + '] ' + urls[i] + '\n'))
    return s.slice(s.indexOf('\n') + 1)
  })
  assert.match(parts[0]!, /^# Rutas\n[\s\S]*salen el domingo a las ocho/)
  assert.equal(parts[1], bodies[1])
  assert.match(parts[2]!, /^# Estaciones\n[\s\S]*abre el andén a las siete/)
  assert(parts[0]!.length > 10_000 && parts[2]!.length > 10_000)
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

test('the jobs that fit in what the group may read start, and the others are told what is left', async t => {
  const urls = Array.from({ length: 10 }, (_, i) => 'https://example.org/plan/' + i)
  const group = Array.from({ length: 18 }, (_, i) => ({ title: 'Ruta ' + i, brief: 'Evalúa la ruta ' + i, ...(i < 9 ? { urls } : {}) }))
  let workers = 0, turns = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) workers++
    if (req.tools.length && !turns++) yield call('large', { action: 'start', jobs: group })
    else yield done('Otro plan.')
  })
  const fetch = t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }) => ({ content: 'Ficha', researchSources: [{ url, title: 'Plan' }] }))
  await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'large')!
  assert.equal(publicMessage(receipt).helpers?.filter(h => h.phase === 'done').length, 16)
  assert.equal(fetch.mock.callCount(), 80)
  assert.equal(workers, 16)
  assert.match(receipt.content, /9 \(pide 10 páginas y al grupo le quedan 0\), 18 \(ya no caben más de 16 en este turno\)/)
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
  silentIndex(t)
  t.mock.method(reach, 'run', async (r: Parameters<typeof reach.run>[0]) => {
    read.push(r.url!)
    return { status: 'ok', items: [{ title: 'Valencia', url: r.url!, kind: 'subtitle', text: 'Estudio de movilidad' }] }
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
  publicIndex(t, async ({ channel }) => {
    if (channel !== 'reddit') return []
    calls.push('reddit/search')
    await Promise.race([videoStarted.promise, delay(500)])
    return [{ url: forum, title: 'Valencia', text: 'Solo índice' }]
  })
  publicWeb(t, call => {
    calls.push(call.host)
    return archived(call, 'abc123', [{ id: 'def456', text: 'Horario confirmado' }], { title: 'Valencia' })
  })
  t.mock.method(reach, 'run', async (r: Parameters<typeof reach.run>[0]) => {
    calls.push('youtube/' + r.action)
    if (r.action === 'search') videoStarted.resolve()
    return { status: 'ok',
      items: [{ url: video, title: 'Valencia', text: r.action === 'search' ? 'Solo índice' : 'Horario confirmado', kind: r.action === 'search' ? 'listing' : 'subtitle' }] }
  })
  const main = app.conversations.current(agent.id)
  await app.runtime.turn(main.id, input, { depth: 0 })
  assert.deepEqual(calls.slice(0, 2).sort(), ['reddit/search', 'youtube/search'])
  // The search opened the thread already: its reader asks nobody again.
  assert.deepEqual(calls.slice(2).sort(), [...Array(2).fill('arctic-shift.photon-reddit.com'), 'youtube/subtitle'])
  assert.equal(passages.filter(text => text.includes('Horario confirmado')).length, 2)
  const receipt = publicMessage(app.conversations.messages(main.id).find(m => m.toolCallId === 'start')!)
  assert.deepEqual(receipt.helpers?.map(h => h.channel), ['reddit', 'youtube'])
  assert.deepEqual(receipt.researchSources?.map(s => s.url), [forum, video])
})

test('a job that cannot start says why, and one with private words never reaches an index', async t => {
  let step = 0, workers = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) workers++
    if (req.tools.length && !step++) yield call('start', { action: 'start', jobs: [
      { ...jobs[0], source: 'youtube' }, { ...jobs[1], query: 'mi contraseña es Fake0nly123!' }, { title: 'Sin instrucciones' }, jobs[1],
    ] })
    else yield done('Fin.')
  })
  const search = t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async () => ({ content: '' }))
  await app.runtime.turn(chat.id, input, { depth: 0 })
  assert.equal(search.mock.callCount(), 0)
  assert.equal(workers, 1)
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.match(receipt.content, /1 \(falta query\), 2 \(lleva datos que no pueden salir de este chat\), 3 \(necesita un title corto/)
  assert.doesNotMatch(receipt.content, /Fake0nly/)
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => [h.id, h.phase]), [[1, 'done']])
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
  assert.equal(peak, urls.length)
  assert.deepEqual(read, urls)
  assert.match(saved.content, /1 \(una dirección no es exactamente una de tu persona o de lo ya leído\)/)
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

test('a stopped helper drops the pages it was reading and its peers go on with theirs', { timeout: 8000 }, async t => {
  const urls = Array.from({ length: 8 }, (_, i) => 'https://example.org/lectura/' + i)
  const group = Array.from({ length: 4 }, (_, i) => ({
    title: 'Etapa ' + i, brief: 'Compara las dos alternativas.', urls: urls.slice(i * 2, i * 2 + 2),
  }))
  const busy = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const signals = new Map<string, AbortSignal>()
  let step = 0, dropped: string[] = []
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Leído.')
    else if (req.tools.length && ++step === 1) yield call('start', { action: 'start', jobs: group })
    else if (req.tools.length && step === 2) {
      await busy.promise
      yield call('cancel', { action: 'stop', id: 4 })
    } else {
      if (step === 3) dropped = urls.filter(url => signals.get(url)!.aborted)
      finish.resolve()
      yield done('Fin.')
    }
  })
  // The model has one place: looking for something does not take it.
  t.mock.method(app.providers, 'readingCapacity', () => 1)
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async ({ url }: { url: string }, { signal }: { signal: AbortSignal }) => {
    signals.set(url, signal)
    if (signals.size === urls.length) busy.resolve()
    await finish.promise
    return { content: 'Lectura', researchSources: [{ url, title: 'Ficha' }] }
  })
  const fallback = setTimeout(() => { busy.resolve(); finish.resolve() }, 4000)
  try {
    await app.runtime.turn(chat.id, { ...input, text: input.text + ' ' + urls.join(' ') }, { depth: 0 })
    assert.deepEqual([...signals.keys()].sort(), urls, 'all were being read at once')
    assert.deepEqual(dropped, urls.slice(6))
    const receipt = publicMessage(app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!)
    assert.deepEqual(receipt.helpers?.map(h => h.phase), ['done', 'done', 'done', 'stopped'])
  } finally { clearTimeout(fallback) }
})

test('a search takes neither the turn of another one nor a place with the model', { timeout: 8000 }, async t => {
  const release = Promise.withResolvers<void>()
  const searches: string[] = []
  let step = 0, late = false
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      if (req.messages[0]!.content.includes('Equipaje')) release.resolve()
      yield done('Listo.')
    } else if (req.tools.length && ++step === 1) {
      yield call('start', { action: 'start', jobs: jobs.map((job, i) => ({ ...job, query: i ? 'Horario de tren' : 'Precio del tren' })) })
    } else if (req.tools.length && step === 2) {
      yield call('redirect', { action: 'redirect', id: 2, jobs: [{ title: 'Maletas', brief: 'Equipaje que conviene llevar.' }] })
    } else yield done('Informe.')
  })
  t.mock.method(app.providers, 'readingCapacity', () => 1)
  t.mock.method(webTools.find(s => s.name === 'web_search')!, 'run', async ({ query }: { query: string }) => {
    searches.push(query)
    await release.promise
    return { content: 'Sin datos', researchSources: [] }
  })
  const fallback = setTimeout(() => { late = true; release.resolve() }, 3500)
  try {
    await app.runtime.turn(chat.id, input, { depth: 0 })
    assert.equal(late, false, 'the replacement was stuck behind the search of another')
    assert.deepEqual(searches, ['Precio del tren', 'Horario de tren'])
    const receipt = publicMessage(app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!)
    assert.deepEqual(receipt.helpers?.map(h => [h.phase, h.revision]), [['partial', 0], ['done', 1]])
  } finally { clearTimeout(fallback); release.resolve() }
})

test('stopping the first of two who share a search leaves it to the other', { timeout: 8000 }, async t => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const url = 'https://example.org/horarios'
  let step = 0
  const { app, agent } = await scenario(t, async function* (req) {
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
  const found = publicIndex(t, async ({ channel }) => {
    started.resolve()
    await release.promise
    return channel === 'web' ? [{ url, title: 'Horarios', text: 'Índice' }] : []
  })
  publicWeb(t, () => ({ body: articleHtml('Horarios de tren') }))
  const main = app.conversations.current(agent.id)
  try {
    await app.runtime.turn(main.id, input, { depth: 0 })
    assert.equal(found.mock.callCount(), 3)
    const receipt = publicMessage(app.conversations.messages(main.id).find(m => m.toolCallId === 'start')!)
    assert.deepEqual(receipt.helpers?.map(h => [h.phase, h.sources]), [['stopped', 0], ['done', 1]])
  } finally { release.resolve() }
})

test('a helper that spends its room thinking gets a second try and, failing that, says so', async t => {
  const caps: (number | undefined)[] = []
  let step = 0
  const cut = (content: string): StreamEvent => ({ ...done(content), finishReason: 'length' } as StreamEvent)
  const { app, agent, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      caps.push(req.maxTokens)
      const { assignment, output } = JSON.parse(req.messages[0]!.content)
      if (assignment === 'Redacta la guía.') yield cut('Primera parte de la guía')
      else if (assignment === jobs[1]!.brief) yield cut('')
      else yield output.startsWith('Two') ? done('Unos 60 kWh.') : cut('Se necesit')
    } else if (req.tools.length && step++ % 2 === 0) yield call('start' + step, { action: 'start', jobs: [...jobs, { title: 'Guía', brief: 'Redacta la guía.', deliverable: true }] })
    else yield done('Informe.')
  })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start1')!
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => h.phase), ['done', 'failed', 'partial'])
  assert.deepEqual(caps, Array(5).fill(8192), 'two tries for each note, and one for the work that did arrive')
  assert.match(receipt.content, /Unos 60 kWh/)
  assert.match(receipt.content, /\(failed\)\nAgotó su espacio sin terminar de escribir\./)
  assert.match(receipt.content, /Entrega incompleta por extensión\.\nEntrega para tu revisión:\nPrimera parte de la guía…/)
  caps.length = 0
  app.agents.update(agent.id, { reasoning: 'off' })
  await app.runtime.turn(chat.id, input, { depth: 0 })
  assert.deepEqual([...new Set(caps)].sort(), [8192, 900], 'without thinking, a note needs little')
})

test('a long order keeps its helpers in its later rounds, with every page that its person gave', async t => {
  const url = 'https://example.org/plano'
  const offered: boolean[] = []
  let request = ''
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) {
      request = JSON.parse(req.messages[0]!.content).request
      yield done('Plano leído.')
    } else if (req.tools.length) {
      const n = offered.push(req.tools.some(t => t.name === 'parallel_work'))
      // The first round reaches its ceiling with work to do.
      if (n <= 4) yield done('', [{ id: 'note' + n, name: 'tasks_list', arguments: '{}' }])
      else if (n === 5) yield call('later', { action: 'start', jobs: [{ ...jobs[1], url }] })
      else yield done('Terminado.')
    } else yield done('')
  })
  app.db.setSetting('turn.maxSteps', 4)
  t.mock.method(webTools.find(s => s.name === 'web_fetch')!, 'run', async () => ({ content: 'Plano', researchSources: [{ url, title: 'Plano' }] }))
  const first = { ...input, text: 'Prepara el viaje con el plano de ' + url }, last = { ...input, text: 'Con todos los trenes.' }
  app.runtime.send(chat.id, { ...last, coalesced: [first, last] })
  for (let i = 0; i < 500 && (app.runtime.isRunning(chat.id) || offered.length < 6); i++) await delay(10)
  assert(offered.length >= 6 && offered.every(Boolean))
  assert.equal(request, first.text + '\n\n' + last.text)
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'later')!
  assert.deepEqual(publicMessage(receipt).helpers?.map(h => [h.phase, h.sources]), [['done', 1]])
})

test('after a crash the receipt says that its helpers stopped, and the turn that goes on can open others', async t => {
  let step = 0, before = ''
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done('Horario encontrado.')
    else if (req.tools.length && !step++) {
      before = req.messages.find(m => m.toolCallId === 'start')!.content
      yield call('again', { action: 'start', jobs: [jobs[1]] })
    } else yield done('Informe.')
  })
  const order = app.conversations.add(chat.id, { role: 'user', content: input.text, source: 'mac' })
  app.conversations.add(chat.id, { role: 'assistant', content: '', toolCalls: [{ id: 'start', name: 'parallel_work', arguments: '{}' }] })
  const receipt = app.conversations.add(chat.id, { role: 'tool', toolName: 'parallel_work', toolCallId: 'start',
    content: 'Notas de trabajo.\n\n#1 Energía (done)\nUnos 60 kWh.\n\n#2 Tiempos (reading)\n\nSiguen en marcha. Avanza por tu cuenta o usa parallel_work con review para recoger novedades.',
    meta: { helpers: [{ id: 1, title: 'Energía', phase: 'done', sources: 0, revision: 0 }, { id: 2, title: 'Tiempos', phase: 'reading', sources: 0, revision: 0 }] } })
  const at = new Date(Date.now() - 5000).toISOString()
  app.db.insert('run_queue', { id: 'rq_cut', conversation_id: chat.id, kind: 'person', input: JSON.stringify({ text: input.text, source: 'mac', messageId: order.id }),
    opts: JSON.stringify({ depth: 0, humanMessageId: order.id }), state: 'running', started_at: at, created_at: at })
  app.runtime.recover()
  for (let i = 0; i < 500 && (app.runtime.isRunning(chat.id) || step < 2); i++) await delay(10)
  assert.match(before, /#1 Energía \(done\)\nUnos 60 kWh\.\n\n#2 Tiempos \(stopped\)/)
  assert.doesNotMatch(before, /Siguen en marcha|review/)
  assert.deepEqual(publicMessage(app.conversations.message(receipt.id)!).helpers?.map(h => h.phase), ['done', 'stopped'])
  const next = app.conversations.messages(chat.id).find(m => m.toolCallId === 'again')!
  assert.deepEqual(publicMessage(next).helpers?.map(h => h.phase), ['done'])
})

test('whoever reviews the work of a helper is told what it quotes and is not in what it read', async t => {
  const url = 'https://example.org/telescopio'
  let steps = 0
  const { app, chat } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done(`La ficha dice «the station recorded steady operating conditions» [1], y añade que «es el mejor telescopio de toda la historia» [1].\n\nTitúlalo «Una noche con el Vega en el balcón».`)
    else if (req.tools.length && !steps++) yield call('start', { action: 'start', jobs: [{ title: 'Ficha', brief: 'Redacta la ficha.', url, deliverable: true }] })
    else yield done('Listo.')
  })
  publicWeb(t, () => ({ body: articleHtml('Telescopio', Array(4).fill('The station recorded steady operating conditions during the whole night. '.repeat(4)).join('</p><p>')) }))
  await app.runtime.turn(chat.id, { ...input, text: 'Prepara la ficha de ' + url }, { depth: 0 })
  const receipt = app.conversations.messages(chat.id).find(m => m.toolCallId === 'start')!
  assert.equal(publicMessage(receipt).helpers?.[0]?.phase, 'done')
  assert.match(receipt.content, /\nVa entre comillas y no está así en lo leído: «es el mejor telescopio de toda la historia»\.\n/)
})

test('a finished work keeps the comment it cites, and that comment opens as it was read', async t => {
  const thread = 'https://www.reddit.com/r/telescopes/comments/abc123/vega/'
  const comment = thread + 'def456/', invented = thread + 'zzz999/'
  let steps = 0
  const { app, agent } = await scenario(t, async function* (req) {
    if (req.auxiliaryRead) yield done(`Según [u/orilla](${comment}), aguanta el frío. Otro dice que no (${invented}).`)
    else if (req.tools.length && !steps++) yield call('start', { action: 'start', jobs: [
      { title: 'Opiniones', brief: 'Redacta qué dice la gente del telescopio.', query: 'telescopio frío', source: 'reddit', deliverable: true },
    ] })
    else yield done('Listo.')
  })
  publicIndex(t, ({ channel }) => channel === 'reddit' ? [{ url: thread, title: 'Vega en el balcón', text: 'Índice' }] : [])
  publicWeb(t, call => archived(call, 'abc123', [{ id: 'def456', text: 'El telescopio aguanta el frío sin problema.', votes: 41 }]))
  const main = app.conversations.current(agent.id)
  await app.runtime.turn(main.id, input, { depth: 0 })
  const receipt = app.conversations.messages(main.id).find(m => m.toolCallId === 'start')!
  assert(receipt.content.includes(comment) && !receipt.content.includes(invented))
  assert.deepEqual(publicMessage(receipt).sourceComments, [{ url: comment, author: 'orilla' }])
  assert.deepEqual((receipt.meta!.redditComments as { body: string; votes: number }[]).map(c => [c.body, c.votes]), [['El telescopio aguanta el frío sin problema.', 41]])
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
