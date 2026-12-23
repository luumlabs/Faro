import assert from 'node:assert/strict'
import test from 'node:test'
import { spokenSentences } from '../src/components/take.ts'
import { Telling } from '../src/components/telling.ts'

const writing = { writing: true, over: false }, done = { writing: false, over: true }

/** Someone who asks for the next piece as soon as the one before is made, as the voice does. */
function listener(telling: Telling) {
  const heard: string[] = []
  let end = false
  const reading = (async () => { for await (const piece of telling) heard.push(piece); end = true })()
  return { heard, reading, over: () => end, async settle() { for (let i = 0; i < 6; i++) await null } }
}

test('each sentence is said as soon as it is whole, while the next is still being written', async () => {
  const telling = new Telling()
  assert.equal(telling.write('1', 'Está en el menú Formato', writing), false)
  const her = listener(telling)
  await her.settle()
  assert.deepEqual(her.heard, [])
  assert.equal(telling.write('1', 'Está en el menú Formato. Te lo', writing), true)
  await her.settle()
  assert.deepEqual(her.heard, ['Está en el menú Formato.'])
  telling.write('1', 'Está en el menú Formato. Te lo señalo. Pulsa ahí', writing)
  await her.settle()
  telling.write('1', 'Está en el menú Formato. Te lo señalo. Pulsa ahí.', done)
  await her.reading
  assert.deepEqual(her.heard, ['Está en el menú Formato.', 'Te lo señalo.', 'Pulsa ahí.'])
})

test('a very short beginning waits for the sentence after it, and is said alone when there is none', async () => {
  const telling = new Telling()
  telling.write('1', 'Listo. Te dejé', writing)
  const her = listener(telling)
  await her.settle()
  assert.deepEqual(her.heard, [])
  telling.write('1', 'Listo. Te dejé el cartel en el escritorio. Si', writing)
  await her.settle()
  assert.deepEqual(her.heard, ['Listo. Te dejé el cartel en el escritorio.'])
  const alone = new Telling()
  alone.write('1', 'Listo.', done)
  const other = listener(alone)
  await other.reading
  assert.deepEqual(other.heard, ['Listo.'])
})

test('what it said before a step is not said again, nor is the answer when it comes back to it', async () => {
  const telling = new Telling()
  telling.write('1', 'Voy a mirar la hoja que tienes delante. Un', writing)
  const her = listener(telling)
  await her.settle()
  telling.write('1', '', writing)
  telling.write('1', 'Son cuarenta y dos personas en la lista. Dos', writing)
  await her.settle()
  assert.deepEqual(her.heard, ['Voy a mirar la hoja que tienes delante.', 'Son cuarenta y dos personas en la lista.'])
  // It asks leave for something in between.
  telling.write('leave', 'Enviar la lista a Marta. ¿Lo hago?', { writing: false, over: false })
  await her.settle()
  telling.write('1', 'Son cuarenta y dos personas en la lista. Dos no han contestado.', done)
  await her.reading
  assert.deepEqual(her.heard.slice(2), ['Enviar la lista a Marta. ¿Lo hago?', 'Dos no han contestado.'])
})

test('what she cut short stays cut, and the answer to her new words is said', async () => {
  const telling = new Telling()
  telling.write('1', 'Hay tres formas de hacerlo. La primera es', writing)
  const her = listener(telling)
  await her.settle()
  telling.skip()
  assert.equal(telling.write('1', 'Hay tres formas de hacerlo. La primera es larga. La segunda', writing), false)
  await her.settle()
  assert.deepEqual(her.heard, ['Hay tres formas de hacerlo.'])
  assert.equal(telling.write('1', 'La más corta es desde el menú Insertar.', done), true)
  await her.reading
  assert.deepEqual(her.heard.slice(1), ['La más corta es desde el menú Insertar.'])
})

test('a voice that is let go of stops waiting for more', async () => {
  const telling = new Telling()
  telling.write('1', 'Un momento', writing)
  const words = telling[Symbol.asyncIterator]()
  const next = words.next()
  await words.return!()
  assert.equal((await next).done, true)
})

test('code is not read, whole or half written, and neither are marks nor addresses', () => {
  assert.deepEqual(spokenSentences('Copia esto:\n```sh\nls. -a\n', true), ['Copia esto:'])
  assert.deepEqual(spokenSentences('Copia esto:\n```sh\nls. -a\n```\nY **pulsa** Intro. Luego', true), ['Copia esto:', 'Y pulsa Intro.'])
  assert.deepEqual(spokenSentences('Mira [la guía](https://example.org/a). Es corta.'), ['Mira la guía.', 'Es corta.'])
})
