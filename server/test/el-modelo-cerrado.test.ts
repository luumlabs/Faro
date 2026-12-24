import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { type TestContext } from 'node:test'
import { boot, model } from './support/faro.ts'
import { ollama, type Answer } from './support/engines.ts'
import { quickRetries, until } from './support/wait.ts'

const { friendlyProviderError } = await import('../src/agents/runtime.ts')
const { bus } = await import('../src/bus.ts')
const { ProviderError } = await import('../src/providers/types.ts')
const { health, noteProviderCall } = await import('../src/services/health.ts')
const { macApps, modelHome, openProgram, wakeModel } = await import('../src/services/model-home.ts')

/** An engine of hers that can be closed and opened again at the same address. */
async function program(t: TestContext, name = 'gema-4b') {
  const chats: any[] = []
  const fails: { with?: Answer } = {}
  const routes: Record<string, (body: any) => Answer> = ollama({
    rows: [{ name, model: name, size: 4 * 1024 ** 3, digest: 'g' }],
    chat: (body) => {
      chats.push(body)
      return fails.with ?? { lines: [{ message: { role: 'assistant', content: 'Aquí estoy.' }, done: false }, { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 900, eval_count: 4 }] }
    },
  })
  let server: Server | undefined
  let port = 0
  const open = async () => {
    if (server) return
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const answer = routes[`${req.method} ${req.url}`]?.(raw ? JSON.parse(raw) : undefined) ?? { status: 404, json: { error: 'not found' } }
        res.writeHead(answer.status ?? 200, { 'content-type': answer.lines ? 'application/x-ndjson' : 'application/json', connection: 'close' })
        res.end(answer.lines ? answer.lines.map((l) => `${JSON.stringify(l)}\n`).join('') : JSON.stringify(answer.json))
      })
    })
    await new Promise<void>((resolve) => server!.listen(port, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  }
  const close = async () => {
    const s = server
    server = undefined
    s?.closeAllConnections()
    if (s) await new Promise((resolve) => s.close(resolve))
  }
  await open()
  t.after(close)
  return { open, close, chats, fails, port: () => port, url: () => `http://127.0.0.1:${port}/v1` }
}

/** Faro thinking with a model of that program. `known`: it has been seen open since Faro started. */
async function faro(t: TestContext, over: { known?: boolean } = {}) {
  const engine = await program(t)
  const f = await boot(t)
  await f.app.providers.configure('local', { baseUrl: engine.url(), enabled: true })
  f.app.agents.update(f.agent.id, { provider: 'local', model: 'gema-4b' })
  if (over.known) await f.app.providers.models('local', true)
  await engine.close()
  const chat = f.app.conversations.create(f.agent.id).id
  const shown = () => f.app.conversations.messages(chat).filter((m) => !m.hidden && m.role === 'assistant').map((m) => `${m.source === 'relief' || m.source === 'error' ? `${m.source}: ` : ''}${m.content}`)
  return { ...f, engine, chat, shown, send: (text: string) => f.app.runtime.send(chat, { text, source: 'mac' }), done: () => until(() => f.app.runtime.running().length === 0) }
}

/** Opening an app of the Mac, without a Mac. */
function apps(t: TestContext, opens: (name: string) => Promise<boolean>) {
  const real = { ...macApps }
  const names: string[] = []
  macApps.can = () => true
  macApps.open = async (name) => {
    names.push(name)
    return opens(name)
  }
  t.after(() => Object.assign(macApps, real))
  return names
}

test('what she asks of a model whose program is closed is not lost: she is told what to open, and it answers by itself once it is back', async (t) => {
  const f = await faro(t)
  f.send('¿Estás ahí?')
  await until(() => f.shown().length === 1)
  assert.deepEqual(f.shown(), ['relief: No llego a Gema 4B: el programa que lo sirve está cerrado o no responde. Ábrelo y sigo en cuanto esté, o elige otro modelo en Ajustes › Modelo de IA.'])
  assert.equal(f.engine.chats.length, 0)
  await f.engine.open()
  await f.done()
  assert.deepEqual(f.shown(), ['Aquí estoy.'], 'the line that said it was closed is gone, and nothing went wrong')
  assert.equal(f.engine.chats.length, 1)
  assert.ok(f.engine.chats[0].options.num_ctx >= 16_384, 'what it can do was asked again before going on')
})

test('an app of her Mac that was closed is opened by Faro when she asks for something, and not for what Faro does by itself', async (t) => {
  const f = await faro(t, { known: true })
  const names = apps(t, async () => {
    setTimeout(() => void f.engine.open(), 1_800)
    return true
  })
  const told: string[] = []
  t.after(bus.subscribe((e: any) => {
    if (e.type === 'message.delta' && e.kind === 'retry') told.push(e.delta)
  }))
  await assert.rejects(f.app.runtime.turn(f.chat, { source: 'task', text: 'Mira cómo va esto' }, { depth: 0, background: true, pass: true, alone: 'look', patient: true }))
  assert.deepEqual(names, [], 'one she closed on purpose stays closed while Faro works by itself')
  assert.match(f.shown().at(-1)!, /^error: No llego a Gema 4B: Ollama está cerrado o no responde\. Ábrelo o elige otro modelo en Ajustes › Modelo de IA\.$/)
  f.send('¿Qué tal?')
  await until(() => f.shown().some((m) => m.startsWith('relief')))
  assert.deepEqual(names, ['Ollama'])
  assert.equal(f.shown().at(-1), 'relief: Ollama no respondía. Lo he abierto y sigo en cuanto Gema 4B esté listo.')
  assert.ok(told.includes('Ollama no respondía; lo estoy abriendo…') && told.at(-1) === 'Esperando a Gema 4B…', told.join('|'))
  await f.done()
  assert.equal(f.shown().at(-1), 'Aquí estoy.')
  assert.deepEqual(names, ['Ollama'], 'opened once')
})

test('a program that answers that it could not is told at once with its reason; one that is still loading is waited for', async (t) => {
  quickRetries(t)
  const f = await faro(t, { known: true })
  await f.engine.open()
  for (const why of ['unable to load model: gema-4b.gguf', 'llama runner process has terminated: exit status 2']) {
    f.engine.fails.with = { status: 500, json: { error: why } }
    f.send('¿Estás ahí?')
    await f.done()
    assert.equal(f.shown().at(-1), `error: No pude responder (Gema 4B): ${why}`)
  }
  f.engine.fails.with = { status: 503, json: { error: 'loading model' } }
  f.send('¿Y ahora?')
  await until(() => f.shown().at(-1)!.startsWith('relief: Gema 4B no responde'))
  f.engine.fails.with = undefined
  f.send('¿Sigues?')
  await f.done()
  assert.equal(f.shown().at(-1), 'Aquí estoy.')
})

test('another model she picks while Faro waits for the one that is closed is the one that answers', async (t) => {
  const f = await faro(t)
  f.send('¿Estás ahí?')
  await until(() => f.shown().length === 1)
  model.reply = () => 'Ya sigo yo.'
  f.app.agents.update(f.agent.id, { provider: 'fake-faro', model: 'm' })
  await f.done()
  assert.deepEqual(f.shown(), ['Ya sigo yo.'])
  assert.equal(f.engine.chats.length, 0)
})

test('as Faro starts, the program of the model it thinks with gets a moment to come up, and then what that model can do is asked', async (t) => {
  const f = await faro(t)
  const names = apps(t, async () => true)
  // Nobody has seen this one open, and its port says nothing of it: there is no app to open.
  await wakeModel(f.app, 0)
  assert.deepEqual(names, [])
  assert.equal(f.app.providers.known('local', 'gema-4b'), undefined)
  // It came up by itself in the meantime.
  setTimeout(() => void f.engine.open(), 30)
  await wakeModel(f.app, 200)
  assert.deepEqual(names, [])
  assert.equal(f.app.providers.known('local', 'gema-4b')?.localEngine, 'ollama')
})

test('what is said of a model of hers that cannot answer is what she can put right; of one on the internet, as before', async (t) => {
  const f = await boot(t)
  const m = { provider: 'local', model: 'gema-4b' }
  const at = (url: string) => modelHome(f.app, m, url)
  const gone = new ProviderError('fetch failed', undefined, true, 'no_connection')
  assert.equal(friendlyProviderError(gone, 'Gema 4B', m.model, at('http://127.0.0.1:11434/v1')), 'No llego a Gema 4B: Ollama está cerrado o no responde. Ábrelo o elige otro modelo en Ajustes › Modelo de IA.')
  assert.equal(friendlyProviderError(gone, 'Gema 4B', m.model, at('http://192.168.1.20:1234/v1')), 'No llego a Gema 4B en 192.168.1.20:1234. Comprueba que ese ordenador esté encendido y con el programa del modelo abierto, o elige otro modelo en Ajustes › Modelo de IA.')
  assert.match(friendlyProviderError(new ProviderError('model requires more system memory (13.9 GiB) than is available (9.2 GiB)', 500, true), 'Gema 4B', m.model, at('http://127.0.0.1:11434/v1')), /^Gema 4B no cabe ahora en la memoria/)
  assert.match(friendlyProviderError(new ProviderError('Model loading was stopped due to insufficient system resources.', 400), 'Gema 4B', m.model, at('http://127.0.0.1:1234/v1')), /^Gema 4B no cabe ahora en la memoria/)
  assert.match(friendlyProviderError(new ProviderError("model 'gema-4b' not found", 404), 'Gema 4B', m.model, at('http://127.0.0.1:11434/v1')), /^El programa que sirve tus modelos ya no tiene Gema 4B/)
  assert.equal(modelHome(f.app, { provider: 'openai', model: 'gpt' }, 'https://api.openai.com/v1'), undefined)
  assert.equal(friendlyProviderError(gone, 'OpenAI', 'gpt'), 'No hay conexión con OpenAI. Revisa tu internet.')
  // Only an app of this Mac, and only where Faro may open one.
  assert.equal(await openProgram(f.app, at('http://127.0.0.1:11434/v1')), false)
  const names = apps(t, async () => true)
  assert.equal(await openProgram(f.app, at('http://192.168.1.20:11434/v1')), false)
  assert.equal(await openProgram(f.app, at('http://127.0.0.1:9931/v1')), false)
  assert.deepEqual(names, [])
})

test('the Bitácora says of a model of hers what she can put right, by where it is and what went wrong', async (t) => {
  const f = await boot(t)
  const said = (error: Error, url: string) => {
    health(f.app.db).forget('provider:local')
    for (let i = 0; i < 3; i++) noteProviderCall(f.app.db, { id: 'local', label: 'Modelo local' }, error, url)
    const part = health(f.app.db).failing('es').find((p) => p.id === 'provider:local')!
    return [part.label, part.detail, part.fix]
  }
  const gone = new ProviderError('fetch failed', undefined, true, 'no_connection')
  assert.deepEqual(said(gone, 'http://127.0.0.1:11434/v1'), [
    'Modelo local',
    'No pude llegar al servidor de modelos en 127.0.0.1:11434.',
    'Abre en tu base el programa que sirve el modelo (Ollama, LM Studio, llama.cpp u oMLX), o elige otro modelo en Ajustes › Modelo de IA.',
  ])
  assert.deepEqual(said(gone, 'http://192.168.1.20:8000/v1').slice(1), [
    'No pude llegar al servidor de modelos en 192.168.1.20:8000.',
    'Comprueba que ese ordenador esté encendido y con el programa del modelo abierto, o elige otro modelo en Ajustes › Modelo de IA.',
  ])
  assert.deepEqual(said(new ProviderError('model requires more system memory (13.9 GiB) than is available (9.2 GiB)', 500), 'http://127.0.0.1:11434/v1').slice(1), [
    'El modelo no cabe ahora en la memoria del ordenador que lo sirve.',
    'Cierra algo pesado o elige un modelo más pequeño en Ajustes › Modelo de IA.',
  ])
  assert.deepEqual(said(new ProviderError('boom', 500), 'http://127.0.0.1:11434/v1').slice(1), [
    'Modelo local respondió con un error (HTTP 500).',
    'Suele pasarse solo. Si sigue, cierra y vuelve a abrir el programa que sirve el modelo, o elige otro en Ajustes › Modelo de IA.',
  ])
})
