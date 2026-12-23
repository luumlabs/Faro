import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { t as text } from '../src/i18n/index.ts'
import { isVaultSecretText } from '../../shared/vault-chat.ts'
import { AGENT, openChat, question, view } from './support/chat-page.ts'
import { valueOf } from './support/fields.ts'

/*
 * «Enviar tal cual» in a page (views/Faro.tsx, chat/Thread.tsx, chat/Private.tsx, ui/AskCard.tsx), over the real store,
 * drafts and questions, with a Mac the test holds. Her words that read as a password open the private form in the
 * thread; only a form her own message opened offers to send them as she wrote them, once, as any message goes; nothing
 * of them reaches a draft or the page's storage, and they are gone with the form. The same on a question's card. A Mac
 * that still reads them as a password gets the form back, with them. Invented people, sites and keys only.
 */

const CNV = 'cnv_marta'
const MESSAGES = `/api/conversations/${CNV}/messages`
const AT = '2026-11-23T09:00:00.000Z'
const GITHUB = ['ghp', 'FakeToken0123456789abTalCual'].join('_')
/** Held by the reading in every version: a value beside its label, and no whole login. */
const HELD = 'mi contraseña de Cuadernia es Gato2024'
const WHOLE = 'sitio: cuadernia.example\nusuario: marta@correo.example\ncontraseña: Gato2024'
const AS_WRITTEN = text('chat.enviarTalCual')

/** Her conversation on screen. `more`: what the Mac answers otherwise, or holds as it opens. */
async function chat(t: TestContext, more: Parameters<typeof openChat>[2] = {}) {
  const said = [
    { id: 'msg_1', seq: 1, role: 'user' as const, content: 'Hola', createdAt: AT },
    { id: 'msg_2', seq: 2, role: 'assistant' as const, content: 'Hola, Marta.', createdAt: AT },
  ]
  const c = await openChat(t, [{ id: CNV, title: 'Cuadernia', said }], more)
  const buttons = (label: string) => c.$$('button').filter((b) => c.words(b) === label)
  return {
    ...c, buttons,
    form: () => c.$$('.private-card')[0],
    line: () => c.$$('.private-line')[0],
    /** Her messages that went to the conversation (not a question's answer). */
    sent: () => c.calls.filter((call) => call.method === 'POST' && call.path === MESSAGES),
    hers: () => c.state().messages[CNV]!.filter((m) => m.id.startsWith('local:')),
  }
}
/** What the Mac says to words sent as she wrote them. */
const toAsWritten = (says: () => unknown) => ({ answer: (_method: string, path: string, body: any) => (path === MESSAGES && body?.plain ? says() : undefined) })

test('typing keeps dictation available beside a separate submit button for VoiceOver', async t => {
  const c = await chat(t)
  const control = () => c.$('.composer-go button[aria-pressed]')
  const submit = () => c.$$('.composer-go button[type="submit"]')[0]
  // What it thinks with stands first in the bubble's buttons, a button of its own: neither of the other two.
  const thinks = () => c.$('.composer-go button')
  const chip = thinks()
  assert.equal(chip.className, 'think-chip')
  assert.equal(chip.getAttribute('type'), 'button', 'it never sends the form')
  assert.equal(chip.hasAttribute('aria-pressed'), false)
  const mic = control()
  assert.ok(mic !== chip)
  assert.equal(mic.getAttribute('aria-pressed'), 'false')
  await c.draft('Hola, Faro')
  const send = submit()!
  // WebKit can retain the old accessibility role when React reuses the same DOM button.
  assert.ok(send !== mic && send !== chip)
  assert.ok(thinks() === chip, 'on the Mac it stays while she writes')
  assert.ok(control() === mic)
  assert.equal(send.getAttribute('aria-label'), 'Enviar')
  assert.equal(send.hasAttribute('aria-pressed'), false)
  await c.draft('')
  assert.equal(submit(), undefined)
  assert.ok(control() === mic)
  assert.equal(control().getAttribute('aria-pressed'), 'false')
  assert.ok(thinks() === chip)
})

test('what she writes goes once to the conversation she has open, whatever it speaks of; nothing chooses another one', async t => {
  const c = await chat(t)
  await c.write('Para la tarea del itinerario, añade una visita al museo.')
  await c.write('¿Qué hora es?')
  assert.deepEqual(c.sent().map((r) => r.body.text), ['Para la tarea del itinerario, añade una visita al museo.', '¿Qué hora es?'])
  assert.deepEqual(c.calls.filter((r) => r.method === 'POST' && r.path.startsWith('/api/faro/')), [], 'no route through a trunk')
  assert.equal(c.field(), '')
  assert.equal(c.hers().length, 2, 'both of hers on the page, in the conversation she wrote them in')
})

test('the form her message opened offers «Enviar tal cual»: one tap sends her words once, as she wrote them, and the form goes', async (t) => {
  const c = await chat(t)
  assert.equal(isVaultSecretText(HELD), true)
  await c.write(HELD)
  assert.ok(c.form(), 'her words opened the private form')
  assert.equal(c.field(), '', 'and left the field')
  assert.equal(c.hers().length, 0, 'no bubble')
  assert.equal(c.sent().length, 0, 'nothing went yet')
  const [action] = c.buttons(AS_WRITTEN)
  assert.ok(c.form()!.contains(action!), 'the way out is there')
  // Pressed twice before the page is drawn again: one message.
  await Promise.all([c.press(action!), c.press(action!)])
  assert.equal(c.sent().length, 1)
  const [sent] = c.sent()
  assert.equal(sent!.signed, undefined, 'an ordinary message: no Face ID')
  assert.equal(sent!.body.text, HELD)
  assert.equal(sent!.body.plain, true)
  assert.equal(typeof sent!.body.requestId, 'string')
  assert.equal(c.form(), undefined, 'the form went')
  assert.deepEqual(c.hers().map((m) => m.content), [HELD], 'her bubble, as any message')
  assert.doesNotMatch(c.kept(), /Gato2024/, 'nothing of it in the page\'s storage')
  assert.equal(view.readDraft(CNV), '')
})

test('the forms Faro opened itself (an account it prepared, a provider\'s key) never offer «Enviar tal cual»', async (t) => {
  const open = { conversationId: CNV, status: 'pending', token: '00000000-0000-4000-8000-000000000001', createdAt: AT, updatedAt: AT, expiresAt: '2099-01-01T00:00:00.000Z' }
  const c = await chat(t, {
    answer: (method, path) => {
      if (method === 'GET' && path.startsWith('/api/vault/create-requests')) return [{ ...open, id: 'vcr_1', agentId: AGENT.id, agentName: 'Faro', fields: { domain: 'cuadernia.example', username: 'marta@correo.example', authMethod: 'password' }, itemId: null }]
      if (method === 'GET' && path.startsWith('/api/provider-key')) return { request: { ...open, id: 'pkr_1', provider: 'groq', label: 'Groq' } }
    },
  })
  assert.equal(c.$$('.private-card').length, 2, 'both forms are on screen')
  assert.ok(c.form()!.contains(c.buttons(text('chat.cuentaGuardar'))[0]!), 'the prepared account, with its own buttons')
  assert.equal(c.buttons(AS_WRITTEN).length, 0)
  // Her own message opens a third: only that one offers it.
  await c.write(HELD)
  assert.equal(c.$$('.private-card').length, 3)
  assert.deepEqual(c.buttons(AS_WRITTEN).map((b) => b.closest('.private-card')?.getAttribute('aria-label')), [text('chat.cuentaParaTuCofre')])
})

test('closing the form drops her words: nothing is sent and nothing is kept', async (t) => {
  const c = await chat(t)
  await c.write(HELD)
  await c.press(c.buttons(text('chat.cuentaAhoraNo'))[0]!)
  assert.equal(c.form(), undefined)
  assert.equal(c.sent().length, 0)
  assert.equal(c.buttons(AS_WRITTEN).length, 0)
  assert.doesNotMatch(c.kept(), /Gato2024/)
})

test('a form for what is private by its shape has no «Enviar tal cual»; a one-time code opens no form at all', async (t) => {
  const c = await chat(t)
  await c.write(`mi token de GitHub es ${GITHUB}`)
  assert.ok(c.form(), 'the private form opened')
  assert.equal(c.buttons(AS_WRITTEN).length, 0)
  await c.press(c.buttons(text('chat.cuentaAhoraNo'))[0]!)
  await c.write('código de verificación: 482913')
  assert.equal(c.form(), undefined)
  assert.equal(c.sent().length, 0)
})

test('a whole login goes to the Cofre at once; the line under its receipts sends it as written, under the same key', async (t) => {
  const c = await chat(t)
  await c.write(WHOLE)
  const [saved] = c.sent()
  assert.equal(saved?.signed, true, 'the whole login went straight to the Cofre, with her proof')
  assert.equal(c.form(), undefined, 'no form, no confirmation')
  assert.ok(c.words(c.line()).includes(text('chat.talCualEraParaMi')))
  await c.press(c.buttons(AS_WRITTEN)[0]!)
  const [plain, ...others] = c.sent().slice(1)
  assert.deepEqual([plain!.body.plain, plain!.body.text, others.length], [true, WHOLE, 0])
  assert.equal(plain!.body.requestId, saved!.body.requestId, 'a Mac that still reads it as a password keeps nothing twice')
  assert.equal(c.line(), undefined)
})

test('the line under a whole login leaves with her next message', async (t) => {
  const c = await chat(t)
  await c.write(WHOLE)
  assert.ok(c.line())
  await c.write('Gracias, ya está')
  assert.equal(c.line(), undefined)
  assert.equal(c.sent().filter((x) => x.body.plain).length, 0)
})

test('a Mac that still reads them as a password gets the form back, with her words, and the field says they did not go', async (t) => {
  const c = await chat(t, toAsWritten(() => { throw new view.ApiError('Completa el sitio, el usuario y la contraseña en el formulario del Cofre.', 422) }))
  await c.write(HELD)
  await c.press(c.buttons(AS_WRITTEN)[0]!)
  assert.equal(c.sent().length, 1)
  assert.ok(c.form(), 'the form is back')
  assert.equal(c.buttons(AS_WRITTEN).length, 0, 'without the way that Mac does not take')
  assert.equal(c.hers().length, 0, 'no bubble is left behind')
  assert.equal(c.words(c.$('.composer-note')), text('chat.talCualNoSalio'))
})

test('a message sent as written that did not reach the Mac says so, and «Reintentar» sends it again as written', async (t) => {
  let there = false
  const c = await chat(t, toAsWritten(() => { if (!there) throw new TypeError('Load failed') }))
  await c.write(HELD)
  await c.press(c.buttons(AS_WRITTEN)[0]!)
  assert.deepEqual(c.hers().map((m) => [m.content, !!m.failed, !!m.plain]), [[HELD, true, true]])
  there = true
  await c.press(c.buttons(text('ui.reintentar'))[0]!)
  const [first, second] = c.sent()
  assert.equal(second?.body.plain, true, 'again as written')
  assert.equal(second?.body.requestId, first!.body.requestId, 'under the same key')
  assert.doesNotMatch(c.kept(), /Gato2024/)
  assert.equal(view.readDraft(CNV), '', 'never in the draft')
})

// ── A question's card ────────────────────────────────────────────────────────────────────────────────────────

let asked = 0
/** A question of Faro's in the thread, with the field for her own words open. `answer`: what the Mac says to them. */
async function card(t: TestContext, answer?: () => unknown) {
  const id = `ask_${++asked}`
  const c = await chat(t, {
    asks: [question(id, CNV, '¿Quieres que cambie la contraseña de Netflix por una nueva?', ['Sí, cámbiala', 'No, déjala'])],
    answer: (method, path) => (method === 'POST' && path.endsWith('/answer') ? answer?.() : undefined),
  })
  await c.press(c.buttons(text('ui.otraCosa'))[0]!)
  const field = () => c.$('form.ask-write input')
  return {
    ...c, field,
    reply: (words: string) => c.tell(field(), words),
    answers: () => c.calls.filter((x) => x.method === 'POST' && x.path === `/api/asks/${id}/answer`).map((x) => x.body),
  }
}

test('her answer on a card that reads as a password stays in its field, and the sentence that says so sends it as written', async (t) => {
  const c = await card(t)
  await c.reply('la nueva es Gato2024')
  assert.equal(c.answers().length, 0, 'it never left this screen')
  assert.equal(valueOf(c.field()), 'la nueva es Gato2024', 'her words stay in the field')
  assert.ok(c.words(c.$('.ask-error')).includes(text('choiceCard.pareceUnaClave')))
  await c.press(c.buttons(AS_WRITTEN)[0]!)
  assert.deepEqual(c.answers(), [{ text: 'la nueva es Gato2024', plain: true }])
  assert.equal(c.$$('.ask').length, 0, 'answered: the card went')
  assert.doesNotMatch(c.kept(), /Gato2024/)
})

test('on a card, what is private by its shape is not offered as written, and changed words lose the offer', async (t) => {
  const c = await card(t)
  await c.reply(GITHUB)
  assert.ok(c.words(c.$('.ask-error')).includes(text('choiceCard.esPrivado')))
  assert.equal(c.buttons(AS_WRITTEN).length, 0)
  await c.reply('la nueva es Gato2024')
  assert.equal(c.buttons(AS_WRITTEN).length, 1)
  await c.draft('la nueva es Gato2025', c.field())
  assert.equal(c.buttons(AS_WRITTEN).length, 0, 'the offer was for the words it held')
  assert.equal(c.answers().length, 0)
})

test('on a card, a Mac that refuses her words sent as written says why, and they are not offered again', async (t) => {
  const c = await card(t, () => { throw new view.ApiError('Introduce contraseñas y códigos en el campo privado del Cofre.', 422) })
  await c.reply('la nueva es Gato2024')
  await c.press(c.buttons(AS_WRITTEN)[0]!)
  assert.equal(c.answers().length, 1)
  // The card went while the answer travelled and is back, open; the Mac's sentence is said in a note.
  assert.equal(c.$$('.ask').length, 1, 'the question is still hers to answer')
  assert.equal(valueOf(c.field()), 'la nueva es Gato2024', 'with her words in its field')
  assert.match(c.words(c.$('.notice')), /campo privado del Cofre/)
  assert.equal(c.buttons(AS_WRITTEN).length, 0)
})
