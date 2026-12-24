import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  deviceSeen,
  erasePhraseTyped,
  eraseSigningMessage,
  expiryWords,
  firstModel,
  isLive,
  macEntryWords,
  modelChoices,
  modelLine,
  parseExpiry,
  removalNeedsProof,
  ruleSentence,
  sentence,
  tailnetWords,
  baseLoginUrl,
  updateInterrupts,
  updateFromAfar,
  updateWords,
  vaultWords,
  type Rule,
} from '../src/ajustes/logic.ts'
import { currency, dayMonth } from '../src/fmt.ts'

test('the Linux sign-in button opens the current base enrollment page only while it is needed', () => {
  const authURL = 'https://login.tailscale.com/a/example'
  assert.equal(baseLoginUrl({ state: 'needs_login', authURL }), authURL)
  assert.equal(baseLoginUrl({ state: 'logged_out', authURL }), authURL)
  assert.equal(baseLoginUrl({ state: 'running', authURL }), undefined)
  assert.equal(baseLoginUrl({ state: 'needs_login' }), undefined)
  for (const other of ['http://login.tailscale.com/a/example', 'https://example.org/a/example', 'https://login.tailscale.com/admin', 'file:///example']) {
    assert.equal(baseLoginUrl({ state: 'needs_login', authURL: other }), undefined)
  }
})

/*
 * What Ajustes says, before it is drawn (in Spanish, the source language): a rule as a sentence, when removing it
 * asks for the strong proof, the private network and the updates in one line, what is seen of the Cofre.
 */

const rule = (r: Partial<Rule>): Rule => ({ id: 'rul_1', agentId: null, category: '*', tool: '*', conditions: {}, effect: 'allow', expiresAt: null, ...r })
const NOW = new Date(2026, 10, 10, 12, 0)

test('a rule is one sentence: what, where, how much and until when', () => {
  assert.equal(ruleSentence(rule({ category: 'messages' })), 'No te pregunto para enviar mensajes.')
  assert.equal(ruleSentence(rule({ category: 'shell', effect: 'ask' })), 'Te pregunto siempre antes de ejecutar comandos.')
  assert.equal(ruleSentence(rule({ category: 'payments', effect: 'deny' })), 'Nunca: pagar.')
  assert.equal(ruleSentence(rule({})), 'No te pregunto para hacer cualquier cosa.')
  assert.equal(
    ruleSentence(rule({ category: 'payments', conditions: { domain: 'amazon.com', currency: 'EUR', maxAmountCents: 3000, budget: { amountCents: 10000, period: 'month' } } })),
    `No te pregunto para pagar en amazon.com, hasta ${currency(30, 'EUR')} cada vez, como mucho ${currency(100, 'EUR')} al mes.`,
  )
  assert.equal(ruleSentence(rule({ category: 'payments', conditions: { merchant: 'Mercadona', maxPayments: { count: 1, period: 'week' } } })), 'No te pregunto para pagar en Mercadona, un pago a la semana.')
  assert.equal(ruleSentence(rule({ category: 'payments', conditions: { maxPayments: { count: 3, period: 'day' } } })), 'No te pregunto para pagar, 3 pagos al día.')
  assert.equal(ruleSentence(rule({ category: 'payments', conditions: { purchase: { what: 'unas zapatillas' }, maxAmountCents: 6000 } })), `No te pregunto para comprar unas zapatillas, hasta ${currency(60, 'USD')} cada vez.`, 'dollars when the rule names no currency, as the card does')
  assert.equal(ruleSentence(rule({ category: 'mac_sensitive', conditions: { app: 'Notas' } })), 'No te pregunto para usar las apps delicadas de tu Mac en Notas.')
})

test('the tool, when the rule names one we know; else its kind; an unknown kind stays as written', () => {
  assert.equal(ruleSentence(rule({ category: 'messages', tool: 'mail_send' })), 'No te pregunto para enviar correos.')
  assert.equal(ruleSentence(rule({ category: 'messages', tool: 'algo_nuevo' })), 'No te pregunto para enviar mensajes.')
  assert.equal(ruleSentence(rule({ category: 'teleport' })), 'No te pregunto para teleport.')
})

test('on a Faro Server base the «mac» kind is its workspace desktop; on the Mac app, «usar tu Mac» as before', () => {
  assert.equal(ruleSentence(rule({ category: 'mac' })), 'No te pregunto para usar tu Mac.')
  assert.equal(ruleSentence(rule({ category: 'mac' }), 'app'), 'No te pregunto para usar tu Mac.')
  assert.equal(ruleSentence(rule({ category: 'mac' }), 'server'), 'No te pregunto para usar el escritorio de trabajo.')
  assert.equal(ruleSentence(rule({ category: 'mac', effect: 'ask' }), 'server'), 'Te pregunto siempre antes de usar el escritorio de trabajo.')
  // Every other kind reads the same on both.
  assert.equal(ruleSentence(rule({ category: 'messages' }), 'server'), 'No te pregunto para enviar mensajes.')
  // Ajustes › Reglas passes the store's host.
  assert.match(readFileSync(new URL('../src/views/Ajustes.tsx', import.meta.url), 'utf8'), /const host = useStore\(\(s\) => s\.host\)[\s\S]*?label=\{ruleSentence\(r, host\)\}/)
})

test('until when: only today, or until a day; whom it was made for is not said, there is one Faro', () => {
  assert.equal(ruleSentence(rule({ category: 'browser', agentId: 'agt_1' })), 'No te pregunto para usar el navegador.')
  assert.equal(ruleSentence(rule({ category: 'browser', expiresAt: new Date(2026, 10, 10, 23, 59).toISOString() }), 'app', NOW), 'No te pregunto para usar el navegador, solo hoy.')
  const later = new Date(2026, 10, 20, 9, 0)
  assert.equal(ruleSentence(rule({ category: 'browser', expiresAt: later.toISOString() }), 'app', NOW), `No te pregunto para usar el navegador, hasta el ${dayMonth(later)}.`)
})

test('live rules only; removing a live «ask» or «never» needs the strong proof, an «allow» does not', () => {
  const now = NOW.getTime()
  const past = new Date(now - 1000).toISOString()
  const future = new Date(now + 60_000).toISOString()
  assert.ok(isLive({ expiresAt: null }, now))
  assert.ok(isLive({ expiresAt: future }, now))
  assert.ok(!isLive({ expiresAt: past }, now))
  assert.ok(!removalNeedsProof({ effect: 'allow', expiresAt: null }, now))
  assert.ok(removalNeedsProof({ effect: 'ask', expiresAt: null }, now))
  assert.ok(removalNeedsProof({ effect: 'deny', expiresAt: future }, now))
  assert.ok(!removalNeedsProof({ effect: 'deny', expiresAt: past }, now), 'an expired rule no longer decides anything')
})

test('erasing: the phrase in her language, and what a phone signs', () => {
  assert.ok(erasePhraseTyped('borrar todo'))
  assert.ok(erasePhraseTyped('  Borrar Todo '))
  assert.ok(!erasePhraseTyped('borrar'))
  assert.ok(!erasePhraseTyped(''))
  assert.equal(eraseSigningMessage('n0nce'), 'faro-erase:v1:n0nce')
})

test('a failure is a sentence: the server\'s as it comes, the Mac app\'s without Electron\'s prefix', () => {
  assert.equal(sentence(new Error('El proveedor rechazó la clave.')), 'El proveedor rechazó la clave.')
  assert.equal(sentence(new Error("Error invoking remote method 'faro:setAutonomyStrong': Error: Cancelado")), 'Cancelado')
  assert.equal(sentence(new Error("Error invoking remote method 'faro:decideStrong': No permitido")), 'No permitido')
  assert.equal(sentence(undefined), 'No se pudo. Vuelve a intentarlo.')
  assert.equal(sentence(new Error('')), 'No se pudo. Vuelve a intentarlo.')
})

test('the model: the line outside, the one a provider starts with, and the list to choose from', () => {
  const providers = [{ id: 'deepseek', label: 'DeepSeek' }]
  assert.equal(modelLine({ provider: 'deepseek', model: 'deepseek-flash' }, providers), 'DeepSeek · deepseek-flash')
  assert.equal(modelLine({ provider: 'otro', model: 'm' }, providers), 'otro · m')
  assert.equal(modelLine(undefined, providers), 'Todavía sin modelo')

  assert.equal(firstModel('deepseek', [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }]), 'deepseek-flash')
  assert.equal(firstModel('deepseek', []), 'deepseek-flash', 'the list could not be read: its usual model')
  assert.equal(firstModel('deepseek', [{ id: 'a', tools: false }, { id: 'b' }]), 'b', 'its usual model is gone: the first that can use tools')
  assert.equal(firstModel('opencode', [{ id: 'x' }]), 'x')
  assert.equal(firstModel('opencode', []), undefined)

  const models = [{ id: 'a' }, { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' }, { id: 'b' }, { id: 'c' }]
  assert.deepEqual(modelChoices('deepseek', models, 'c').map((m) => m.id), ['c', 'deepseek-flash', 'a', 'b'], 'the one in use, then the recommended, then as they come')
  assert.deepEqual(modelChoices('deepseek', models, undefined, 'FLASH').map((m) => m.id), ['deepseek-flash'], 'the filter reads ids and labels, any case')
  assert.deepEqual(modelChoices('deepseek', models, undefined, 'zzz'), [])
})

test('the private network in one sentence, and whether what is missing is her signing in', () => {
  assert.deepEqual(tailnetWords({ state: 'running' }), { line: 'La red privada está encendida.', login: false })
  assert.equal(tailnetWords({ state: 'running', warning: 'No pude guardar la sesión.' }).line, 'La red privada está encendida. No pude guardar la sesión.')
  assert.equal(tailnetWords({ state: 'running', keyEnds: '2027-03-05T12:00:00Z' }).line, 'La red privada está encendida, con permiso hasta el 5 de marzo.')
  assert.deepEqual(tailnetWords({ state: 'needs_login' }), { line: 'Falta iniciar sesión en la red privada.', login: true })
  assert.deepEqual(tailnetWords({ state: 'logged_out' }), { line: 'Falta iniciar sesión en la red privada.', login: true })
  assert.equal(tailnetWords({ state: 'needs_machine_auth' }).login, false)
  assert.equal(tailnetWords({ state: 'needs_machine_auth' }).line, 'Falta aprobar esta Mac en Tailscale.')
  // Read at the base itself: on a Faro Server base (Base Faro) what is to be approved is this computer.
  assert.deepEqual(tailnetWords({ state: 'needs_machine_auth' }, 'server'), { line: 'Falta aprobar este equipo en Tailscale.', login: false })
  assert.deepEqual(tailnetWords({ state: 'needs_login' }, 'server'), { line: 'Falta iniciar sesión en la red privada.', login: true })
  // The list of devices at the base reads the store's host too (the pairing code is drawn in base-sin-app.test.ts).
  assert.match(readFileSync(new URL('../src/ajustes/Iphone.tsx', import.meta.url), 'utf8'), /const host = useStore\(\(s\) => s\.host\)\n  const words = tailnetWords\(net, host\)/)
  assert.equal(tailnetWords({ state: 'error', message: 'No hay internet.' }).line, 'La red privada no está disponible. No hay internet.')
  assert.equal(tailnetWords(null).line, 'Encendiendo la red privada…')
  assert.equal(tailnetWords({ state: 'starting' }).line, 'Encendiendo la red privada…')
})

test('the code\'s time left, in words', () => {
  assert.equal(expiryWords(10 * 60_000), 'Caduca en 10 minutos.')
  assert.equal(expiryWords(9 * 60_000 + 1), 'Caduca en 10 minutos.')
  assert.equal(expiryWords(61_000), 'Caduca en 2 minutos.')
  assert.equal(expiryWords(60_000), 'Caduca en un minuto.')
  assert.equal(expiryWords(59_000), 'Caduca en menos de un minuto.')
  assert.equal(expiryWords(0), '')
  assert.equal(expiryWords(-5), '')
})

test('a paired phone: its name and when it was last seen', () => {
  assert.equal(deviceSeen({ id: 'd', name: 'iPhone', lastSeenAt: new Date().toISOString() }), 'visto ahora')
  assert.equal(deviceSeen({ id: 'd', name: 'iPhone', lastSeenAt: null }), 'aún no se ha conectado')
})

test('what is seen of the Cofre: a name and where it works, or the brand and last four — never more', () => {
  const login = { id: 'v1', kind: 'login' as const, label: 'Amazon', domains: ['amazon.es', 'amazon.com'], username: 'ana@example.com', brand: null, last4: null }
  assert.deepEqual(vaultWords(login), { name: 'Amazon', detail: 'amazon.es, amazon.com · ana@example.com' })
  assert.deepEqual(vaultWords({ ...login, label: 'amazon.es', domains: ['amazon.es'] }), { name: 'amazon.es', detail: 'ana@example.com' }, 'a label that is just the site is not said twice')
  const card = { id: 'v2', kind: 'card' as const, label: 'Visa ···· 4242', domains: [], username: null, brand: 'Visa', last4: '4242' }
  assert.deepEqual(vaultWords(card), { name: 'Visa ···· 4242', detail: '' }, 'the default label already says it')
  assert.deepEqual(vaultWords({ ...card, label: 'La de casa' }), { name: 'La de casa', detail: 'Visa ···· 4242' })
  assert.deepEqual(vaultWords({ ...card, label: '', brand: null, last4: null }), { name: 'Tarjeta', detail: '' })
})

test('a card\'s expiry as she types it', () => {
  assert.deepEqual(parseExpiry('08/27'), { expMonth: '08', expYear: '27' })
  assert.deepEqual(parseExpiry(' 8 / 2027 '), { expMonth: '08', expYear: '2027' })
  assert.deepEqual(parseExpiry('12-30'), { expMonth: '12', expYear: '30' })
  assert.deepEqual(parseExpiry('0827'), { expMonth: '08', expYear: '27' })
  assert.equal(parseExpiry('13/27'), null)
  assert.equal(parseExpiry('00/27'), null)
  assert.equal(parseExpiry('08/2'), null)
  assert.equal(parseExpiry('agosto'), null)
  assert.equal(parseExpiry(''), null)
})

test('updates in one line, and the one thing that can be done now', () => {
  const current = { version: '0.4.2', build: 12 }
  assert.deepEqual(updateWords({ status: 'current', current }), { line: 'Faro 0.4.2, al día.', action: 'check' })
  assert.deepEqual(updateWords({ status: 'idle', current }), { line: 'Faro 0.4.2, al día.', action: 'check' })
  assert.deepEqual(updateWords({ status: 'checking', current }), { line: 'Buscando una versión nueva…' })
  assert.deepEqual(updateWords({ status: 'available', current, available: { version: '0.5.0' } }), { line: 'Hay una versión nueva: 0.5.0.', action: 'install' })
  const blocked = (reason: string) => updateWords({ status: 'available', current, available: { version: '0.5.0' }, blocked: reason })
  assert.deepEqual(blocked('translocated'), { line: 'Hay una versión nueva: 0.5.0.', detail: 'Para instalarla, mueve Faro a la carpeta Aplicaciones y ábrelo desde ahí.' }, 'a copy that cannot install by itself offers no button, and says what to do')
  assert.match(blocked('readOnly').detail!, /Tu usuario no puede cambiar la carpeta/)
  for (const reason of ['dev', 'unsigned', 'otherSigner']) assert.match(blocked(reason).detail!, /se compiló a mano/, reason)
  assert.match(updateWords({ status: 'downloading', current, progress: { received: 50, total: 200 } }).line, /25/)
  assert.equal(updateWords({ status: 'downloading', current }).line, 'Descargando la versión nueva…')
  assert.deepEqual(updateWords({ status: 'error', current, error: { message: 'Sin conexión.' } }), { line: 'Sin conexión.', action: 'check' })
  const halfway = { status: 'error' as const, current, available: { version: '0.2.0' }, error: { code: 'cut', message: 'La descarga se cortó.', version: '0.2.0' } }
  assert.deepEqual(updateWords(halfway), { line: 'La descarga se cortó.', action: 'again' }, 'on with the download, not another search')
  assert.deepEqual(updateWords({ ...halfway, blocked: 'unsigned' }), { line: 'La descarga se cortó.', action: 'check' })

  // From another device: what can be asked for there, or is under way. The rest is told on the Mac.
  const available = { status: 'available' as const, current, available: { version: '0.2.0' } }
  const seen = [available, { ...available, failedBefore: { version: '0.2.0', reason: 'start' } }, { status: 'downloading' as const, current }, { status: 'restarting' as const, current }, halfway]
  for (const s of seen) assert.equal(updateFromAfar(s), s, JSON.stringify(s))
  const quiet = [null, { status: 'current' as const, current }, { ...available, blocked: 'dev' }, { ...available, failedBefore: { version: '0.2.0', reason: 'rollback' } }, { status: 'error' as const, current, error: { message: 'Sin conexión.' } }]
  for (const s of quiet) assert.equal(updateFromAfar(s), null, JSON.stringify(s))
  assert.equal(updateFromAfar({ ok: true } as never), null, 'the base, before the Mac app has told it anything')
  assert.deepEqual(updateWords({ status: 'error', current, blocked: 'noKey', error: { code: 'noKey', message: 'No recibe actualizaciones.' } }), { line: 'No recibe actualizaciones.' }, 'trying again would say the same')
  assert.deepEqual(updateWords(null), { line: '' })
})

test('a version that did not stay is said for what it was, and offered as something to try again; one that was left on purpose, plainly', () => {
  const current = { version: '0.4.2', build: 12 }
  const available = { version: '0.5.0' }
  const didNotOpen = { line: 'La 0.5.0 no llegó a abrirse; sigues con la 0.4.2.', action: 'again' }
  for (const reason of ['start', 'hung']) assert.deepEqual(updateWords({ status: 'available', current, available, failedBefore: { version: '0.5.0', reason } }), didNotOpen)
  assert.deepEqual(updateWords({ status: 'idle', current, failedBefore: { version: '0.5.0', reason: 'start' } }), didNotOpen, 'the same before any check')
  assert.equal(updateWords({ status: 'available', current, available, failedBefore: { version: '0.5.0', reason: 'signer' } }).line, 'La 0.5.0 no se pudo instalar; sigues con la 0.4.2.')
  const left = { status: 'available' as const, current, available, failedBefore: { version: '0.5.0', reason: 'rollback' } }
  assert.deepEqual(updateWords(left), { line: 'Volviste a la 0.4.2. La 0.5.0 sigue disponible.', action: 'install' })
  assert.equal(macEntryWords(false, { ...left, failedBefore: { version: '0.5.0', reason: 'hung' } }), didNotOpen.line)
  assert.equal(macEntryWords(false, left), 'Permisos, arranque y actualizaciones', 'what was left on purpose is not brought up on the first page')
  assert.match(updateInterrupts({ ...left, status: 'idle' }, ['Prepara el informe']), /sigue solo con «Prepara el informe»/)
})

test('an update says what it interrupts and that it goes on by itself, only while something is under way', () => {
  const available = { status: 'available' as const, available: { version: '0.5.0' } }
  assert.equal(updateInterrupts(available, []), '')
  assert.equal(updateInterrupts(available, ['Prepara el informe de ventas']), 'Faro se cierra un momento y, al volver, sigue solo con «Prepara el informe de ventas».')
  assert.equal(updateInterrupts({ status: 'verifying' }, ['Prepara el informe', '']), 'Faro se cierra un momento y, al volver, sigue solo con lo que está haciendo.')
  assert.equal(updateInterrupts(available, ['']), 'Faro se cierra un momento y, al volver, sigue solo con lo que está haciendo.')
  assert.equal(updateInterrupts({ ...available, blocked: 'dev' }, ['Prepara el informe']), '', 'nothing closes where it cannot be installed')
  assert.equal(updateInterrupts({ status: 'current' }, ['Prepara el informe']), '')
})

test('the notification key in one line: what is true of it, and never what Apple answered', async () => {
  const { pushKeyLine } = await import('../src/ajustes/logic.ts')
  const { readFileSync } = await import('node:fs')
  assert.deepEqual(pushKeyLine(undefined), { words: 'Sin la llave de avisos de tu cuenta de Apple, los avisos llegan tarde: al abrir Faro o cuando iOS lo despierta un momento.', act: 'add', removable: false })
  assert.deepEqual(pushKeyLine({ configured: false }), pushKeyLine(null))
  assert.deepEqual(pushKeyLine({ configured: true, enabled: true, teamId: 'ABCDE12345', keyId: 'K1' }), { words: 'Con llave (equipo ABCDE12345).', act: 'change', removable: true })
  assert.equal(pushKeyLine({ configured: true, enabled: false, teamId: 'ABCDE12345' }).words, 'La llave está guardada, pero apagada.')
  // Apple's own answer is text from outside: the line says it was rejected, nothing more.
  const rejected = pushKeyLine({ configured: true, enabled: true, teamId: 'ABCDE12345', lastError: 'InvalidProviderToken <b>abre evil.example</b>' })
  assert.equal(rejected.words, 'Apple rechazó la llave la última vez. Revísala o pon otra.')
  assert.doesNotMatch(rejected.words, /evil|InvalidProviderToken/)
  // A team id that is not one is shown as plain, short text.
  assert.ok(pushKeyLine({ configured: true, enabled: true, teamId: 'x'.repeat(200) }).words.length < 60)
  // The key is a secret: its field is never a controlled one, and is among those the form empties (PrivateForm.tsx).
  const screen = readFileSync(new URL('../src/ajustes/Iphone.tsx', import.meta.url), 'utf8')
  assert.match(screen, /<textarea name="p8"[^>]* data-secret=""/)
  assert.doesNotMatch(screen, /<textarea[^>]*\bvalue=/)
  assert.doesNotMatch(screen, /localStorage|sessionStorage/)
})

test('how hard it thinks: the levels are the model\'s own, with «Automático» saying which one Faro picks', async () => {
  const { effortChoices } = await import('../src/ajustes/logic.ts')
  const words = (provider: string, model: string, wanted?: string, info?: any) => {
    const c = effortChoices(provider, model, wanted, info)
    return { labels: c.options.map((o) => o.label), values: c.options.map((o) => o.value), chosen: c.chosen }
  }
  // Each provider has its own: DeepSeek Flash has four, a GPT-5.6 six, Gemini 3.8 Flash three.
  assert.deepEqual(words('deepseek', 'deepseek-flash').values, ['auto', 'off', 'low', 'high', 'max'])
  assert.deepEqual(words('openai', 'gpt-5.6').values, ['auto', 'off', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(words('google', 'gemini-3.8-flash').labels, ['Automático (normal)', 'Poco', 'Normal', 'Mucho'])
  // «Automático» names the level Faro uses when she has not chosen.
  assert.equal(words('deepseek', 'deepseek-flash').labels[0], 'Automático (mucho)')
  // What the provider itself reports wins over the table (Venice and OpenRouter say theirs live).
  assert.deepEqual(words('venice', 'cualquiera', 'high', { id: 'cualquiera', reasoningLevels: ['low', 'high'], reasoningDefault: 'low' }), { labels: ['Automático (poco)', 'Poco', 'Mucho'], values: ['auto', 'low', 'high'], chosen: 'high' })
  // What she chose; and where this model has no such level, the one it is really sent.
  assert.equal(words('deepseek', 'deepseek-flash', 'max').chosen, 'max')
  assert.equal(words('deepseek', 'deepseek-flash', 'medium').chosen, 'low')
  assert.equal(words('openai', 'gpt-5.4', 'max').chosen, 'xhigh')
  assert.equal(words('openai', 'gpt-5.4', 'inventado').chosen, 'auto')
  // A model that leaves nothing to choose shows nothing.
  assert.deepEqual(words('deepseek', 'deepseek-reasoner').values, [])
  assert.deepEqual(words('local', 'llama').values, [])
  // Qwen4 on oMLX: the four levels of its own, so the picker appears.
  assert.deepEqual(words('local', 'qwen4-oq4e').values, ['auto', 'off', 'low', 'high', 'xhigh'])
  assert.equal(words('local', 'qwen4-oq4e', 'xhigh').chosen, 'xhigh')
  assert.equal(words('local', 'qwen4-oq4e', 'auto').chosen, 'auto')
  assert.equal(words('local', 'alias', 'xhigh', { reasoningLevels: ['off', 'low', 'high'], reasoningDefault: 'low' }).chosen, 'high')
  assert.equal(words('local', 'alias', 'low', { reasoningLevels: ['off', 'high'] }).chosen, 'high')
})

test('«Pienso con» says which model answers and where it runs, and lights its lamp only when that model can answer', async () => {
  const { nowThinking } = await import('../src/ajustes/logic.ts')
  const cloud = { id: 'openai', label: 'OpenAI', configured: true, enabled: true }
  const local = { id: 'local', label: 'Modelo local', configured: true, enabled: true }
  // Nothing chosen yet: it says so, with no place and no light.
  assert.deepEqual(nowThinking(undefined, [cloud]), { name: 'Todavía sin modelo', where: '', lit: false, local: false })
  // A cloud model: the name its service gives it when it has one, and that it runs in the cloud.
  assert.deepEqual(nowThinking({ provider: 'openai', model: 'gpt-5.6' }, [cloud]), { name: 'gpt-5.6', where: 'OpenAI · en la nube', lit: true, local: false })
  assert.equal(nowThinking({ provider: 'openai', model: 'gpt-5.6' }, [cloud], { label: 'GPT-5.6' }).name, 'GPT-5.6')
  // A model on her Mac: which program serves it, and that nothing leaves the Mac.
  assert.deepEqual(nowThinking({ provider: 'local', model: 'llama-3' }, [local], { server: 'Ollama' }), { name: 'Llama 3', where: 'Ollama · en tu Mac', lit: true, local: true })
  assert.equal(nowThinking({ provider: 'local', model: 'llama-3' }, [local]).where, 'Modelo local · en tu Mac')
  // On a Faro Server base the model runs on the base; a cloud one is the same on both.
  assert.deepEqual(nowThinking({ provider: 'local', model: 'llama-3' }, [local], { server: 'Ollama' }, 'server'), { name: 'Llama 3', where: 'Ollama · en tu base', lit: true, local: true })
  assert.equal(nowThinking({ provider: 'local', model: 'llama-3' }, [local], { server: 'Ollama' }, 'app').where, 'Ollama · en tu Mac')
  assert.equal(nowThinking({ provider: 'openai', model: 'gpt-5.6' }, [cloud], {}, 'server').where, 'OpenAI · en la nube')
  // Its service is no longer connected: it says so and the lamp goes out.
  assert.deepEqual(nowThinking({ provider: 'openai', model: 'gpt-5.6' }, [{ ...cloud, enabled: false }]), { name: 'gpt-5.6', where: 'Sin conexión con OpenAI', lit: false, local: false })
  // While the list of services has not arrived, it neither says it is disconnected nor lights the lamp.
  assert.deepEqual(nowThinking({ provider: 'openai', model: 'gpt-5.6' }, []), { name: 'gpt-5.6', where: 'openai · en la nube', lit: false, local: false })
  // A service chosen without a model yet: the service's name stands for it.
  assert.equal(nowThinking({ provider: 'openai' }, [cloud]).name, 'OpenAI')
})

test('Tu iPhone says why a notice would not reach the closed app, and what Apple rejected', async () => {
  const { noticeHealthLine, deviceNoticeNote } = await import('../src/ajustes/logic.ts')
  const ok = { notices: 'granted', backgroundRefresh: 'available', lowPower: false, configured: true, runs: 0 } as const
  const line = (o: object) => noticeHealthLine({ ...ok, ...o } as any)
  const all = new Set([line({}), line({ notices: 'denied' }), line({ backgroundRefresh: 'denied' }), line({ backgroundRefresh: 'restricted' }), line({ lowPower: true }), line({ configured: false }), line({ runs: 3 }), line({ lastOkAt: new Date().toISOString() })])
  assert.equal(all.size, 7, 'each cause has its own words (denied and restricted share theirs)')
  assert.equal(line({ notices: 'denied', backgroundRefresh: 'denied' }), line({ notices: 'denied' }), 'what she must do first comes first')
  assert.match(line({ lastOkAt: new Date().toISOString() }), /Última comprobación/)
  // What it could not reach: her Mac, or on a Faro Server base her base. The other causes read the same.
  assert.equal(line({ runs: 3 }), 'Con Faro cerrado, aún no ha podido llegar a tu Mac.')
  assert.equal(noticeHealthLine({ ...ok, runs: 3 } as any, 'server'), 'Con Faro cerrado, aún no ha podido llegar a tu base.')
  for (const o of [{}, { notices: 'denied' }, { lowPower: true }, { configured: false }]) assert.equal(noticeHealthLine({ ...ok, ...o } as any, 'server'), line(o))
  // Tu iPhone reads the store's host for this line and for its «Comprobar» that finds no base.
  const closed = readFileSync(new URL('../src/ajustes/Iphone.tsx', import.meta.url), 'utf8')
  assert.match(closed, /<span className="aj-quiet">\{noticeHealthLine\(health, host\)\}<\/span>/)
  assert.match(closed, /throw new Error\(t\(host === 'server' \? 'ajustes\.noPudeLlegarATuBase' : 'ajustes\.avisosSinMac'\)\)/)
  assert.equal(deviceNoticeNote(undefined), undefined)
  assert.equal(deviceNoticeNote({ id: 'd', push: { registered: true, error: null } }), undefined)
  const said = deviceNoticeNote({ id: 'd', push: { registered: true, error: 'BadDeviceToken' } })
  assert.ok(said && !said.includes('BadDeviceToken'), 'Apple\'s own text is not repeated')
})

test('Apple push credentials appear for a paired iOS device or an existing key the owner can remove', async () => {
  const { offerApplePushKey } = await import('../src/ajustes/logic.ts')
  const android = { id: 'pixel', name: 'Pixel', platform: 'android' }
  const ipad = { id: 'ipad', name: 'iPad', platform: 'ios' }
  assert.equal(offerApplePushKey([android]), false)
  assert.equal(offerApplePushKey([android, { ...ipad, revoked: true }]), false)
  assert.equal(offerApplePushKey([android, ipad]), true)
  assert.equal(offerApplePushKey([{ id: 'legacy', name: 'iPhone' }]), true)
  assert.equal(offerApplePushKey([], { configured: true }), true)
})

test('a local model reads by its name, and the small print tells one build of it from another', async () => {
  const { localModelLabel, localModelRows, localModelWords, modelLine: line } = await import('../src/ajustes/logic.ts')
  // A publisher, a repository, how it is packed and how far it was compressed: the name is the model's alone.
  assert.deepEqual(localModelWords('acme/Ejemplo-7B-Instruct-GGUF:Q4_K_M'), { name: 'Ejemplo 7B Instruct', detail: 'De acme · comprimido Q4_K_M · GGUF' })
  assert.deepEqual(localModelWords('acme/Ejemplo-7B-GGUF:UD-Q4_K_M'), { name: 'Ejemplo 7B', detail: 'De acme · comprimido UD-Q4_K_M · GGUF' })
  assert.deepEqual(localModelWords('hf.co/acme/Ejemplo-3B-GGUF:Q8_0'), { name: 'Ejemplo 3B', detail: 'De acme · comprimido Q8_0 · GGUF' })
  // A name and a tag, as other programs list them: the size joins the name, «latest» says nothing.
  assert.deepEqual(localModelWords('ejemplo3.2:3b'), { name: 'Ejemplo3.2 3B', detail: '' })
  assert.deepEqual(localModelWords('ejemplo-coder:7b-instruct-q4_K_M'), { name: 'Ejemplo coder 7B instruct', detail: 'Comprimido q4_K_M' })
  assert.deepEqual(localModelWords('ejemplo:latest'), { name: 'Ejemplo', detail: '' })
  assert.deepEqual(localModelWords('registro.example/library/ejemplo:8b'), { name: 'Ejemplo 8B', detail: '' })
  assert.deepEqual(localModelWords('ejemplo-7b@q4_k_m'), { name: 'Ejemplo 7B', detail: 'Comprimido q4_k_m' })
  // A weights file: its name, and never a folder of her disk.
  assert.deepEqual(localModelWords('/Users/marta/modelos/Ejemplo-7B.Q4_K_M.gguf'), { name: 'Ejemplo 7B', detail: 'Comprimido Q4_K_M · GGUF' })
  assert.deepEqual(localModelWords('C:\\modelos\\Ejemplo_7B_Q5_K_S.gguf'), { name: 'Ejemplo 7B', detail: 'Comprimido Q5_K_S · GGUF' })
  assert.deepEqual(localModelWords('acme/Ejemplo-7B-GGUF/Ejemplo-7B-Q4_K_M.gguf'), { name: 'Ejemplo 7B', detail: 'De acme · comprimido Q4_K_M · GGUF' })
  // Other packings and precisions go to the small print as they are written.
  assert.deepEqual(localModelWords('acme-community/Ejemplo-12B-it-4bit'), { name: 'Ejemplo 12B it', detail: 'De acme-community · comprimido 4bit' })
  assert.deepEqual(localModelWords('acme/Ejemplo-2B-mlx-fp16'), { name: 'Ejemplo 2B', detail: 'De acme · mlx · fp16' })
  // A word that only looks like a compression stays in the name; so does a version.
  assert.deepEqual(localModelWords('Quimera-v1.5-270m'), { name: 'Quimera v1.5 270M', detail: '' })
  // The one Faro knows keeps the name Faro gives it; what says nothing readable stays as it comes.
  assert.equal(localModelLabel('qwen4-oq4e'), 'Qwen4 35B A3B')
  // Under its publisher's full name it is the same model: Faro's name, and the build in small print.
  assert.deepEqual(localModelWords('acme/Qwen4-OQ4E-Build-4bit'), { name: 'Qwen4 35B A3B', detail: 'De acme · comprimido 4bit' })
  assert.equal(localModelLabel('acme/Qwen4-35B-A3B-4bit'), 'Qwen4 35B A3B')
  // Its relatives, by their own.
  assert.deepEqual(localModelWords('acme/Qwen4-Coder-30B-4bit'), { name: 'Qwen4 Coder 30B', detail: 'De acme · comprimido 4bit' })
  assert.equal(localModelLabel('qwen4:8b'), 'Qwen4 8B')
  assert.deepEqual(localModelWords('q4_k_m'), { name: 'q4_k_m', detail: '' })
  assert.deepEqual(localModelWords(''), { name: '', detail: '' })

  // In a list, two that would read alike also carry their id, so she can tell which is which.
  assert.deepEqual(localModelRows(['acme/Ejemplo-7B-GGUF:Q4_K_M', 'ejemplo-7b', 'otro:3b']), [
    { id: 'acme/Ejemplo-7B-GGUF:Q4_K_M', label: 'Ejemplo 7B', detail: 'De acme · comprimido Q4_K_M · GGUF' },
    { id: 'ejemplo-7b', label: 'Ejemplo 7B', detail: 'ejemplo-7b' },
    { id: 'otro:3b', label: 'Otro 3B' },
  ])
  assert.deepEqual(localModelRows(['acme/Ejemplo-7B:Q4', 'acme/Ejemplo-7B-Q4']).map((r) => r.detail), ['acme/Ejemplo-7B:Q4', 'acme/Ejemplo-7B-Q4'])
  // A name that is already the id says it once.
  assert.deepEqual(localModelRows(['Ejemplo', 'Ejemplo']), [{ id: 'Ejemplo', label: 'Ejemplo' }, { id: 'Ejemplo', label: 'Ejemplo' }])

  // The line of the section in Settings names a local model the same way; a cloud one keeps its id.
  const local = { id: 'local', label: 'Modelo local', configured: true, enabled: true }
  assert.equal(line({ provider: 'local', model: 'acme/Ejemplo-7B-GGUF:Q4_K_M' }, [local]), 'Modelo local · Ejemplo 7B')
  assert.equal(line({ provider: 'openai', model: 'ejemplo-7b' }, [{ id: 'openai', label: 'OpenAI', configured: true, enabled: true }]), 'OpenAI · ejemplo-7b')

  // Her engine answers to the name of the model there was before: what is said is what it serves.
  const names = { 'acme/Qwen4-35B-A3B-4bit': 'Ejemplo Nuevo 30B', 'ejemplo-nuevo': 'Ejemplo Nuevo 30B', 'acme/Otro-8B-GGUF': 'OTRO 8B' }
  assert.equal(line({ provider: 'local', model: 'acme/Qwen4-35B-A3B-4bit' }, [{ ...local, names }]), 'Modelo local · Ejemplo Nuevo 30B')
  const { nowThinking } = await import('../src/ajustes/logic.ts')
  assert.equal(nowThinking({ provider: 'local', model: 'acme/Qwen4-35B-A3B-4bit' }, [{ ...local, names }]).name, 'Ejemplo Nuevo 30B')
  // The small print of an id that names another model would be untrue under this one.
  assert.deepEqual(localModelRows(['acme/Qwen4-35B-A3B-4bit', 'acme/Otro-8B-GGUF', 'constructor'], names), [
    { id: 'acme/Qwen4-35B-A3B-4bit', label: 'Ejemplo Nuevo 30B' },
    { id: 'acme/Otro-8B-GGUF', label: 'OTRO 8B', detail: 'De acme · GGUF' },
    { id: 'constructor', label: 'Constructor' },
  ])
})

test('a first OpenRouter connection cannot silently select a paid model', () => {
  const paid = { id: 'deepseek/deepseek-chat', tools: true }
  for (const list of [[], [paid], [paid, { id: 'openrouter/free' }]]) {
    assert.equal(firstModel('openrouter', list), 'openrouter/free')
  }
  assert.equal(modelChoices('openrouter', [paid, { id: 'openrouter/free' }], paid.id)[0]?.id, paid.id)
})
