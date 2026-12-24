import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { formOutcome } from '../src/components/chat/private-form.ts'
import { KEY_SENTENCE, keyComplete, keyFields } from '../src/components/chat/proton-key.ts'
import { describeStep, type Step } from '../src/components/chat/steps.ts'
import type { Message } from '../src/api/store.ts'
import { readProtonKeyAnswer, readProtonKeyRequest, type ProtonKeyRequest } from '../../shared/proton-key.ts'
import es from '../src/i18n/es/chat.ts'
import en from '../src/i18n/en/chat.ts'

/*
 * The private form where she pastes the password Proton Mail Bridge shows (ui/src/chat/Private.tsx, ProtonKey), asked
 * for while Faro connects her Proton mail by talking. What is pinned: only her address and that password leave the
 * form, to their one route, signed from the iPhone; the password is gone from its field when the request ends; and
 * every sentence she reads is a fixed one chosen by a word of the server's, never text that could repeat her secret.
 */

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
const at = (ms: number) => new Date(Date.UTC(2026, 10, 11) + ms).toISOString()
const request = (patch: Partial<ProtonKeyRequest> = {}): ProtonKeyRequest => ({ id: 'pkr_1', conversationId: 'cnv_1', status: 'pending', token: '0f8fad5b-d9cb-469f-a165-70867728950e', createdAt: at(0), updatedAt: at(0), expiresAt: at(3600_000), ...patch })

test('the form sends her address and Bridge’s password, and nothing else it was given', () => {
  assert.deepEqual(keyFields({ email: ' ana@proton.me ', password: ' abcd-efgh-ijkl ', token: 'x', domain: 'proton.me' }), { email: 'ana@proton.me', password: 'abcd-efgh-ijkl' })
  assert.equal(keyComplete({ email: 'ana@proton.me', password: 'abcd-efgh-ijkl' }), true)
  assert.equal(keyComplete({ email: 'ana', password: 'abcd-efgh-ijkl' }), false)
  assert.equal(keyComplete({ email: 'ana@proton.me', password: 'corta' }), false)
  assert.equal(keyComplete({ email: 'ana@proton.me' }), false)
})

test('the request is the server’s, read field by field', () => {
  assert.deepEqual(readProtonKeyRequest({ ...request({ email: 'ana@proton.me' }), password: 'no' }), request({ email: 'ana@proton.me' }), 'whatever else an answer carried is not kept')
  for (const bad of [null, {}, request({ token: 'corto' }), request({ status: 'abierta' as any }), request({ expiresAt: 'mañana' }), { ...request(), email: 7 }]) assert.equal(readProtonKeyRequest(bad), undefined)
})

test('how a save ended is one fixed word, read strictly from the answer or its status', () => {
  const r = request()
  const ended = (answer: unknown) => formOutcome(readProtonKeyAnswer(answer, r))
  assert.equal(ended({ saved: true, request: { ...r, status: 'saved' } }), 'saved')
  for (const problem of ['closed', 'wrong', 'certificate', 'failed'] as const) assert.equal(ended({ saved: false, problem }), problem)
  assert.equal(ended({ saved: false, problem: 'tu contraseña abcd-efgh no vale' }), 'failed', 'a problem outside the vocabulary is never shown')
  // Every outcome but «saved» has its sentence, in both languages.
  for (const key of Object.values(KEY_SENTENCE)) {
    const name = key.replace('chat.', '') as keyof typeof es
    assert.ok(typeof es[name] === 'string' && typeof en[name] === 'string', key)
  }
  assert.equal(es.protonClaveNoVale, 'Bridge no aceptó esa contraseña. Cópiala otra vez de Bridge y pégala aquí.')
  assert.equal(en.protonClaveCerrado, 'Proton Mail Bridge isn’t open on your Mac. Open it and try again.')
})

test('the form on screen: one private route, signed from the iPhone, and no sentence built from an answer (how it comes, ends and leaves: formularios-privados.test.ts)', () => {
  const all = src('chat/Private.tsx')
  const form = all.slice(all.indexOf('export function ProtonKey'))
  assert.ok(form.length > 500)
  // Her words go by the signed call (Face ID on the iPhone, plain on the Mac), to the form's own route.
  assert.match(form, /api\(\)\.signed\('POST', `\/api\/connectors\/proton\/key-request\/\$\{encodeURIComponent\(request\.id\)\}\/save`, \{ token: request\.token, \.\.\.keyFields\(values\) \}\)/)
  // The password never passes through React state, a draft or the conversation's store.
  assert.match(form, /<Field name="password" label=\{t\('chat\.protonClaveContrasena'\)\} secret \/>/)
  assert.doesNotMatch(form, /useState<string>|localStorage|setDraft|sendMessage/)
  // What she reads is chosen by the outcome's word.
  assert.match(form, /t\(KEY_SENTENCE\[problem\]\)/)
  assert.doesNotMatch(form, /\.message\b|\.error\b/, 'never the server’s own text')
  // It is one of the conversation's rows, next to the other private forms.
  assert.match(src('chat/Thread.tsx'), /<ProtonKey key=\{`proton-key:\$\{conversationId\}`\} conversationId=\{conversationId\} \/>/)
  assert.equal(es.protonClavePorque, 'No es la de tu cuenta de Proton. Va directa al llavero de tu Mac: yo nunca la veo.')
  assert.equal(en.protonClaveQue, 'Paste the password Proton Mail Bridge shows you here.')
})

test('the conversation says each step of connecting Proton as what it is, and never that a step it did not do was done', () => {
  const step = (paso: string | undefined, pending = false, outcome?: string): Step => ({ id: 'call', name: 'proton_connect', args: paso ? { paso } : {}, pending, result: pending ? undefined : ({ id: 'r', role: 'tool', toolCallId: 'call', content: 'Hecho.', outcome } as unknown as Message) })
  const said = (paso?: string) => [describeStep(step(paso, true), new Map()).title, describeStep(step(paso), new Map()).title]
  assert.deepEqual(said(), ['Mirando cómo está Proton', 'Miré cómo está Proton'])
  assert.deepEqual(said('descargar'), ['Descargando y verificando Proton Mail Bridge', 'Preparé Proton Mail Bridge'])
  assert.deepEqual(said('instalar'), ['Instalando Proton Mail Bridge', 'Instalé Proton Mail Bridge'])
  assert.deepEqual(said('abrir'), ['Abriendo Proton Mail Bridge', 'Abrí Proton Mail Bridge'])
  assert.deepEqual(said('clave'), ['Preparando el formulario privado', 'Preparé el formulario privado'])
  assert.deepEqual(said('comprobar'), ['Comprobando tu correo de Proton', 'Comprobé tu correo de Proton'])
  assert.deepEqual(said('desconectar'), ['Desconectando Proton', 'Desconecté Proton'])
  // Refused for lack of her yes, or called out of turn: the server marks it, and the line does not say «Instalé».
  assert.doesNotMatch(describeStep(step('instalar', false, 'blocked'), new Map()).title, /Instal/)
  for (const k of ['protonMiro', 'protonPreparo', 'protonInstalo', 'protonAbrio', 'protonPidioClave', 'protonComprobo', 'protonDesconecto'] as const) assert.ok(en[k] && es[k], k)
})

