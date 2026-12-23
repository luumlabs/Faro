// Whose turn it is on an engine of hers that answers everybody alike: her chat's, always. Fictitious data only.
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import type { StreamEvent } from '../src/providers/types.ts'
import { boot, model } from './support/faro.ts'

const { LocalTurns, standingOf } = await import('../src/providers/local-turns.ts')
type Standing = import('../src/providers/local-turns.ts').Standing

const SECOND = 1000
const said = (words: string) => ({ type: 'text', delta: words }) as StreamEvent
const done = (words: string) => ({ type: 'done', finishReason: 'stop', usage: { input: 1, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: words } }) as StreamEvent

/** An engine that writes a word each time it is told to go on, and what each request heard. */
function engine(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const turns = new LocalTurns()
  const log: string[] = []
  const pass = async (ms = 0) => {
    for (let left = ms; left > 0; left -= SECOND) {
      t.mock.timers.tick(Math.min(left, SECOND))
      await tick()
    }
    for (let i = 0; i < 5; i++) await tick()
  }
  return {
    log,
    pass,
    ask(name: string, standing: Standing, signal?: AbortSignal) {
      const writing: { finish: () => void; tries: number; heard: string[]; over: Promise<void> } = { finish: () => {}, tries: 0, heard: [], over: Promise.resolve() }
      async function* send(at?: AbortSignal): AsyncGenerator<StreamEvent> {
        const n = ++writing.tries
        log.push(`${name} ${n}`)
        yield said(`a${n}`)
        await new Promise<void>((resolve, reject) => {
          writing.finish = resolve
          at?.addEventListener('abort', () => reject(at.reason), { once: true })
        })
        yield done(`b${n}`)
      }
      writing.over = (async () => {
        for await (const ev of turns.run(standing, signal, send)) writing.heard.push(ev.type === 'text' ? ev.delta : ev.type === 'done' ? ev.message.content : ev.type)
        log.push(`${name} over`)
      })()
      writing.over.catch(() => log.push(`${name} stopped`))
      return writing
    },
  }
}

test('what nobody waits for is cut when her chat asks, and begins again once her chat has been quiet for a moment; it is told whole, once', async (t) => {
  const e = engine(t)
  const look = e.ask('look', 'patient')
  await e.pass()
  assert.deepEqual([e.log, look.heard], [['look 1'], []], 'nobody reads it as it is written')
  const chat = e.ask('chat', 'hers')
  await e.pass()
  assert.deepEqual([e.log, chat.heard], [['look 1', 'chat 1'], ['a1']], 'she reads hers at once, as it is written')
  chat.finish()
  await e.pass(14 * SECOND)
  assert.deepEqual(e.log, ['look 1', 'chat 1', 'chat over'], 'her turn may go on after a tool')
  await e.pass(2 * SECOND)
  assert.equal(e.log.at(-1), 'look 2')
  look.finish()
  await look.over
  assert.deepEqual(look.heard, ['a2', 'b2'])
})

test('it is not put off for ever: what she asked for a minute at most, the rest five; from then on it goes on beside her chat', async (t) => {
  const e = engine(t)
  const chat = e.ask('chat', 'hers')
  const routine = e.ask('routine', 'asked')
  const look = e.ask('look', 'patient')
  await e.pass(59 * SECOND)
  assert.deepEqual(e.log, ['chat 1'])
  await e.pass(2 * SECOND)
  assert.deepEqual([e.log, routine.heard], [['chat 1', 'routine 1'], ['a1']], 'a room of hers may be open: its words are read as they come')
  await e.pass(4 * 60 * SECOND)
  assert.equal(e.log.at(-1), 'look 1')
  const other = e.ask('other', 'hers')
  await e.pass()
  assert.deepEqual(e.log.slice(-2), ['look 1', 'other 1'], 'it is not cut any more')
  for (const w of [look, routine, chat, other]) w.finish()
  await Promise.all([look.over, routine.over, chat.over, other.over])
  assert.deepEqual([look.tries, look.heard], [1, ['a1', 'b1']])
})

test('a reading of her turn has the engine for itself, after the chats that wait; what nobody waits for is cut for it too', async (t) => {
  const e = engine(t)
  const stop = new AbortController()
  const first = e.ask('first', 'hers')
  const one = e.ask('one', 'reading')
  const canceled = e.ask('canceled', 'reading', stop.signal)
  const two = e.ask('two', 'reading')
  await e.pass()
  stop.abort()
  await assert.rejects(canceled.over, { name: 'AbortError' })
  first.finish()
  await e.pass()
  assert.deepEqual(e.log.toSorted(), ['canceled stopped', 'first 1', 'first over', 'one 1'])
  const chat = e.ask('chat', 'hers')
  await e.pass()
  assert.equal(chat.tries, 0)
  one.finish()
  await e.pass()
  assert.deepEqual(e.log.slice(4).toSorted(), ['chat 1', 'one over'])
  chat.finish()
  await e.pass()
  assert.deepEqual(e.log.slice(6).toSorted(), ['chat over', 'two 1'])
  two.finish()
  await e.pass(20 * SECOND)
  const look = e.ask('look', 'patient')
  await e.pass()
  const three = e.ask('three', 'reading')
  await e.pass()
  assert.deepEqual(e.log.slice(-2), ['look 1', 'three 1'])
  three.finish()
  await e.pass(20 * SECOND)
  assert.equal(e.log.at(-1), 'look 2')
  look.finish()
  await look.over
})

test('stopped while it waits or while it writes, it ends there; one that had just ended is not asked again', async (t) => {
  const e = engine(t)
  const [waits, writes] = [new AbortController(), new AbortController()]
  const chat = e.ask('chat', 'hers')
  const waiting = e.ask('waiting', 'patient', waits.signal)
  await e.pass()
  waits.abort()
  await assert.rejects(waiting.over, { name: 'AbortError' })
  chat.finish()
  await e.pass(16 * SECOND)
  const writing = e.ask('writing', 'patient', writes.signal)
  await e.pass()
  writes.abort()
  await assert.rejects(writing.over, { name: 'AbortError' })
  assert.deepEqual([waiting.tries, writing.tries], [0, 1])
  const last = e.ask('last', 'patient')
  await e.pass()
  last.finish()
  await tick()
  const again = e.ask('again', 'hers')
  await e.pass()
  again.finish()
  await Promise.all([last.over, again.over])
  assert.deepEqual([last.tries, last.heard], [1, ['a1', 'b1']])
})

test('who asks for each: her chat, a helper of her turn, a routine or a look she was promised, and what Faro does by itself', async (t) => {
  const f = await boot(t)
  const { backgroundRun } = await import('../src/services/pass.ts')
  const standing = () => standingOf(model.calls.at(-1)!)
  const chat = f.chat('Compra', ['Necesito aceite', 'Apuntado.'])
  await f.say(chat, '¿Qué me falta?')
  assert.equal(standing(), 'hers')
  model.reply = () => 'NADA'
  await backgroundRun(f.app, { agentId: f.agent.id, text: '[Prueba] mira', kind: 'look' })
  assert.equal(standing(), 'patient')
  await backgroundRun(f.app, { agentId: f.agent.id, text: '[Prueba] mira', kind: 'check', promised: true })
  assert.equal(standing(), 'asked')
  const task = f.app.tasks.create({ agentId: f.agent.id, title: 'Repaso', instructions: 'Repasa la lista', schedule: { type: 'interval', minutes: 60 } })
  await f.app.runtime.runTask(task)
  await f.idle()
  assert.equal(standing(), 'asked')
  await f.app.reflection.side(f.agent, 'Pon título', 'Compra', chat)
  assert.equal(standing(), 'patient')
})
