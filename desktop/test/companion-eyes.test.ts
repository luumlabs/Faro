import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { CompanionEyes, type Sight } from '../src/companion-eyes.ts'

const settle = async () => { for (let i = 0; i < 6; i++) await tick() }
const changed = () => Object.assign(new Error('changed'), { name: 'companion_destination_changed' })

function eyes(t: TestContext, sight: Sight = { on: true, to: 'cloud' }) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = {
    events: [] as unknown[],
    frames: [] as any[],
    setup: { provider: 'cloud', label: 'Cloud', model: 'one', vision: true } as Record<string, unknown>,
    display: 7,
    sight,
    runs: [] as { args: string[]; line(line: unknown): void; exit(code?: number): void; stopped: boolean }[],
    get run() { return f.runs.at(-1)! },
    answer: (async () => ({ ok: true })) as (frame: any) => Promise<unknown>,
    opened: 0,
    down: false,
  }
  const panel = new CompanionEyes({
    call: async (method, path, body: any) => {
      assert.equal(method, 'POST')
      if (f.down) throw new Error('ECONNREFUSED')
      if (path === '/api/companion/eyes') return { ...f.setup, token: `t${++f.opened}` }
      assert.equal(path, '/api/companion/frame')
      f.frames.push(body)
      return Object.keys(body).length === 1 ? { ok: true } : f.answer(body)
    },
    helper: (kind, args, line, exit) => {
      assert.equal(kind, 'video')
      const run = { args, line, exit, stopped: false }
      f.runs.push(run)
      return { write: () => false, stop: () => { run.stopped = true } }
    },
    emit: event => f.events.push(event),
    display: () => f.display,
    sight: { get: () => f.sight, set: s => { f.sight = s } },
  })
  t.after(() => panel.close())
  return { f, panel }
}
const jpeg = (name: string) => ({ jpeg: name, width: 4, height: 3 })

test('a picture goes one at a time, the newest first, and is said to be the same while nothing changes', async t => {
  const { f, panel } = eyes(t)
  panel.open()
  await settle()
  assert.deepEqual(f.run.args, ['companion-video', '7', String(process.pid)])
  let free!: () => void
  f.answer = () => new Promise(resolve => { free = () => resolve({ ok: true }) })
  f.run.line({ ...jpeg('A'), secret: 'nothing else is passed along' })
  f.run.line(jpeg('B'))
  f.run.line({ ...jpeg('C'), hidden: true, detail: { ...jpeg('near'), of: 'window', path: '/x' } })
  await settle()
  assert.deepEqual(f.frames, [{ token: 't1', ...jpeg('A') }])
  assert.deepEqual(f.events, [], 'not open until the base has one')
  free()
  await settle()
  assert.deepEqual(f.frames[1], { token: 't1', ...jpeg('C'), detail: { ...jpeg('near'), of: 'window' }, hidden: true })
  assert.deepEqual(f.events, [{ eyes: 'open' }])
  free()
  await settle()
  f.answer = async () => ({ ok: true })
  f.run.line({ same: true })
  await settle()
  assert.deepEqual(f.frames[2], { token: 't1', unchanged: true })
})

test('the base let go of the picture: it gets it whole again at once, or at the next line while it waits', async t => {
  const { f, panel } = eyes(t)
  panel.open()
  await settle()
  f.run.line(jpeg('A'))
  await settle()
  f.answer = async frame => ({ ok: !frame.unchanged })
  f.run.line({ same: true })
  await settle()
  assert.deepEqual(f.frames.map(p => p.jpeg ?? 'same'), ['A', 'same', 'A'])
  f.answer = async () => ({ ok: false, waiting: true })
  f.run.line({ same: true })
  await settle()
  assert.equal(f.frames.length, 4)
  f.answer = async () => ({ ok: true })
  f.run.line({ same: true })
  await settle()
  assert.deepEqual(f.frames.map(p => p.jpeg ?? 'same').slice(3), ['same', 'A'])
})

test('she is asked once for each provider, and never about a model of this Mac', async t => {
  const { f, panel } = eyes(t, { on: true })
  panel.open()
  await settle()
  assert.deepEqual(f.events, [{ eyes: 'ask', to: 'Cloud' }])
  assert.ok(panel.asking && !f.runs.length)
  panel.look(true)
  assert.ok(f.run && !panel.asking)
  assert.deepEqual(f.sight, { on: true, to: 'cloud' })
  panel.close()

  f.setup.model = 'two'
  panel.open()
  await settle()
  assert.equal(f.runs.length, 2, 'the same provider')
  f.run.line(jpeg('A'))
  await settle()

  f.setup.provider = f.setup.label = 'Other'
  f.answer = async () => { throw changed() }
  f.run.line(jpeg('B'))
  await settle()
  assert.ok(f.runs[1]!.stopped)
  assert.deepEqual(f.events.at(-1), { eyes: 'ask', to: 'Other' })
  panel.look(false)
  assert.deepEqual(f.sight, { on: false, to: 'cloud' })
  assert.deepEqual(f.events.at(-1), { eyes: 'shut' })
  panel.close()

  panel.open()
  await settle()
  assert.equal(f.runs.length, 2, 'closed eyes stay closed')
  Object.assign(f.setup, { provider: 'mine', here: true, vision: false })
  panel.look(true)
  await settle()
  assert.equal(f.run.args.at(-1), 'ocr')
  assert.deepEqual(f.sight, { on: true, to: 'cloud' })
})

test('a display that goes, or a helper that stops, is not the end: it opens again where the panel is', async t => {
  const { f, panel } = eyes(t)
  panel.open()
  await settle()
  f.run.line(jpeg('A'))
  await settle()
  f.display = 9
  f.run.exit(69)
  t.mock.timers.tick(299)
  assert.equal(f.runs.length, 1)
  t.mock.timers.tick(1)
  assert.equal(f.run.args[1], '9')
  // Silent for too long, then gone, then gone again: she is told, and it goes on trying.
  t.mock.timers.tick(23_000)
  assert.ok(f.run.stopped)
  t.mock.timers.tick(700)
  f.run.exit()
  t.mock.timers.tick(1500)
  assert.deepEqual(f.events, [{ eyes: 'open' }, { eyes: 'away' }])
  f.run.line(jpeg('B'))
  await settle()
  assert.deepEqual(f.events.at(-1), { eyes: 'open' })
  assert.equal(f.frames.at(-1).jpeg, 'B')

  f.display = 7
  panel.moved()
  assert.equal(f.run.args[1], '7')
  const runs = f.runs.length
  panel.moved()
  assert.equal(f.runs.length, runs)
  t.mock.timers.tick(60_000)
})

test('a base that does not answer is asked again, and a frame that got lost goes whole', async t => {
  const { f, panel } = eyes(t)
  f.down = true
  panel.open()
  await settle()
  f.down = false
  t.mock.timers.tick(300)
  await settle()
  f.run.line(jpeg('A'))
  await settle()
  f.down = true
  f.run.line({ same: true })
  await settle()
  f.down = false
  f.run.line({ same: true })
  await settle()
  assert.deepEqual(f.frames.map(p => p.jpeg ?? 'same'), ['A', 'A'])
})

test('without the permission it says so once more each time it looks, until she gives it', async t => {
  const { f, panel } = eyes(t)
  panel.open()
  await settle()
  f.run.exit(77)
  assert.deepEqual(f.events, [{ eyes: 'denied' }])
  t.mock.timers.tick(10_000)
  f.run.line({ hidden: true })
  await settle()
  assert.deepEqual(f.frames.at(-1), { token: 't1', hidden: true })
  assert.deepEqual(f.events.at(-1), { eyes: 'open' })
})

test('nothing is seen after she closes it, whatever was on its way', async t => {
  const { f, panel } = eyes(t)
  panel.open()
  panel.close()
  await settle()
  assert.deepEqual(f.frames, [{ token: 't1' }], 'an opening that arrives late is let go of')
  assert.equal(f.runs.length, 0)
  panel.open()
  await settle()
  const { run } = f
  panel.close()
  run.line(jpeg('late'))
  run.exit(1)
  t.mock.timers.tick(60_000)
  await settle()
  assert.ok(run.stopped)
  assert.deepEqual(f.frames.at(-1), { token: 't2' })
  assert.equal(f.runs.length, 1)
  assert.deepEqual(f.events, [])
})
