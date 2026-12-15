import assert from 'node:assert/strict'
import { afterEach, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { PROVIDERS } from '../src/providers/catalog.ts'
import type { ChatMessage, ChatRequest, StreamEvent } from '../src/providers/types.ts'
import { readingSections } from '../src/tools/read-sections.ts'
import { LocalReadQueue } from '../src/providers/local-read-queue.ts'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'

afterEach(cleanupVisualApps)
const parts = [
  'Norte. La habitación cuesta 83 euros por noche. El desayuno se paga por separado. Cancelación gratuita hasta el martes.',
  'Sur. La habitación cuesta 91 euros por noche. Incluye desayuno continental. La oferta no indica fecha de cancelación.',
  'Este. El hostal cuesta 67 euros por noche. La estación queda a quince minutos andando. Hay un suplemento de 4 euros.',
]
const brief = 'Compara las tres ofertas de alojamiento por sus condiciones y aclara qué falta.'
const done = (message: Pick<ChatMessage, 'content' | 'toolCalls'>): StreamEvent => ({
  type: 'done', finishReason: 'stop', usage: { input: 20, output: 3, cachedInput: 0 }, message: { role: 'assistant', ...message },
})
const call = () => done({ content: '', toolCalls: [{ id: 'read-turn', name: 'read_sections', arguments: '{}' }] })

async function scenario(t: TestContext, id: 'local' | 'deepseek', respond: (req: ChatRequest) => AsyncGenerator<StreamEvent>) {
  const s = visualApp()
  s.app.agents.update(s.agent.id, { provider: id, model: id === 'local' ? 'm' : 'deepseek-flash', reasoning: 'high' })
  t.mock.method(s.app.providers, 'modelInfo', async () => undefined)
  if (id !== 'local') await s.app.providers.configure(id, { apiKey: 'synthetic-fixture' })
  t.mock.method(PROVIDERS.find(p => p.id === id)!, 'chat', respond)
  return s
}

test('the chat reads only its supplied sections through the effective model, in parallel under its spending ledger', async t => {
  const helpers: ChatRequest[] = [], parents: ChatRequest[] = []
  let active = 0, peak = 0
  const { app, chat, agent } = await scenario(t, 'deepseek', async function* (req) {
    if (req.auxiliaryRead) {
      helpers.push(req); peak = Math.max(peak, ++active)
      await delay(25); active--
      yield done({ content: JSON.stringify({excerpts:[req.messages[0]!.content.slice(0,44)]}) })
    } else if (req.tools.length) {
      parents.push(req)
      yield parents.length === 1 ? call() : done({ content: 'Comparación terminada.' })
    } else yield done({ content: '' })
  })
  const other = app.conversations.create(agent.id)
  app.conversations.add(other.id, { role: 'user', content: 'Other conversation canary ZX683', source: 'mac' })
  const tables = () => [app.agents.list().length, app.db.get<{n:number}>('SELECT count(*) AS n FROM conversations')!.n]
  const before = tables()
  const answer = await app.runtime.turn(chat.id, { text: [brief, ...parts].join('\n\n'), source: 'mac' }, { depth: 0 })
  assert.equal(answer, 'Comparación terminada.')
  assert.deepEqual(tables(), before)
  assert.equal(peak, parts.length, 'independent API reads can start together')
  assert.deepEqual(helpers.map(r => r.messages.map(m => m.content)), parts.map(p => [p]))
  assert.equal(parents.length, 2)
  assert(parents[0]!.tools.some(t => t.name === 'read_sections'))
  assert.deepEqual(parents[1]!.tools, parents[0]!.tools)
  for (const r of helpers) {
    assert.equal(r.model, parents[0]!.model); assert.equal(r.reasoning, parents[0]!.reasoning)
    assert.equal(r.agentId, agent.id); assert.deepEqual(r.tools, []); assert.equal(r.toolChoice, 'none')
    assert(!r.system.includes('ZX683')); assert(!r.system.includes(brief))
  }
  const charged = app.db.get<{n:number}>("SELECT count(*) AS n FROM model_spend WHERE state='settled' AND provider=? AND agent_id=? AND output=3", 'deepseek', agent.id)
  assert((charged?.n ?? 0) >= helpers.length + parents.length)
})

test('local readers await a busy model and yield to pending normal requests', async () => {
  const queue = new LocalReadQueue(), events: string[] = []
  const first = await queue.acquire(false)
  const a = queue.acquire(true).then(release => { events.push('reader one'); return release })
  const controller = new AbortController()
  const canceled = queue.acquire(true, controller.signal)
  const b = queue.acquire(true).then(release => { events.push('reader two'); return release })
  controller.abort()
  await assert.rejects(canceled, { name: 'AbortError' })
  const other = await queue.acquire(false); other()
  assert.equal(events.length, 0)
  first()
  const releaseA = await a
  const foreground = queue.acquire(false).then(release => { events.push('foreground'); return release })
  releaseA()
  const releaseForeground = await foreground; releaseForeground()
  const releaseB = await b; releaseB()
  assert.deepEqual(events, ['reader one','foreground','reader two'])
})

test('stop in an incognito chat cancels the running local reader and its queued peers', async t => {
  const began = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>()
  let count = 0
  const { app, agent } = await scenario(t, 'local', async function* (req) {
    if (req.auxiliaryRead) {
      count++; began.resolve()
      try { await delay(4000, undefined, { signal: req.signal }) } finally { aborted.resolve() }
    } else if (req.tools.some(t => t.name === 'read_sections') && !req.messages.some(m => m.role === 'tool')) yield call()
    else yield done({ content: '' })
  })
  const chat = app.conversations.create(agent.id, 'chat', '', true)
  app.runtime.send(chat.id, { text: [brief, ...parts].join('\n\n'), source: 'mac' })
  await Promise.race([began.promise, delay(2000).then(() => { throw Error('No local reader started') })])
  app.runtime.stop(chat.id)
  await aborted.promise
  for (let i=0; i<50 && app.runtime.isRunning(chat.id); i++) await delay(5)
  assert.equal(count, 1)
  assert(!app.runtime.isRunning(chat.id))
  assert.equal(app.db.get<{n:number}>('SELECT count(*) AS n FROM agent_tasks')!.n, 0)
  assert(!app.conversations.messages(chat.id).some(m => m.role === 'tool' && m.content.includes('Nota:')))
})

test('literal passage extraction uses the supplied structure, not trigger words, and excludes secrets', () => {
  assert.equal(readingSections('Compara estas dos ofertas.'), undefined)
  assert.deepEqual(readingSections(['¿Cuál me conviene?', ...parts].join('\n\n')), parts)
  assert.deepEqual(readingSections(['What stands out?', parts[0]].join('\n\n')), parts.slice(0, 1))
  assert.equal(readingSections('Orden\n\n' + 'a'.repeat(24001)), undefined)
  assert.equal(readingSections([brief, ...parts, ...parts].join('\n\n')), undefined)
  assert.equal(readingSections([brief, parts[0], parts[0]].join('\n\n')), undefined)
  assert.equal(readingSections([brief, parts[0], 'Authorization: Bearer synthetic-test-only-0123456789 '+parts[1]].join('\n\n')), undefined)
  assert.deepEqual(readingSections([brief, ...parts].join('\r\n\r\n')), parts)
})

test('a capped reader never enters the remote adapter and a tool call from a reader cannot run', async t => {
  const { readWithHelpers } = await import('../src/tools/read-sections.ts')
  let calls = 0
  const { app, agent, ctx } = await scenario(t, 'deepseek', async function* () {
    calls++
    yield done({ content: '', toolCalls: [{ id: 'from-pasted-text', name: 'notify_user', arguments: '{}' }] })
  })
  const active = app.agents.get(agent.id)
  const toolCtx = { ...ctx, agent: active, runId: 'isolated-read', signal: new AbortController().signal }
  const getNotes = () => readWithHelpers(parts.slice(0,2), toolCtx, app.providers.get('deepseek'), cfg, 'high')
  const cfg = await app.providers.config('deepseek')
  const refused = await getNotes()
  assert.equal(calls, 2)
  assert.equal(refused.outcome, 'unverified')
  assert(!refused.content.includes('notify_user'))
  assert.equal(app.db.get<{n:number}>("SELECT count(*) AS n FROM messages WHERE role='tool'")!.n, 0)
  app.providers.budget.configure({ agents: { [agent.id]: { dailyUsd: 1 } } })
  app.providers.budget.record({ provider: 'deepseek', model: active.model, agentId: agent.id, purpose: 'chat', costUsd: 1 })
  const capped = await getNotes()
  assert.equal(capped.outcome, 'unverified')
  assert.match(capped.content, /límite de gasto alcanzado/)
  assert.equal(calls, 2, 'a refused reservation must not reach the model')
})

test('a stable tool specification cannot reopen a former reading or a hidden continuation', async t => {
  const sent: ChatRequest[] = [], helperTexts: string[] = []
  let ask = false
  const { app, chat } = await scenario(t, 'local', async function* (req) {
    if (req.auxiliaryRead) {
      helperTexts.push(req.messages[0]!.content)
      yield done({content:JSON.stringify({excerpts:[req.messages[0]!.content]})})
    } else if (req.tools.length) {
      sent.push(req)
      if (ask) { ask = false; yield call() }
      else yield done({ content: 'Entendido.' })
    } else yield done({content:''})
  })
  const source = [brief,...parts].join('\n\n')
  for (const [text, who] of [[source,'mac'],['Ahora dime una hora.','mac'],[source,'continue']] as const) {
    ask = true
    await app.runtime.turn(chat.id,{text,source:who},{depth:0,background:who==='continue'})
  }
  assert.deepEqual(helperTexts,parts)
  const receipts = app.conversations.messages(chat.id).filter(m=>m.toolName==='read_sections')
  assert.equal(receipts.length,3)
  assert(receipts.slice(1).every(m=>m.meta?.outcome==='blocked'))
  assert(sent.length>=3)
  const interactive = sent[0]!.tools
  assert(interactive.some(tool => tool.name === 'parallel_work'))
  const background = interactive.filter(tool => tool.name !== 'parallel_work')
  assert(sent.some(r => r.background))
  for (const r of sent) assert.deepEqual(r.tools, r.background ? background : interactive)
})

test('the stable catalog cannot start an auxiliary reader in a private chat on a remote primary model', async t => {
  let asked = false, auxiliary = 0
  const { app, agent } = await scenario(t,'deepseek',async function* (req) {
    if(req.auxiliaryRead) auxiliary++
    if(req.tools.length && !asked) { asked=true; yield call() }
    else yield done({content:'Puedo leer la propuesta en el chat.'})
  })
  const chat = app.conversations.create(agent.id,'chat','',true)
  await app.runtime.turn(chat.id,{text:[brief,...parts].join('\n\n'),source:'mac'},{depth:0})
  assert(asked)
  assert.equal(auxiliary,0)
  assert(app.conversations.messages(chat.id).some(m=>m.toolName==='read_sections' && m.meta?.outcome==='blocked'))
})

test('a live local foreground stream delays the first helper without taking its budget reservation', async t => {
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let helpers = 0, active = 0, peak = 0
  const { app, agent, ctx } = await scenario(t, 'local', async function* (req) {
    if (req.auxiliaryRead) { helpers++; peak = Math.max(peak, ++active); await delay(5); active-- }
    else { started.resolve(); await finish.promise }
    yield done({ content: req.auxiliaryRead ? JSON.stringify({excerpts:[req.messages[0]!.content]}) : 'Fin.' })
  })
  const { readWithHelpers } = await import('../src/tools/read-sections.ts')
  const provider = app.providers.get('local'), cfg = await app.providers.config('local')
  const foreground = (async () => { for await (const _ of provider.chat({ model: 'm', system: '', reasoning:'off', messages:[], tools:[],
    cacheKey: 'busy-test', userId:'qa', agentId:agent.id }, cfg)) {} })()
  await started.promise
  const records = () => app.db.get<{n:number}>('SELECT count(*) AS n FROM model_spend')!.n
  const before = records()
  const notes = readWithHelpers(parts, { ...ctx, agent: app.agents.get(agent.id), signal:new AbortController().signal }, provider, cfg, 'off')
  await delay(15)
  assert.equal(helpers,0)
  assert.equal(records(),before)
  finish.resolve()
  await foreground
  const answer = await notes
  assert.equal(helpers,3)
  assert.equal(peak,1)
  assert.equal(records(),before+3)
  assert.match(answer.content,/Texto 3/)
})

test('the shared dispatcher bounds all simultaneous readers, per-agent and across independent callers', async () => {
  const { app } = visualApp()
  const signal = AbortSignal.timeout(2000), active = new Map<string,number>()
  let peak = 0, perAgent = 0
  const work = ['a','a','a','b','b','b'].map(owner => app.dispatch.queueReading(owner, signal, async () => {
    active.set(owner,(active.get(owner) ?? 0)+1)
    peak = Math.max(peak,[...active.values()].reduce((n,v)=>n+v,0))
    perAgent = Math.max(perAgent,active.get(owner)!)
    await delay(15)
    active.set(owner,active.get(owner)!-1)
  }))
  await Promise.all(work)
  assert.equal(peak,3)
  assert.equal(perAgent,2)
})

test('a helper cannot turn an invented qualification, a truncated JSON reply or another section into evidence', async t => {
  const { readWithHelpers } = await import('../src/tools/read-sections.ts')
  let i = 0
  const { app, agent, ctx } = await scenario(t, 'deepseek', async function* () {
    const replies = [JSON.stringify({excerpts:[parts[0]!.slice(0,36),'Un suplemento por persona sola.']}), JSON.stringify({excerpts:[parts[0]]}), '{']
    yield done({ content: replies[i++]! })
  })
  const provider = app.providers.get('deepseek'), cfg = await app.providers.config('deepseek')
  const result = await readWithHelpers(parts, { ...ctx, agent:app.agents.get(agent.id), signal:new AbortController().signal }, provider, cfg, 'off')
  assert.equal(result.outcome, 'unverified')
  assert.doesNotMatch(result.content,/persona sola|Norte|83/)
  assert.equal((result.content.match(/sin notas confirmadas/g) ?? []).length,3)
})

test('two chats sharing one busy local agent finish or stop independently and release every dispatcher slot', async t => {
  const started = Promise.withResolvers<void>()
  const otherParts = parts.map(p => 'Segundo encargo. ' + p)
  const read: string[] = []
  const { app, agent, chat } = await scenario(t,'local',async function* (req) {
    if (req.auxiliaryRead) {
      const text = req.messages[0]!.content
      read.push(text)
      if (parts.includes(text)) {
        started.resolve()
        await delay(3000, undefined, {signal:req.signal})
      }
      yield done({content:JSON.stringify({excerpts:[text]})})
    } else if (req.tools.some(tool => tool.name === 'read_sections') && !req.messages.some(m => m.role === 'tool')) yield call()
    else yield done({content:'Las lecturas de la segunda conversación han terminado.'})
  })
  const other = app.conversations.create(agent.id)
  app.runtime.send(chat.id, {text:[brief,...parts].join('\n\n'), source:'mac'})
  await Promise.race([started.promise, delay(2000).then(()=>{throw Error('Reader did not start')})])
  const response = app.runtime.turn(other.id,{text:[brief,...otherParts].join('\n\n'),source:'mac'},{depth:0,signal:AbortSignal.timeout(2500)})
  await delay(25)
  app.runtime.stop(chat.id)
  assert.equal(await response,'Las lecturas de la segunda conversación han terminado.')
  assert.equal(read.filter(s=>parts.includes(s)).length,1)
  assert.deepEqual(read.filter(s=>otherParts.includes(s)),otherParts)
  const post = await app.dispatch.queueReading(agent.id,AbortSignal.timeout(500),async ()=>'free')
  assert.equal(post,'free')
})

test('reading pressure slows new work, expires, and separates engines', async () => {
  const {ReadingPressure} = await import('../src/providers/reading-pressure.ts')
  const p = new ReadingPressure()
  const free = 4 * 1024 ** 3
  assert.equal(p.capacity('a',true,free,0),4)
  p.note('a',8000,1000)
  assert.equal(p.capacity('a',true,free,2000),2)
  assert.equal(p.capacity('b',true,free,2000),4)
  assert.equal(p.capacity('a',true,free,100000),4)
  assert.equal(p.capacity('a',true,256*1024**2,100000),1)
})

test('a library workload is eligible without treating financial loans as ordinary book counts', async () => {
  const {safeTopicText}=await import('../src/memory/branches.ts')
  assert.equal(safeTopicText('Se prestan 100 libros diarios'),true)
  assert.equal(safeTopicText('Me prestaron 100 dólares'),false)
  assert.equal(safeTopicText('Préstamo de libros y deudas personales'),false)
})
