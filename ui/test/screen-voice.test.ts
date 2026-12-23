import assert from 'node:assert/strict'
import test from 'node:test'
import { ScreenVoice } from '../src/components/screen-voice.ts'

/** A voice that says one piece for as long as it is not told that it has finished it. */
function room() {
  const log = { said: [] as string[], held: 0, resumed: 0, stopped: 0, telling: [] as boolean[], over: undefined as (() => void) | undefined }
  let end: (() => void) | undefined, playing: Promise<void> | undefined, broken = false
  const voice: ScreenVoice = new ScreenVoice({
    speak: async words => {
      if (broken) throw new Error('voice')
      let stopped = false
      stop = () => { stopped = true; end?.() }
      for await (const piece of words) {
        if (stopped) break
        log.said.push(piece)
        voice.sounds(true)
        playing = new Promise(done => { end = done })
        await playing
        if (stopped) break
      }
      voice.sounds(false)
    },
    hold: () => { log.held++ },
    resume: () => { log.resumed++ },
    stop: () => { log.stopped++; stop() },
    listen: over => { log.over = over },
    speaking: () => {},
    telling: on => { log.telling.push(on) },
  })
  let stop = () => {}
  const settle = async () => { for (let i = 0; i < 20; i++) await null }
  return { voice, log, settle, breaks: () => { broken = true }, async ends() { end?.(); await settle() } }
}
const now = { writing: true, over: false, aloud: true }, last = { writing: false, over: true, aloud: true }

test('it speaks from the first sentence, and goes on with the rest as it is written', async () => {
  const r = room()
  r.voice.write('1', 'Está en el menú Formato. Te lo', now)
  await r.settle()
  assert.deepEqual(r.log.said, ['Está en el menú Formato.'])
  r.voice.write('1', 'Está en el menú Formato. Te lo señalo.', last)
  await r.ends()
  await r.ends()
  assert.deepEqual(r.log.said, ['Está en el menú Formato.', 'Te lo señalo.'])
  // A guide goes on: she pressed what it showed her.
  r.voice.write('2', 'Ahora elige Columnas.', last)
  await r.settle()
  assert.equal(r.log.said.at(-1), 'Ahora elige Columnas.')
})

test('she speaks: it waits, goes on if it was nothing, and lets go of the rest if it was something', async () => {
  const r = room()
  r.voice.write('1', 'Hay tres formas de hacerlo. La primera es larga. La segunda, corta.', last)
  await r.settle()
  r.voice.hush()
  assert.equal(r.log.held, 1)
  r.voice.goOn()
  assert.equal(r.log.resumed, 1)
  await r.ends()
  assert.deepEqual(r.log.said, ['Hay tres formas de hacerlo.', 'La primera es larga. La segunda, corta.'])
  r.voice.hush()
  r.voice.quiet()
  await r.settle()
  assert.ok(r.log.stopped)
  r.voice.write('1', 'Hay tres formas de hacerlo. La primera es larga. La segunda, corta. La tercera no la uses.', last)
  await r.settle()
  assert.equal(r.log.said.length, 2)
})

test('what is ready to be said while she speaks waits for her', async () => {
  const r = room()
  r.voice.hush()
  r.voice.write('1', 'Son las cuatro de la tarde.', last)
  await r.settle()
  assert.equal(r.log.held, 2, 'begun, and held at once')
})

test('a sound over its voice that comes to nothing does not leave it quiet for ever', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const r = room()
  r.voice.write('1', 'Son las cuatro de la tarde.', last)
  await r.settle()
  r.log.over!()
  t.mock.timers.tick(2500)
  assert.equal(r.log.resumed, 1)
  // This time the ear hears a voice, which takes its time.
  r.log.over!()
  r.voice.hush()
  t.mock.timers.tick(20_000)
  assert.equal(r.log.resumed, 1)
})

test('what she did not ask out loud is not read, now or later', async () => {
  const r = room()
  r.voice.write('1', 'Lo dejé en el escritorio.', { ...last, aloud: false })
  r.voice.write('1', 'Lo dejé en el escritorio.', last)
  await r.settle()
  assert.deepEqual(r.log.said, [])
})

test('an «ajá» answers a question it asks, and nothing else it tells', async () => {
  const r = room()
  r.voice.write('1', 'Está en el menú Formato.', last)
  await r.settle()
  assert.deepEqual(r.log.telling, [true])
  await r.ends()
  assert.deepEqual(r.log.telling, [true, false])
  r.voice.write('2', '¿Borro también las copias?', last)
  await r.settle()
  assert.equal(r.log.said.at(-1), '¿Borro también las copias?')
  assert.deepEqual(r.log.telling, [true, false])
})

test('a voice that fails is not asked for the same thing for ever', async () => {
  const r = room()
  r.breaks()
  r.voice.write('1', 'Son las cuatro de la tarde.', last)
  await r.settle()
  assert.deepEqual(r.log.said, [])
  r.voice.write('1', 'Son las cuatro de la tarde.', last)
  await r.settle()
  assert.deepEqual(r.log.said, [])
})
