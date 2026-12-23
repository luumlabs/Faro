import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fromBrowser, neverArrived, ownWords, timedOut } from '../src/api/failed.ts'
import { sentence } from '../src/ajustes/logic.ts'
import es from '../src/i18n/es/index.ts'
import en from '../src/i18n/en/index.ts'
import { exchange, openChat } from './support/chat-page.ts'

// An ApiError is an Error with a status; client.ts itself needs the browser to load.
class ApiError extends Error {
  status: number
  constructor(m: string, status: number) {
    super(m)
    this.status = status
  }
}

/*
 * A request that does not get through, anywhere in the app (the sessions sheet, a question card, a choice slide, the
 * browser handed back, dictation, Dinero, Ajustes): she reads the server's sentence or the app's own, or the screen's
 * — never «Load failed», «Failed to fetch» or «signal is aborted without reason» as the only message.
 */

test('what the browser throws is not shown; what is written for her is', () => {
  assert.equal(ownWords(new TypeError('Load failed'), 'chat.noPudeResponder'), es.chat.noPudeResponder)
  assert.equal(ownWords(new TypeError('Failed to fetch'), 'chat.noPudeResponder'), es.chat.noPudeResponder)
  assert.equal(ownWords(new DOMException('signal is aborted without reason', 'AbortError'), 'chat.noPudeLasSesiones'), es.chat.noPudeLasSesiones)
  assert.equal(ownWords(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }), 'chat.noPudeBorrarla'), es.chat.noPudeBorrarla)
  assert.equal(ownWords('nope', 'chat.noPudeBorrarla'), es.chat.noPudeBorrarla)
  assert.equal(ownWords(new Error(''), 'chat.noPudeBorrarla'), es.chat.noPudeBorrarla)
  // The server's sentence, and the app's own errors, stay.
  assert.equal(ownWords(new ApiError('Esa sesión ya no existe.', 404), 'chat.noPudeBorrarla'), 'Esa sesión ya no existe.')
  assert.equal(ownWords(new Error('Responde con los botones.'), 'chat.noPudeResponder'), 'Responde con los botones.')
  // Those of the Mac app's own process, without what Electron writes before them.
  assert.equal(ownWords(new Error("Error invoking remote method 'x': Error: No hay llavero."), 'chat.noPudeResponder'), 'No hay llavero.')
  assert.ok(fromBrowser(new TypeError('x')) && !fromBrowser(new ApiError('x', 500)) && !fromBrowser(new Error('x')))
})

test('only a request that found no way to the base is «the link»: not one that ran out of time, nor a refusal, nor a mistake of the page', () => {
  for (const message of ['Load failed', 'Failed to fetch', 'NetworkError when attempting to fetch resource.', 'The network connection was lost.']) {
    assert.equal(neverArrived(new TypeError(message)), true, message)
  }
  assert.equal(neverArrived(Object.assign(new Error('x'), { name: 'NetworkError' })), true)
  // The iPhone's tunnel gave no way to the base (api/platform.ts marks it): nothing was sent.
  assert.equal(neverArrived(Object.assign(new Error(es.platform.tunelNoRespondio), { tunnel: true })), true)
  assert.equal(neverArrived(new Error(es.platform.tunelNoRespondio)), false, 'the words alone do not say where they came from')
  const platform = readFileSync(new URL('../src/api/platform.ts', import.meta.url), 'utf8')
  assert.match(platform, /return Object\.assign\(error, \{ tunnel: true \}\)/)
  assert.match(platform, /timer = setTimeout\(\(\) => reject\(noTunnel\(\)\), checkTunnel \? TUNNEL_CHECK_MS : 10_000\)/)
  assert.match(platform, /if \(asking\.get\(key\)\?\.request !== p\) throw noTunnel\(\)/)
  assert.match(platform, /\.catch\(\(e: unknown\) => \{ throw noTunnel\(e\) \}\)\n\s+\.finally\(/)
  // The client had no base to ask (api/client.ts): the app's own sentence, with no status.
  assert.equal(neverArrived(new Error(es.store.sinConexion)), true)
  assert.equal(neverArrived(new ApiError(es.store.sinConexion, 503)), false, 'the same words from the Mac are an answer')
  // It may well have arrived: the wait ended, the link did not.
  const late = new DOMException('The operation timed out.', 'TimeoutError')
  assert.equal(neverArrived(late), false)
  assert.equal(timedOut(late), true)
  assert.equal(timedOut(new DOMException('signal is aborted without reason', 'AbortError')), false)
  assert.equal(neverArrived(new DOMException('signal is aborted without reason', 'AbortError')), false)
  // A mistake of this page's own is not the network.
  assert.equal(neverArrived(new TypeError("Cannot read properties of undefined (reading 'text')")), false)
  assert.equal(neverArrived(new TypeError("undefined is not an object (evaluating 'r.text')")), false)
  assert.equal(neverArrived(new ApiError('No hay motor de voz.', 422)), false)
  assert.equal(neverArrived('nope'), false)
  assert.equal(timedOut(undefined), false)
})

test('Ajustes does not show the browser\'s words either', () => {
  assert.equal(sentence(new TypeError('Load failed')), es.ajustes.noSePudo)
  assert.equal(sentence(new ApiError('Ya existe.', 409)), 'Ya existe.')
  assert.equal(sentence(new Error("Error invoking remote method 'x': Error: No hay llavero.")), 'No hay llavero.')
})

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

test('a message that could not be taken out of the queue is still there, and says so until it is', async (t) => {
  let reached = false
  const said = exchange('a', 3)
  Object.assign(said[2]!, { content: 'Y mira también el tiempo', queued: true })
  const chat = await openChat(t, [{ id: 'cnv_faro', title: 'Faro', main: true, said }], {
    answer: (method) => {
      if (method === 'DELETE' && !reached) throw new TypeError('Load failed')
      return undefined
    },
  })
  const row = () => chat.$$('[data-row]').find((r) => r.getAttribute('data-row') === 'a_2')!
  const takeOut = () => chat.press(row().querySelectorAll('button').find((b) => chat.words(b) === es.chat.quitar)!)
  const alert = () => chat.words(row().querySelector('[role="alert"]'))
  assert.equal(alert(), '')
  await takeOut()
  assert.equal(alert(), es.chat.noPudeQuitarlo)
  reached = true
  await takeOut()
  assert.equal(alert(), '')
  assert.deepEqual(chat.calls.filter((c) => c.method === 'DELETE').map((c) => c.path), Array(2).fill('/api/conversations/cnv_faro/queue/a_2'))
})

test('every screen that showed an error\'s message goes through the one rule', () => {
  for (const [file, key] of [
    ['chat/Sessions.tsx', 'chat.noPudeLasSesiones'],
    ['chat/Sessions.tsx', 'chat.noPudeBorrarla'],
    ['ui/AskCard.tsx', 'chat.noPudeResponder'],
    ['ui/PermissionCard.tsx', 'chat.noPudeResponder'],
    ['chat/Slides.tsx', 'chat.noPudeResponder'],
    ['chat/Handoff.tsx', 'chat.noPudeDevolverla'],
    ['chat/Composer.tsx', 'chat.noPudeEscribirLoQueDijiste'],
  ] as const) {
    const s = src(file)
    assert.ok(s.includes(`ownWords(e, '${key}')`), `${file} ${key}`)
    assert.doesNotMatch(s, /e instanceof Error \? e\.message : String\(e\)|e instanceof Error && e\.message \?/, file)
  }
  for (const cat of [es, en] as any[]) for (const k of ['noPudeLasSesiones', 'noPudeBorrarla', 'noPudeResponder']) assert.ok(cat.chat[k], k)
})
