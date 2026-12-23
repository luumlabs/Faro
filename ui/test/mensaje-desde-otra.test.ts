import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exchange, openChat, type Talk } from './support/chat-page.ts'

/*
 * What she writes belongs to the conversation she writes it in, not to the one on screen: she may be in another by the
 * time it goes, or by the time it is known that it did not (views/Faro.tsx heldHow, chat/Sessions.tsx turnWhy,
 * chat/Elsewhere.tsx). The real chat over the real store, in a page.
 */

const talks = (): Talk[] => [
  { id: 'cnv_faro', title: 'Faro', main: true, said: exchange('f', 6, { seq: 100 }) },
  { id: 'cnv_cena', title: 'Cena del sábado', said: exchange('c', 4, { seq: 50 }) },
]
type Chat = Awaited<ReturnType<typeof openChat>>
/** She writes in «Faro» while the link is not there, and opens another conversation before it is back. */
const writeAndLeave = async (c: Chat) => {
  await c.choose('Cena del sábado')
  await c.choose('Faro')
  await c.away(async () => {
    await c.write('Compra las entradas')
    await c.choose('Cena del sábado')
  })
  assert.equal(c.title(), 'Cena del sábado')
}

test('written as the link settles, it goes to its conversation though she has opened another one meanwhile', async (t) => {
  const c = await openChat(t, talks())
  await writeAndLeave(c)
  const sent = c.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/messages'))
  assert.deepEqual(sent.map((call) => [call.path, call.body.text]), [['/api/conversations/cnv_faro/messages', 'Compra las entradas']])
  assert.deepEqual(c.$$('.elsewhere'), [], 'nothing waits for her there')
})

test('one that did not go says so wherever she is, and leads back to it', async (t) => {
  const c = await openChat(t, talks(), { answer: (method, path) => { if (method === 'POST' && path.endsWith('/messages')) throw Object.assign(new Error('No hay sitio'), { status: 507 }) } })
  await writeAndLeave(c)
  assert.match(c.words(c.$('.elsewhere')), /^Faro · tu mensaje no se envió/)
  await c.press(c.$('.who'))
  const faro = c.$$('.sheet-row').find((r) => c.words(r.querySelector('.sheet-name')) === 'Faro')!
  assert.equal(c.words(faro.querySelector('.sheet-sub')), 'Te toca · tu mensaje no se envió')
  await c.press(c.$('.sheet-close'))
  await c.press(c.$('.elsewhere'))
  assert.equal(c.title(), 'Faro')
  assert.match(c.last(), /Compra las entradas.*No se envió/)
  // Taken away there, nothing is left to say of it.
  await c.press(c.$$('.thread button').find((b) => c.words(b) === 'Quitar')!)
  await c.choose('Cena del sábado')
  assert.deepEqual(c.$$('.elsewhere'), [])
})
