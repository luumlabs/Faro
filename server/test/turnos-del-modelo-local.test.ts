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

/** An engine that writes a word each time it is told to go on, and what each request heard. `many`: it answers several at once. */
function engine(t: TestContext, many = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const turns = new LocalTurns(many)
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
    hasToRead: turns.hasToRead.bind(turns),
    forget: turns.forget.bind(turns),
    /** `stuck`: it is left waiting while it goes last. */
    ask(name: string, standing: Standing, signal?: AbortSignal, chat?: string, writing?: boolean, stuck = false) {
      const wrote: { finish: () => void; move: () => void; tries: number; heard: string[]; over: Promise<void> } = { finish: () => {}, move: () => {}, tries: 0, heard: [], over: Promise.resolve() }
      async function* send(at?: AbortSignal, how: { onMove?: () => void; beside?: boolean } = {}): AsyncGenerator<StreamEvent> {
        const n = ++wrote.tries
        log.push(`${name} ${n}${how.beside ? ' beside' : ''}`)
        wrote.move = () => how.onMove?.()
        if (!stuck || how.beside) yield said(`a${n}`)
        await new Promise<void>((resolve, reject) => {
          wrote.finish = resolve
          at?.addEventListener('abort', () => reject(at.reason), { once: true })
        })
        yield done(`b${n}`)
      }
      wrote.over = (async () => {
        for await (const ev of turns.run(standing, signal, send, chat, writing)) wrote.heard.push(ev.type === 'text' ? ev.delta : ev.type === 'done' ? ev.message.content : ev.type)
        log.push(`${name} over`)
      })()
      wrote.over.catch(() => log.push(`${name} stopped`))
      return wrote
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

test('while she writes, her chat is read before her message comes: what Faro does by itself gives way, and her message goes on from what was read', async (t) => {
  const e = engine(t)
  const look = e.ask('look', 'patient')
  await e.pass()
  assert.equal(e.hasToRead('compra', false), false, 'a chat she only looks at cuts nothing')
  assert.equal(e.hasToRead('compra', true), true)
  const ahead = e.ask('ahead', 'ahead', undefined, 'compra')
  await e.pass()
  assert.deepEqual([e.log, ahead.heard], [['look 1', 'ahead 1'], ['a1']])
  assert.equal(e.hasToRead('compra', true), false, 'it is being read')
  const hers = e.ask('hers', 'hers', undefined, 'compra')
  await e.pass()
  assert.equal(hers.tries, 0, 'her message is what comes after it')
  ahead.finish()
  await e.pass()
  assert.deepEqual(e.log.slice(2).toSorted(), ['ahead over', 'hers 1'])
  hers.finish()
  await hers.over
  assert.equal(e.hasToRead('compra', true), false, 'the engine still has it in mind')
  assert.equal(e.hasToRead('viaje', true), true, 'and not another')
  // It writes for longer than the engine is kept for her chat: each key keeps it.
  await e.pass(12 * SECOND)
  assert.equal(e.hasToRead('compra', true), false)
  await e.pass(12 * SECOND)
  assert.equal(e.log.at(-1), 'hers over')
  await e.pass(4 * SECOND)
  assert.equal(e.log.at(-1), 'look 2')
  look.finish()
  await look.over
  assert.equal(e.hasToRead('compra', false), true, 'the look took it out of its mind')
})

test('what is read ahead of one chat leaves its place to another, and never gets in the way of an answer', async (t) => {
  const e = engine(t)
  e.ask('one', 'ahead', undefined, 'compra')
  await e.pass()
  assert.equal(e.hasToRead('viaje', true), true)
  const two = e.ask('two', 'ahead', undefined, 'viaje')
  await e.pass()
  assert.deepEqual(e.log, ['one 1', 'two 1', 'one stopped'])
  assert.equal(e.hasToRead('viaje', true), false)
  const hers = e.ask('hers', 'hers', undefined, 'regalo')
  await e.pass()
  assert.deepEqual(e.log.slice(3).toSorted(), ['hers 1', 'two stopped'])
  await two.over.catch(() => undefined)
  const late = e.ask('late', 'ahead', undefined, 'compra')
  await late.over
  assert.equal(late.tries, 0, 'somebody waits for that answer')
  hers.finish()
  await hers.over
  // An engine left alone for long may have put its model away.
  assert.equal(e.hasToRead('regalo', false), false)
  await e.pass(21 * 60 * SECOND)
  assert.equal(e.hasToRead('regalo', false), true)
})

test('one that answers several at once makes nobody wait and cuts nothing, and keeps several chats in mind', async (t) => {
  const e = engine(t, true)
  const all = [e.ask('look', 'patient'), e.ask('routine', 'asked'), e.ask('reader', 'reading', undefined, 'compra'), e.ask('one', 'hers', undefined, 'compra'), e.ask('two', 'hers', undefined, 'viaje')]
  await e.pass()
  assert.deepEqual(e.log, ['look 1', 'routine 1', 'reader 1', 'one 1', 'two 1'])
  // It is heard as it is written: nothing has to be told whole.
  assert.deepEqual(all.map((a) => a.heard), [[], ...Array(4).fill(['a1'])], 'but for what nobody reads')
  for (const a of all) a.finish()
  await Promise.all(all.map((a) => a.over))
  assert.deepEqual([e.hasToRead('compra', true), e.hasToRead('viaje', false)], [false, false])
  // Two others are read in between: that is not what makes it let go of these.
  const others = [e.ask('look', 'patient'), e.ask('three', 'hers', undefined, 'regalo')]
  await e.pass(4 * 60 * SECOND)
  for (const o of others) o.finish()
  await Promise.all(others.map((o) => o.over))
  assert.deepEqual([e.hasToRead('compra', false), e.hasToRead('regalo', false)], [false, false])
  // After some minutes it may have: it is asked, and that is soon told.
  await e.pass(61 * SECOND)
  assert.deepEqual([e.hasToRead('compra', false), e.hasToRead('viaje', true), e.hasToRead('regalo', true)], [true, true, false])
  // A summary took the place of its beginning: what was read of it is of no use.
  e.forget('regalo')
  assert.equal(e.hasToRead('regalo', false), true)
})

test('there, what goes last and gets nowhere is asked again on a par with the rest, one at a time, and what follows goes that way for a while', async (t) => {
  const e = engine(t, true)
  const stuck = (name: string) => e.ask(name, 'patient', undefined, undefined, undefined, true)
  const [first, second] = [stuck('first'), stuck('second')]
  await e.pass(40 * SECOND)
  second.move()
  await e.pass(4 * SECOND)
  assert.deepEqual(e.log, ['first 1', 'second 1'])
  await e.pass(2 * SECOND)
  assert.equal(e.log.at(-1), 'first 2 beside', 'the other one had moved on: it was only reading')
  await e.pass(60 * SECOND)
  assert.equal(e.log.length, 3, 'one at a time')
  first.finish()
  await e.pass()
  assert.deepEqual(e.log.slice(3).toSorted(), ['first over', 'second 2 beside'])
  assert.deepEqual(first.heard, ['a2', 'b2'], 'told once, though it was asked twice')
  // The engine leaves such work waiting: for some minutes it does not go last at all, unless one already goes beside.
  const third = stuck('third')
  second.finish()
  await e.pass()
  const fourth = stuck('fourth')
  await e.pass()
  assert.deepEqual(e.log.slice(5), ['third 1', 'second over', 'fourth 1 beside'])
  for (const a of [fourth, third]) {
    await e.pass(46 * SECOND)
    a.finish()
    await a.over
  }
  assert.deepEqual([third.heard, fourth.heard], [['a2', 'b2'], ['a1', 'b1']])
  // Later it is tried again where it does not get in anybody's way.
  await e.pass(11 * 60 * SECOND)
  const late = e.ask('late', 'patient')
  await e.pass()
  late.finish()
  await late.over
  assert.deepEqual(e.log.slice(-2), ['late 1', 'late over'])
  // One that is stopped while it is left waiting is not asked again, and nobody waits for it.
  const stop = new AbortController()
  const [one, gone] = [stuck('one'), e.ask('gone', 'patient', stop.signal, undefined, undefined, true)]
  await e.pass(50 * SECOND)
  stop.abort(new Error('stopped'))
  await assert.rejects(gone.over, /stopped/)
  one.finish()
  await one.over
  stuck('next')
  await e.pass()
  assert.deepEqual(e.log.slice(-6), ['one 1', 'gone 1', 'one 2 beside', 'gone stopped', 'one over', 'next 1 beside'])
})

test('there, the chat she writes in is read while another is answered; one she only looks at leaves the engine to the answer', async (t) => {
  const e = engine(t, true)
  const job = e.ask('job', 'hers', undefined, 'viaje')
  await e.pass()
  assert.equal(e.hasToRead('compra', false), false, 'somebody waits for that answer')
  assert.equal(e.hasToRead('compra', true), true)
  const ahead = e.ask('ahead', 'ahead', undefined, 'compra', true)
  await e.pass()
  job.finish()
  await job.over
  const step = e.ask('step', 'hers', undefined, 'viaje')
  const hers = e.ask('hers', 'hers', undefined, 'compra')
  await e.pass()
  assert.deepEqual(e.log, ['job 1', 'ahead 1', 'job over', 'step 1'], 'the job goes on beside it, and her message waits for what it begins with')
  ahead.finish()
  await e.pass()
  assert.deepEqual(e.log.slice(4).toSorted(), ['ahead over', 'hers 1'])
  for (const a of [step, hers]) a.finish()
  await Promise.all([step.over, hers.over])
  // Looked at, and then written in while it is being read: from there on it stays.
  const looked = e.ask('looked', 'ahead', undefined, 'regalo', false)
  await e.pass()
  const again = e.ask('again', 'hers', undefined, 'viaje')
  await e.pass()
  assert.deepEqual(e.log.slice(-2).toSorted(), ['again 1', 'looked stopped'])
  again.finish()
  await Promise.all([again.over, looked.over.catch(() => undefined)])
  const kept = e.ask('kept', 'ahead', undefined, 'regalo', false)
  await e.pass()
  assert.equal(e.hasToRead('regalo', true), false)
  const more = e.ask('more', 'hers', undefined, 'viaje')
  await e.pass()
  assert.deepEqual(e.log.slice(-2), ['kept 1', 'more 1'])
  for (const a of [kept, more]) a.finish()
  await Promise.all([kept.over, more.over])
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
