import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { t as text } from '../src/i18n/index.ts'
import { FakeEvent, settle } from './support/dom.ts'
import { exchange, openChat } from './support/chat-page.ts'
import { typeInto } from './support/fields.ts'

/*
 * A document she attaches while it is still being read (chat/Composer.tsx): from iCloud it may take a while. It has
 * its place in the field from the moment she picks it, her words wait for it, and one that cannot be read leaves by
 * itself. In the real chat; here a file is read when the test says so. Invented documents only.
 */

const FARO = 'cnv_faro'

async function page(t: TestContext) {
  const reads: { onload?: () => void; onerror?: () => void; result: string }[] = []
  const was = globalThis.FileReader
  Object.assign(globalThis, { FileReader: class { result = 'data:application/pdf;base64,JVBERi0xLjQK'; readAsDataURL() { reads.push(this) } } })
  t.after(() => void Object.assign(globalThis, { FileReader: was }))
  const c = await openChat(t, [{ id: FARO, title: 'Faro', main: true, said: exchange('f', 4, { seq: 100 }) }])
  const send = () => c.$('.round.send')
  return {
    ...c, send,
    pick: async (...names: string[]) => {
      const picker = c.$('input[type="file"]')
      Object.assign(picker, { files: names.map((name) => new File(['%PDF-1.4'], name, { type: 'application/pdf' })), value: names[0] })
      picker.dispatchEvent(new FakeEvent('change', { bubbles: true, cancelable: false }))
      await settle(20)
    },
    /** One of them is read, or cannot be. */
    read: async (i: number, well = true) => {
      if (well) reads[i]!.onload!()
      else reads[i]!.onerror!()
      await settle(40)
    },
    submit: async () => {
      c.$('form.composer').dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
      await settle(40)
    },
    /** What is attached, by name, those still being read with a dot after it. */
    attached: () => c.$$('.attached-doc').map((li) => c.words(li.querySelector('.doc-name')) + (li.getAttribute('aria-busy') === 'true' ? '…' : '')),
    sent: () => c.calls.filter((call) => call.method === 'POST' && call.path === `/api/conversations/${FARO}/messages`).map(({ body }) => [body.text, (body.files ?? []).map((f: { name: string; data: string }) => `${f.name} ${f.data}`)]),
  }
}

test('a document has its place from the moment she picks it, and her words wait for it', async (t) => {
  const c = await page(t)
  await c.pick('contrato.pdf')
  assert.deepEqual(c.attached(), ['contrato.pdf…'])
  typeInto(c.$('textarea'), 'Resúmeme este contrato')
  await settle()
  await c.submit()
  assert.deepEqual([c.sent(), c.field(), c.send().getAttribute('aria-busy')], [[], 'Resúmeme este contrato', 'true'])
  await c.read(0)
  assert.deepEqual([c.sent(), c.field(), c.attached()], [[['Resúmeme este contrato', ['contrato.pdf JVBERi0xLjQK']]], '', []])
})

test('one that cannot be read leaves by itself and says so: the others stay, and her words with them', async (t) => {
  const c = await page(t)
  await c.pick('contrato.pdf', 'anexo.pdf')
  typeInto(c.$('textarea'), 'Compáralos')
  await settle()
  await c.submit()
  await c.read(1, false)
  await c.read(0)
  assert.equal(c.words(c.$('.composer-note')), text('chat.noPudeLeerElArchivo'))
  assert.deepEqual([c.sent(), c.attached(), c.field()], [[], ['contrato.pdf'], 'Compáralos'])
  await c.submit()
  assert.deepEqual(c.sent(), [['Compáralos', ['contrato.pdf JVBERi0xLjQK']]])
})

test('taken out while it is read, it does not come back, and her words do not leave on their own', async (t) => {
  const c = await page(t)
  await c.pick('contrato.pdf', 'anexo.pdf')
  typeInto(c.$('textarea'), 'Compáralos')
  await settle()
  await c.submit()
  await c.press(c.$('.attached-doc button'))
  assert.deepEqual([c.attached(), c.send().getAttribute('aria-busy')], [['anexo.pdf…'], null])
  await c.read(0)
  await c.read(1)
  assert.deepEqual([c.attached(), c.sent(), c.field()], [['anexo.pdf'], [], 'Compáralos'])
  await c.pick('acta.pdf')
  await c.press(c.$$('.attached-doc button').at(-1)!)
  await c.read(2, false)
  assert.equal(c.$$('.composer-note').length, 0, 'nothing is said of one she took out')
})
