import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import type { TalkEvent } from '../../shared/companion-panel.ts'
import { CompanionTalk } from '../src/companion-talk.ts'
import type { Sight } from '../src/companion-eyes.ts'
import { loud, noise } from './support/made-voice.ts'

const KEY = '4dadb350-3826-458c-8aff-42c03827c80d'
const no = (message: string, status = 409, code?: string) => Object.assign(new Error(message), { status, code })
const gone = () => new Error('connect ECONNREFUSED')

/** A base as the panel knows it: one panel at a time, and it can be away, start again or refuse. */
function base(t: TestContext) {
  const f = {
    log: [] as string[],
    heard: '',
    bodies: [] as { path: string; body: any }[],
    open: false,
    down: false,
    refuse: undefined as Error | undefined,
    running: false,
    said: () => f.bodies.filter(b => b.path === 'say').map(b => b.body.text),
    call: async (_method: string, path: string, body: any): Promise<any> => {
      await wait(1)
      const name = path.replace('/api/companion/', '')
      if (f.down) throw gone()
      if (name === 'speech') {
        if (!body.pcm) return { ready: true }
        return { text: f.heard.split(' ').slice(0, Math.floor(loud(Buffer.from(body.pcm, 'base64')) / 8)).join(' ') }
      }
      if (name === 'eyes') return { token: 'eye', provider: 'cloud', label: 'Cloud', vision: true }
      if (name === 'frame') return { ok: true }
      if (name === 'open') f.open = true
      else if (!f.open) throw no('ended', 409, 'companion_ended')
      if (name === 'say' && f.refuse) throw f.refuse
      if (name === 'leave') f.open = false
      f.bodies.push({ path: name, body })
      f.log.push(name === 'say' ? 'say ' + body.text : name === 'listen' ? 'listen ' + body.on : name)
      return { id: 'cnv_demo', running: f.running, ...(name === 'say' && { sent: true }), ...(name === 'stop' && { stopped: f.running }) }
    },
  }
  const panel = (sight: Sight = { on: false }) => {
    const events: TalkEvent[] = []
    const talk = new CompanionTalk({
      call: f.call, helper: () => ({ write: () => false, stop: () => {} }),
      emit: event => events.push(event),
      at: () => ({ window: 7, lamp: { x: 1, y: 2 } }), display: () => 1, language: () => 'es-ES', review: () => {},
      sight: { get: () => sight, set: s => { sight = s } },
    })
    t.after(() => { void talk.close() })
    return { talk, events, sight: () => sight }
  }
  return { f, panel }
}
const came = async (condition: () => unknown, ms = 4000) => {
  for (const until = performance.now() + ms; !condition(); await wait(3)) assert.ok(performance.now() < until, 'it never came')
}

test('what she says reaches the base in order, once each, behind the opening', async t => {
  const { f, panel } = base(t)
  const { talk, events } = panel()
  void talk.open()
  void talk.say('Primero', true)
  await talk.say('Segundo')
  assert.deepEqual(f.log, ['open', 'say Primero', 'say Segundo'])
  assert.deepEqual(f.bodies[0]!.body, { window: 7, lamp: { x: 1, y: 2 } })
  const [one, two] = f.bodies.slice(1).map(b => b.body)
  assert.ok(one.n < two.n && one.requestId !== two.requestId)
  assert.deepEqual(events.filter(e => 'said' in e).map(e => [e.said, e.spoken]), [['Primero', true], ['Segundo', false]])
  assert.deepEqual(events.filter(e => 'arrived' in e).map(e => e.arrived), [one.requestId, two.requestId])
})

test('a base that is away for a moment gets them when it is back, and one that started again opens the panel first', async t => {
  const { f, panel } = base(t)
  const { talk, events } = panel()
  await talk.open()
  f.down = true
  const saying = talk.say('Abre la agenda')
  await came(() => events.some(e => 'away' in e && e.away))
  f.down = f.open = false
  await saying
  assert.deepEqual(f.log, ['open', 'open', 'say Abre la agenda'])
  assert.deepEqual(events.filter(e => 'away' in e), [{ away: true }, { away: false }])
})

test('one that never comes back returns her words, and what it refuses too, but never a secret', async t => {
  const { f, panel } = base(t)
  const { talk, events } = panel()
  await talk.open()
  f.refuse = no('Falta un modelo.')
  await talk.say('Resume esto')
  assert.deepEqual(events.at(-1), { refused: 'Falta un modelo.', text: 'Resume esto' })
  f.refuse = no('Ponla tú en la aplicación.', 400, 'companion_secret')
  await talk.say('mi clave es girasol')
  assert.deepEqual(events.at(-1), { refused: 'Ponla tú en la aplicación.' })
  f.down = true
  let now = performance.now()
  t.mock.method(performance, 'now', () => now += 9000)
  await talk.say('Sigue con la tabla')
  assert.deepEqual(events.at(-1), { away: true, text: 'Sigue con la tabla' })
})

test('stopping lets go of what had not arrived, and is newer than all of it', async t => {
  const { f, panel } = base(t)
  const { talk, events } = panel()
  await talk.open()
  f.down = true
  const saying = talk.say('Borra la carpeta')
  await wait(20)
  const stopping = talk.stop()
  f.down = false
  f.running = true
  assert.equal(await stopping, true)
  await saying
  assert.deepEqual(f.log, ['open', 'stop'])
  assert.deepEqual(events.filter(e => 'stopping' in e || 'stopped' in e), [{ stopping: true }, { stopped: true }])
  assert.ok(f.bodies.at(-1)!.body.n > 0)
  f.running = false
  assert.equal(await talk.stop(), false)
})

test('closed with something on its way, it arrives before she leaves; and another opening waits for it', async t => {
  const { f, panel } = base(t)
  const one = panel(), two = panel()
  await one.talk.open()
  void one.talk.say('Sigue tú')
  await one.talk.close()
  assert.deepEqual(f.log, ['open', 'say Sigue tú', 'leave'])

  f.log.length = 0
  const three = panel()
  await two.talk.open(one.talk)
  void two.talk.say('Uno')
  void two.talk.close()
  await three.talk.open(two.talk)
  assert.deepEqual(f.log, ['open', 'say Uno', 'open'], 'the new one is open: nothing leaves it')
  assert.ok(f.open)
})

test('Faro is held while she speaks, for as long as she does, and let go when it was nothing', async t => {
  const { f, panel } = base(t)
  const { talk, events } = panel()
  await talk.open()
  talk.listen(KEY)
  await wait(10)
  const hear = async (frames: number, rms: number) => {
    for (let i = 0; i < frames; i++) { assert.ok(talk.hearing.audio(KEY, noise(rms))); await wait(0) }
  }
  await hear(6, 2400)
  await hear(20, 0)
  await came(() => f.log.length === 3)
  assert.deepEqual(f.log, ['open', 'listen true', 'listen false'])
  assert.deepEqual(events.slice(-2), [{ hearing: true }, { hearing: false }])

  f.heard = 'abre la última factura.'
  await hear(32, 2400)
  await wait(2200)
  assert.equal(f.log.filter(l => l === 'listen true').length, 3, 'said again while she goes on')
  await hear(14, 0)
  await came(() => f.said().length)
  assert.deepEqual(f.said(), ['abre la última factura.'])
  assert.equal(f.log.at(-1), 'say abre la última factura.')
  assert.ok(events.some(e => 'partial' in e))

  // The microphone closes in the middle of a phrase: Faro goes on, and none of it stays on the glass.
  await hear(20, 2400)
  await came(() => 'partial' in events.at(-1)!)
  talk.mute()
  assert.deepEqual(events.at(-1), { hearing: false })
  await came(() => f.log.at(-1) === 'listen false')
})

test('a yes or a no answers what she has in front of her, and is a request like any other when nothing there asks', async t => {
  const { f, panel } = base(t)
  const { talk, events, sight } = panel({ on: true })
  await talk.open()
  await came(() => events.at(-1) && 'eyes' in events.at(-1)!)
  assert.deepEqual(events.at(-1), { eyes: 'ask', to: 'Cloud' })
  talk.listen(KEY)
  await wait(10)
  const say = async (words: string) => {
    f.heard = words
    for (let i = 0; i < 24; i++) { talk.hearing.audio(KEY, noise(i < words.split(' ').length * 8 + 1 ? 2400 : 0)); await wait(0) }
  }
  // Something else is on the glass: whether her screen may be seen waits for its turn, and this yes is not to that.
  await say('Vale.')
  await came(() => f.said().length === 1)
  assert.equal(sight().to, undefined)
  talk.asks = 'eyes'
  await say('Vale.')
  await came(() => 'hearing' in events.at(-1)! && !(events.at(-1) as { hearing: boolean }).hearing)
  assert.equal(sight().to, undefined, 'nor is one that may be to somebody else in the room')
  await say('Sí.')
  await came(() => sight().to)
  assert.deepEqual(sight(), { on: true, to: 'cloud' })
  assert.deepEqual(events.at(-1), { hearing: false })
  talk.asks = 'eyes'
  await talk.say('¿Para qué quieres verla?')
  talk.asks = 'eyes'
  await talk.say('no')
  assert.equal(sight().on, false, 'written too')
  assert.deepEqual(f.said(), ['Vale.', '¿Para qué quieres verla?'])

  talk.asks = { approval: 'apr_1', words: ['Enviar el correo a Marta', 'Sí, envíalo'] }
  // She reads it before she answers: it is asked still, and there is nothing in that for Faro.
  for (const words of ['Espera.', 'Vale.']) {
    await say(words)
    await came(() => events.at(-1) && 'hearing' in events.at(-1)! && !(events.at(-1) as { hearing: boolean }).hearing)
    assert.equal(f.said().length, 2)
    assert.ok(talk.asks)
  }
  await talk.say('Vale')
  assert.deepEqual(f.bodies.at(-1)!.body.answers, { approval: 'apr_1', yes: true }, 'written, there is nobody else it can be to')
  talk.asks = { approval: 'apr_1', words: ['Enviar el correo a Marta', 'Sí, envíalo'] }
  await talk.say('Sí, mándalo')
  await talk.say('Pero cambia el saludo')
  talk.asks = undefined
  await talk.say('Sí')
  assert.deepEqual(f.bodies.slice(-3).map(b => b.body.answers), [{ approval: 'apr_1', yes: true }, undefined, undefined])

  // While Faro tells her something, an «ajá» lets it go on. With nothing being told, it is her answer.
  talk.telling = true
  await say('Ajá.')
  await came(() => events.at(-1) && 'hearing' in events.at(-1)! && !(events.at(-1) as { hearing: boolean }).hearing)
  const before = f.said().length
  talk.telling = false
  await say('Ajá.')
  await came(() => f.said().length === before + 1)
})
