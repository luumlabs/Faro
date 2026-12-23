import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { Link } from '../src/api/link.ts'
import { KEY_SENTENCE } from '../src/components/chat/proton-key.ts'
import { PROVIDER_KEY_SENTENCE, PROVIDER_OFFER_SENTENCE } from '../src/components/chat/provider-key.ts'
import { t as text } from '../src/i18n/index.ts'
import { AGENT, exchange, openChat, permission } from './support/chat-page.ts'
import { FakeEvent, settle } from './support/dom.ts'

/*
 * Two kinds of card of the chat while the link to her base is not confirmed (api/link.ts), over the real store and a
 * Mac the test holds:
 *  - a permission whose card broke (ui/SafePermission.tsx) keeps its «Ahora no», greyed until the link is live, and
 *    nothing is decided meanwhile; live, it says no, once;
 *  - the private forms (chat/Private.tsx: an account, a provider's key, the card of a key Faro found, Proton's
 *    password) say «Sin conexión» in plain words where the link is `away` (there App.tsx says it to a screen reader,
 *    once), and as an alert where the link is always live and only the socket is down (the web, the Mac app: nothing
 *    else says it); what went wrong with what she sent is an alert, as before.
 * Invented people, keys and ids only.
 */

const NOT_LIVE: Link[] = ['settling', 'slow', 'away']
const CNV = 'cnv_faro'
/** Half a login: her words open the account form. */
const HERS = 'mi contraseña de Cuadernia es Gato2024'
const NO_LINK = text('chat.vivoSinConexion')
/** A private request of the Mac's, still open. */
const open = (id: string, more: object) => ({ id, conversationId: CNV, status: 'pending', token: '0f8fad5b-d9cb-469f-a165-70867728950e', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), ...more })
const groq = (id: string, more: object = {}) => open(id, { provider: 'groq', label: 'Groq', ...more })

/** Her chat. `answer`: what the Mac says of the forms it waits for, or of what she sends. */
async function chat(t: TestContext, answer?: (method: string, path: string) => unknown) {
  const c = await openChat(t, [{ id: CNV, title: 'Faro', main: true, said: exchange('f', 2) }], { answer })
  return {
    ...c,
    button: (label: string) => c.$$('.thread button').find((b) => c.words(b) === label)!,
    /** What a card says under its buttons, each line with what makes a screen reader say it (its role, its aria-live). */
    said: () => c.$$('.ask-error').map((p) => [c.words(p), p.getAttribute('role'), p.getAttribute('aria-live')]),
    submit: async () => {
      c.$('form.private').dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }))
      await settle(20)
    },
    decided: () => c.calls.filter((x) => x.path.endsWith('/decide')).map((x) => [x.path, x.body.decision]),
  }
}
const plain = (words: string) => [words, null, null]
const alert = (words: string) => [words, 'alert', null]

// ── A permission whose card broke ─────────────────────────────────────────────────────────────────────────────────────

test('a permission whose card broke keeps its «Ahora no», greyed until the link is confirmed; live, it says no once', async (t) => {
  // React reports what an error boundary catches; here that is the point, not news.
  t.mock.method(console, 'error', () => {})
  let there = false
  const c = await chat(t, (method, path) => { if (!there && method === 'POST' && path.endsWith('/decide')) throw new TypeError('Load failed') })
  // A title that is no text: the card cannot be drawn, and only what it says and «Ahora no» are left (ui/Safe.tsx).
  await c.hears({ type: 'approval.created', approval: permission('apr_1', CNV, { title: ['Enviar correo a Inés'] }) })
  assert.equal(c.$('article.permit').getAttribute('aria-label'), 'Enviar correo a Inés', 'what is left of the card')
  const no = () => c.button(text('approvalCard.ahoraNo'))
  for (const link of NOT_LIVE) {
    await c.link(link)
    assert.ok(no().hasAttribute('disabled'), `«Ahora no» waits (${link})`)
    await c.press(no())
    assert.deepEqual(c.decided(), [], `nothing decided while ${link}`)
  }
  await c.link('live')
  assert.equal(no().hasAttribute('disabled'), false, 'live: it answers')
  await c.press(no())
  assert.deepEqual(c.said(), [alert(text('chat.noPudeResponder'))], 'her no did not get there, and it says so')
  there = true
  await c.press(no())
  const denied = ['/api/approvals/apr_1/decide', 'deny']
  assert.deepEqual(c.decided(), [denied, denied], 'the one that did not get there, and the one that did')
  // It folds away (ui/SafePermission.tsx).
  for (let i = 0; i < 60 && c.$$('.permit').length; i++) await settle(20)
  assert.equal(c.$$('.permit').length, 0)
})

// ── The private forms ─────────────────────────────────────────────────────────────────────────────────────────────────

test('out of reach, the account form says so in plain words; what is missing from it is still an alert', async (t) => {
  const c = await chat(t)
  await c.write(HERS)
  await c.link('away')
  assert.deepEqual(c.said(), [plain(NO_LINK)], 'away: the words, and nothing that interrupts')
  await c.link('live')
  assert.deepEqual(c.said(), [], 'live: nothing to say')
  await c.submit()
  const missing = alert(text('chat.cuentaFaltanDatos'))
  assert.deepEqual(c.said(), [missing], 'what is missing is an alert, as before')
  await c.link('away')
  assert.deepEqual(c.said(), [missing], 'and it stays the one thing said')
})

test('where the link is always live (the web, the Mac app) a socket that is down is still an alert: nothing else says it', async (t) => {
  const c = await chat(t)
  await c.write(HERS)
  assert.deepEqual(c.said(), [], 'online: nothing to say')
  await c.loses()
  assert.deepEqual(c.said(), [alert(NO_LINK)], 'the socket is down and the link stays live: said, and heard')
  await c.returns()
  assert.deepEqual(c.said(), [], 'back: nothing to say')
  // The phone, out of reach with its socket down too: App.tsx has said it, the card only shows it.
  await c.loses()
  await c.link('away')
  assert.deepEqual(c.said(), [plain(NO_LINK)], 'away: the words, and nothing that interrupts')
})

/** Each form the Mac asks for: where it waits, what she does with it, and what is said of that. */
const FORMS = {
  'a provider’s key': { path: '/api/provider-key', request: groq('kyr_1'), refused: text(PROVIDER_KEY_SENTENCE.missing, { name: 'Groq' }) },
  // The Mac says it does not work.
  'a key Faro found': { path: '/api/provider-key', request: groq('kyr_2', { offer: { fin: 'Q7w2', replaces: false } }), yes: text('chat.llaveOfertaConectar', { name: 'Groq' }), refused: text(PROVIDER_OFFER_SENTENCE.rejected, { name: 'Groq' }) },
  'Proton’s password': { path: '/api/connectors/proton/key-request', request: open('pkr_1', { email: 'lucia@correo.example' }), refused: text(KEY_SENTENCE.missing) },
} as { [name: string]: { path: string; request: object; yes?: string; refused: string } }

for (const [name, { path: where, request, yes, refused }] of Object.entries(FORMS)) {
  test(`the same in the form of ${name}`, async (t) => {
    const c = await chat(t, (method, path) => (method === 'GET' && path.startsWith(where) ? { request } : path.endsWith('/save') ? { saved: false, problem: 'rejected' } : undefined))
    await c.link('away')
    assert.deepEqual(c.said(), [plain(NO_LINK)], 'away: the words, and nothing that interrupts')
    await c.link('live')
    assert.deepEqual(c.said(), [])
    await (yes ? c.press(c.button(yes)) : c.submit())
    assert.deepEqual(c.said(), [alert(refused)], 'what went wrong is an alert, as before')
    await c.link('away')
    assert.deepEqual(c.said(), [alert(refused)])
  })
}

for (const [host, out, note, not] of [
  ['app', NO_LINK, 'chat.llavePorque', 'chat.vaDirectaATuBase'],
  ['server', text('chat.sinConexionConTuBase'), 'chat.vaDirectaATuBase', 'chat.llavePorque'],
] as const) {
  test(`the private forms name who runs the base (${host}): out of reach, and where a provider's key goes`, async (t) => {
    const c = await chat(t, (method, path) => {
      if (path === '/api/state') return { agents: [AGENT], providers: [], approvals: [], running: [], toolGroups: [], categories: [], host }
      if (method === 'GET' && path.startsWith('/api/provider-key')) return { request: groq('kyr_3') }
    })
    await c.write(HERS)
    await c.link('away')
    assert.deepEqual(c.said(), [plain(out), plain(out)], 'the account form and the key\'s')
    assert.ok(c.says(text(note, { name: 'Groq' })), 'where the key goes')
    assert.equal(c.says(text(not, { name: 'Groq' })), false)
  })
}
