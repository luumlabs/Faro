import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { t as text } from '../src/i18n/index.ts'
import { FakeElement, FakeEvent, installDom, settle } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { load } from './support/render.ts'

/*
 * Ajustes › Cofre in a page (acts.ts, Cofre.tsx): the filter by kind, and the private forms. What the old test of
 * this screen could not see by reading its source: the filter she chose still shows what is left, and a secret she
 * typed is out of the page the moment the form is sent, cancelled or fails. Invented accounts and words only.
 */

interface Call {
  method: string
  path: string
  body: Record<string, unknown>
}
/** What the device and the server are, here: invented rows, and a way to say «the vault changed». */
const rig = {
  vault: [] as unknown[],
  /** What the browser of the Mac's app holds. */
  browser: { connected: false, sites: [] as { site: string; signedIn: boolean }[] },
  listeners: [] as ((e: { type: string }) => void)[],
  calls: [] as Call[],
  fail: false,
  emit: (type: string) => rig.listeners.forEach((l) => l({ type })),
}
;(globalThis as unknown as { __cofre: typeof rig }).__cofre = rig

/** The two stand-ins of the page: the device and its base. */
const stands = {
  'api/platform.ts': `
    export const platform = 'web'
    export const haptic = async () => {}
    export const openExternal = async () => {}
    export const copyText = async () => true
    export const FaroSecure = {}
    export const autonomySigningMessage = () => ''
    export const biometricError = (e) => e
    export const ruleDeleteSigningMessage = () => ''
  `,
  'api/store.ts': `
    const R = () => globalThis.__cofre
    const S = { connectionEpoch: 0, browser: { connected: false }, settings: {}, conn: 'online', versions: {}, agents: [{ id: 'agt_faro', name: 'Faro', role: 'main' }] }
    export const useStore = (pick) => pick(S)
    export const getState = () => S
    export const setState = () => {}
    export const onStateChange = () => () => {}, refreshProviders = async () => {}
    export const api = () => ({
      get: async (path) => (path === '/api/vault' ? R().vault : path === '/api/agents/agt_faro/browser' ? R().browser : []),
      on: (cb) => { R().listeners.push(cb); return () => { R().listeners = R().listeners.filter((l) => l !== cb) } },
      del: async (path) => { R().calls.push({ method: 'DELETE', path }); return {} },
      post: async (path, body) => { R().calls.push({ method: 'POST', path, body }); return {} },
      signed: async (method, path, body) => {
        R().calls.push({ method, path, body })
        if (R().fail) throw new Error('No se pudo guardar')
        return {}
      },
    })
  `,
}

// The screen first, while node has no page (its language stays Spanish); then the page, then react-dom.
const { Cofre } = await load<{ Cofre: () => unknown }>('src/ajustes/Cofre.tsx', stands)
const dom = installDom()
withFields(dom)
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

const row = (id: string, kind: 'login' | 'card', label: string, extra: object = {}) => ({
  id,
  kind,
  label,
  domains: kind === 'login' ? [`${id}.example`] : [],
  username: kind === 'login' ? 'ana@mail.example' : null,
  authMethod: 'password',
  brand: kind === 'card' ? 'Visa' : null,
  last4: kind === 'card' ? '4242' : null,
  agents: ['agt_faro'],
  expiresAt: null,
  ...extra,
})
const typed = ['clave', 'nueva', 'de', 'prueba'].join('-')

const fire = (el: FakeElement, type: string) => el.dispatchEvent(new FakeEvent(type, { bubbles: true, cancelable: true }))
const words = (el: FakeElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()
const buttons = (where: FakeElement) => where.querySelectorAll('button')
const button = (where: FakeElement, text: string) => buttons(where).find((b) => words(b) === text)

async function open(t: TestContext, vault: unknown[], browser: typeof rig.browser = { connected: false, sites: [] }) {
  rig.vault = vault
  rig.browser = browser
  rig.calls.length = 0
  rig.fail = false
  rig.listeners = []
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  flushSync(() => root.render(createElement(Cofre as never)))
  await settle(60)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  return host
}
const change = async (list: unknown[]) => {
  rig.vault = list
  flushSync(() => rig.emit('vault.updated'))
  await settle(60)
}

// ── The filter by kind ────────────────────────────────────────────────────────────────────────────────────────────

test('the kind she chose is dropped when the last one of that kind goes: her other accounts are listed again', async (t) => {
  const host = await open(t, [row('a', 'card', 'Visa de prueba'), row('b', 'login', 'Sitio uno'), row('c', 'login', 'Sitio dos')])
  fire(button(host, text('ajustes.etiquetaTarjeta'))!, 'click')
  await settle()
  assert.match(words(host), /Visa de prueba/, 'only the card is listed under the chosen kind')
  assert.doesNotMatch(words(host), /Sitio uno/)

  await change([row('b', 'login', 'Sitio uno'), row('c', 'login', 'Sitio dos')])
  assert.match(words(host), /Sitio uno/)
  assert.match(words(host), /Sitio dos/)
  assert.doesNotMatch(words(host), new RegExp(text('ajustes.cofreSinResultados')), 'no «nothing matches» with no way to let go of the filter')

  // It was let go of for good: a card that arrives later does not bring the filter back and hide her accounts.
  await change([row('b', 'login', 'Sitio uno'), row('c', 'login', 'Sitio dos'), row('d', 'card', 'Otra tarjeta')])
  assert.match(words(host), /Sitio uno/, 'her accounts stay listed')
  assert.match(words(host), /Otra tarjeta/)
  const pressed = buttons(host.querySelector('.aj-cofre-kinds')!).filter((b) => b.getAttribute('aria-pressed') === 'true').map(words)
  assert.deepEqual(pressed, [text('ajustes.filtroTodas')], 'and the chip that is on is «all»')
})

test('the kinds are a group of buttons that say which one is on, and choosing another one moves it', async (t) => {
  const host = await open(t, [row('a', 'card', 'Visa de prueba'), row('b', 'login', 'Sitio uno'), row('c', 'login', 'Sitio dos', { authMethod: 'email_code' })])
  const group = host.querySelector('.aj-cofre-kinds')!
  assert.equal(group.getAttribute('role'), 'group', 'a row of buttons, not a radio group that would owe its arrow keys')
  assert.equal(group.querySelectorAll('[role="radio"]').length, 0)
  const pressed = () => buttons(group).filter((b) => b.getAttribute('aria-pressed') === 'true').map(words)
  assert.deepEqual(buttons(group).map(words), [text('ajustes.filtroTodas'), text('ajustes.etiquetaContrasena'), text('ajustes.etiquetaCodigo'), text('ajustes.etiquetaTarjeta')])
  assert.deepEqual(pressed(), [text('ajustes.filtroTodas')], 'at first, all of them')
  fire(button(group, text('ajustes.etiquetaCodigo'))!, 'click')
  await settle()
  assert.deepEqual(pressed(), [text('ajustes.etiquetaCodigo')])
  assert.match(words(host), /Sitio dos/)
  assert.doesNotMatch(words(host), /Sitio uno/)
  fire(button(group, text('ajustes.filtroTodas'))!, 'click')
  await settle()
  assert.match(words(host), /Sitio uno/, '«all» lets go of it')
})

// ── The private forms ─────────────────────────────────────────────────────────────────────────────────────────────

/** The edit form of the account `label`: its row opened, then «Editar». */
async function editing(host: FakeElement, label: string) {
  const line = buttons(host).find((b) => b.getAttribute('aria-expanded') !== null && words(b).startsWith(label))!
  if (line.getAttribute('aria-expanded') !== 'true') fire(line, 'click')
  await settle(60)
  fire(button(host, text('ajustes.editarCuenta'))!, 'click')
  await settle()
  return host.querySelector('form')!
}
const secretField = (form: FakeElement) => form.querySelector('[name="password"]')!

test('a password typed to change one leaves the page when the form is sent, before the answer, and goes only in the signed request', async (t) => {
  const host = await open(t, [row('a', 'login', 'Sitio uno'), row('b', 'login', 'Sitio dos')])
  const form = await editing(host, 'Sitio uno')
  const field = secretField(form)
  assert.equal(field.getAttribute('type'), 'password')
  assert.notEqual(field.getAttribute('data-secret'), null, 'a field the page keeps no copy of')
  typeInto(field, typed)
  assert.equal(valueOf(field), typed)
  fire(form, 'submit')
  assert.equal(valueOf(field), '', 'gone at once, not when the answer comes')
  await settle()
  assert.equal(rig.calls.length, 1)
  assert.equal(rig.calls[0]!.method, 'PATCH', 'a change to an account is signed: Face ID on the iPhone')
  assert.equal(rig.calls[0]!.path, '/api/vault/a')
  assert.equal(rig.calls[0]!.body.password, typed, 'it travels once, straight to its route')
  assert.equal(host.querySelector('form'), null, 'the form closed')
  assert.doesNotMatch(host.textContent ?? '', new RegExp(typed), 'nowhere on the page')
})

test('cancelling the form, or a save that fails, leaves no secret in the page', async (t) => {
  const host = await open(t, [row('a', 'login', 'Sitio uno'), row('b', 'login', 'Sitio dos')])
  let form = await editing(host, 'Sitio uno')
  let field = secretField(form)
  typeInto(field, typed)
  fire(button(form, text('ajustes.cancelar'))!, 'click')
  assert.equal(valueOf(field), '', 'cancelled: emptied before it goes')
  await settle()
  assert.equal(host.querySelector('form'), null)

  rig.fail = true
  form = await editing(host, 'Sitio uno')
  field = secretField(form)
  typeInto(field, typed)
  fire(form, 'submit')
  await settle()
  assert.equal(valueOf(field), '', 'a refused save keeps nothing she typed')
  assert.notEqual(host.querySelector('form'), null, 'the form stays, with her other words, to try again')
  assert.match(words(host), /No se pudo guardar/, 'and says why')
  assert.doesNotMatch(host.textContent ?? '', new RegExp(typed))
})

test('a card that cannot be sent yet says what is wrong and keeps what was typed; once sent, none of it stays', async (t) => {
  const host = await open(t, [])
  fire(button(host, text('ajustes.anadirTarjeta'))!, 'click')
  await settle()
  const form = host.querySelector('form')!
  const field = (name: string) => form.querySelector(`[name="${name}"]`)!
  const card = { number: '4242 4242 4242 4242', expiry: '9', cvc: '123', name: 'Ana Prueba' }
  for (const [name, value] of Object.entries(card)) typeInto(field(name), value)
  fire(form, 'submit')
  await settle()
  assert.equal(rig.calls.length, 0, 'nothing is sent')
  assert.ok(words(host).includes(text('ajustes.fechaNoValida')), 'it says what is wrong')
  assert.deepEqual(['number', 'cvc', 'name'].map((name) => valueOf(field(name))), [card.number, card.cvc, card.name], 'and only the date has to be typed again')

  typeInto(field('expiry'), '08/31')
  fire(form, 'submit')
  assert.deepEqual(['number', 'expiry', 'cvc'].map((name) => valueOf(field(name))), ['', '', ''], 'sent: gone at once')
  await settle()
  assert.deepEqual(rig.calls.map((c) => [c.method, c.path, c.body.number, c.body.cvc]), [['POST', '/api/vault/cards', card.number, card.cvc]])
  assert.equal(host.querySelector('form'), null, 'the form closed')
})

test('a form left without cancelling takes the secret with it', async (t) => {
  const host = await open(t, [row('a', 'login', 'Sitio uno'), row('b', 'login', 'Sitio dos')])
  const field = secretField(await editing(host, 'Sitio uno'))
  typeInto(field, typed)
  fire(buttons(host).find((b) => b.getAttribute('aria-expanded') === 'true')!, 'click')
  await settle()
  assert.equal(host.querySelector('form'), null, 'its row was closed')
  assert.equal(valueOf(field), '')
})

test('an account Faro cannot use says so in its row; changing one says nothing of who uses it', async (t) => {
  const host = await open(t, [row('a', 'login', 'Sitio uno', { agents: [] }), row('b', 'login', 'Sitio dos')])
  const says = new RegExp(text('ajustes.nadieLaUsa'))
  const line = (label: string) => buttons(host).find((b) => b.getAttribute('aria-expanded') !== null && words(b).startsWith(label))!
  fire(line('Sitio uno'), 'click')
  await settle(60)
  assert.match(words(host), says)
  fire(line('Sitio dos'), 'click')
  await settle(60)
  assert.doesNotMatch(words(host), says, 'the one it can use says nothing of it')

  const form = await editing(host, 'Sitio dos')
  // How it signs in is the only choice of the form: who may use it is not asked, there is one Faro.
  assert.equal(form.querySelectorAll('[role="group"], [role="radiogroup"]').length, 1)
  fire(form, 'submit')
  await settle()
  assert.equal('agents' in rig.calls[0]!.body && rig.calls[0]!.body.agents !== undefined, false)
})

// ── Where its browser is signed in ────────────────────────────────────────────────────────────────────────────────

test('the sites Faro is signed in to: each one closed by itself, or all at once, and read again when the Mac’s app comes back', async (t) => {
  const host = await open(t, [])
  assert.match(words(host), new RegExp(text('ajustes.sesionesSinMac')), 'without the Mac’s app there is nothing to read')
  assert.equal(button(host, text('ajustes.cerrarTodas')), undefined)

  rig.browser = { connected: true, sites: [{ site: 'renfe.example', signedIn: true }, { site: 'diario.example', signedIn: false }, { site: 'banco.example', signedIn: true }] }
  flushSync(() => rig.emit('browser.status'))
  await settle(60)
  assert.match(words(host), /banco\.example.*renfe\.example/)
  assert.doesNotMatch(words(host), /diario\.example/, 'a site with no session is not one')

  // Each word asks before it acts.
  const press = async (label: string) => {
    fire(button(host, label)!, 'click')
    await settle(60)
  }
  rig.browser = { connected: true, sites: [{ site: 'renfe.example', signedIn: true }] }
  await press(text('ajustes.cerrarSesion'))
  assert.equal(rig.calls.length, 0)
  await press(text('ajustes.siCerrar'))
  assert.deepEqual(rig.calls, [{ method: 'POST', path: '/api/agents/agt_faro/browser/sign-out', body: { site: 'banco.example' } }])
  assert.doesNotMatch(words(host), /banco\.example/, 'read again once it is closed')

  rig.calls.length = 0
  await press(text('ajustes.cerrarTodas'))
  await press(text('ajustes.siCerrarTodas'))
  assert.deepEqual(rig.calls, [{ method: 'DELETE', path: '/api/agents/agt_faro/browser' }], 'one browser, emptied once')
})
