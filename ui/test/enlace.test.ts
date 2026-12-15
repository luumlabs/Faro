import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { FakeEvent, installDom } from './support/dom.ts'
import { confirmed, cutOff, linkOf, nothingTold, QUIET_MS, STALL_MS, tell, useLinkClock, type Link, type LinkFacts, type Told } from '../src/api/link.ts'
import esUi from '../src/i18n/es/ui.ts'
import enUi from '../src/i18n/en/ui.ts'
import esWelcome from '../src/i18n/es/bienvenida.ts'
import enWelcome from '../src/i18n/en/bienvenida.ts'

/*
 * The link to her base as the iPhone shows it (api/link.ts), after the audit of the return (reconexion.md §4, §5): a
 * return that ends inside the quiet grace changes nothing on screen and says nothing; past it the lantern dims and a
 * screen reader hears it once; out of reach (her phone offline, at once, or the stall limit gone by) one line says so,
 * with a way out. The web and the Mac app are always live. Invented data only.
 */

/** The iPhone back from the background: the socket is coming back. */
const back: LinkFacts = { waits: true, phase: 'ready', ready: true, conn: 'connecting', syncing: false, pathOffline: false }
/** …and confirmed: online, the picture read again. */
const up: LinkFacts = { ...back, conn: 'online' }

test('confirmed: online with the picture read again, on a device that waits for its base; always on the web and the Mac', () => {
  assert.equal(confirmed(up), true)
  for (const not of [{ phase: 'boot' }, { ready: false }, { conn: 'connecting' }, { conn: 'offline' }, { syncing: true }] as Partial<LinkFacts>[]) {
    assert.equal(confirmed({ ...up, ...not }), false, JSON.stringify(not))
  }
  for (const f of [back, { ...back, phase: 'boot', ready: false }, { ...back, conn: 'offline' as const, pathOffline: true }, { ...back, phase: 'failed' }]) {
    assert.equal(confirmed({ ...f, waits: false }), true, JSON.stringify(f))
  }
})

test('settling inside the quiet grace, slow past it, away at the stall limit; live whenever confirmed', () => {
  assert.equal(QUIET_MS, 3000)
  assert.equal(STALL_MS, 15_000)
  assert.deepEqual([0, 1, QUIET_MS - 1].map((ms) => linkOf(back, ms)), ['settling', 'settling', 'settling'])
  assert.deepEqual([QUIET_MS, QUIET_MS + 1, STALL_MS - 1].map((ms) => linkOf(back, ms)), ['slow', 'slow', 'slow'])
  assert.deepEqual([STALL_MS, STALL_MS + 1, 3_600_000].map((ms) => linkOf(back, ms)), ['away', 'away', 'away'])
  for (const ms of [0, QUIET_MS, STALL_MS, 3_600_000]) assert.equal(linkOf(up, ms), 'live', `${ms} ms`)
  // The same for each way of not being confirmed yet: still lighting up, the socket down, the picture being read.
  for (const f of [{ ...back, phase: 'boot', ready: false }, { ...back, conn: 'offline' as const }, { ...up, syncing: true }]) {
    assert.deepEqual([0, QUIET_MS - 1, QUIET_MS, STALL_MS - 1, STALL_MS].map((ms) => linkOf(f, ms)), ['settling', 'settling', 'slow', 'slow', 'away'], JSON.stringify(f))
  }
})

test('her phone without a network is away at once; a socket that is up says otherwise', () => {
  for (const conn of ['connecting', 'offline'] as const) assert.equal(linkOf({ ...back, conn, pathOffline: true }, 0), 'away', conn)
  assert.equal(linkOf({ ...back, phase: 'boot', ready: false, pathOffline: true }, 0), 'away', 'while lighting up too')
  // Online, the picture still being read: whatever the path said last, the base answers.
  assert.equal(linkOf({ ...up, syncing: true, pathOffline: true }, 0), 'settling')
})

test('a phase with no base to wait for (pairing, the private network, a failure) is away at once', () => {
  for (const phase of ['dev', 'unpaired', 'tailnet', 'failed']) assert.equal(linkOf({ ...back, phase }, 0), 'away', phase)
})

test('the web and the Mac app are always live: their server runs beside them', () => {
  for (const f of [back, { ...back, conn: 'offline' as const, pathOffline: true }, { ...back, phase: 'boot', ready: false }, { ...up, syncing: true }]) {
    for (const ms of [0, QUIET_MS, STALL_MS]) assert.equal(linkOf({ ...f, waits: false }, ms), 'live', JSON.stringify(f))
  }
})

test('cut off: away, or a socket that is down where the link is always live; never while settling or slow', () => {
  assert.equal(cutOff('away', true), true)
  assert.equal(cutOff('away', false), true)
  assert.equal(cutOff('live', false), true, 'the Mac app and the web, as before')
  assert.equal(cutOff('live', true), false)
  for (const link of ['settling', 'slow'] as Link[]) for (const online of [true, false]) assert.equal(cutOff(link, online), false, `${link} ${online}`)
})

/** What a screen reader hears along `steps` ([link, attempt]). */
function hear(steps: [Link, number?][], from: Told = nothingTold('live')): string[] {
  let told = from
  const heard: string[] = []
  for (const [link, attempt = told.attempt as number] of steps) {
    const r = tell(told, link, attempt)
    told = r.told
    if (r.say) heard.push(r.say)
  }
  return heard
}

test('a screen reader hears nothing inside the grace, each thing once, and «back» only after something was said', () => {
  assert.deepEqual(hear([['settling'], ['live']]), [], 'a return inside the grace says nothing')
  assert.deepEqual(hear([['settling'], ['slow'], ['slow'], ['live']]), ['bienvenida.etapaMac', 'ui.conectadoDeNuevo'])
  assert.deepEqual(hear([['settling'], ['slow'], ['away'], ['away'], ['live']]), ['bienvenida.etapaMac', 'ui.sinConexion', 'ui.conectadoDeNuevo'])
  assert.deepEqual(hear([['away'], ['live']]), ['ui.sinConexion', 'ui.conectadoDeNuevo'], 'her phone offline: that alone, then back')
  // Her network back, the base still slow: not told again that it is connecting, nor again that it is out of reach.
  assert.deepEqual(hear([['away'], ['slow'], ['away'], ['live']]), ['ui.sinConexion', 'ui.conectadoDeNuevo'])
  // «Reintentar» is a new try: it may say both again; one «back» at the end.
  assert.deepEqual(hear([['settling'], ['slow'], ['away'], ['settling', 1], ['slow', 1], ['away', 1], ['live', 1]]), ['bienvenida.etapaMac', 'ui.sinConexion', 'bienvenida.etapaMac', 'ui.sinConexion', 'ui.conectadoDeNuevo'])
  // A new try that comes back inside its own grace: she was told it had gone, so she is told it is back.
  assert.deepEqual(hear([['settling'], ['slow'], ['settling', 1], ['live', 1]]), ['bienvenida.etapaMac', 'ui.conectadoDeNuevo'])
  // The next gap starts from nothing.
  assert.deepEqual(hear([['settling'], ['slow'], ['live'], ['settling'], ['live'], ['settling'], ['slow']]), ['bienvenida.etapaMac', 'ui.conectadoDeNuevo', 'bienvenida.etapaMac'])
  // In both languages.
  for (const words of [esWelcome.etapaMac, enWelcome.etapaMac, esUi.sinConexion, enUi.sinConexion, esUi.conectadoDeNuevo, enUi.conectadoDeNuevo]) assert.ok(typeof words === 'string' && words.trim())
  assert.equal(esUi.conectadoDeNuevo, 'Conectado de nuevo.')
  assert.equal(enUi.conectadoDeNuevo, 'Connected again.')
  assert.equal(esUi.sinConexion, 'No llego a tu base Faro.')
})

test('what changes her base outside the chat waits for the link too: Ajustes, the sessions sheet, resuming, «Ahora no»', () => {
  const read = (file: string) => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
  // Ajustes: the sheet stays hers to open, close and move through; its pages wait, and a wait that is a long one is
  // said under the title, with the ways out. Nothing is laid over the app for it.
  const ajustes = read('views/Ajustes.tsx')
  assert.match(ajustes, /<div ref=\{scroller\} className="aj-scroll" inert=\{link !== 'live' \|\| undefined\}>/)
  assert.match(ajustes, /\{\(link === 'slow' \|\| link === 'away'\) && \(\n\s+<p className="aj-link">\n\s+\{t\(link === 'away' \? 'ui\.sinConexion' : 'bienvenida\.etapaMac'\)\}\n\s+\{link === 'away' && <AwayActions className="aj-link-ways" word="link" \/>\}/)
  assert.doesNotMatch(ajustes, /className="aj-rail" inert/)
  const app = read('App.tsx')
  assert.match(app, /<button type="button" className="corner" aria-label=\{t\('ui\.ajustes'\)\} aria-expanded=\{settings\} onClick=/)
  assert.doesNotMatch(app, /reconnect-status/)
  assert.deepEqual(app.match(/inert=\{[^}]*\}/g), ['inert={p !== place}'], 'only the place that is not in front')
  // The sessions sheet: the list is hers to read and to move through; a new one, a new name and a deletion wait.
  const sessions = read('chat/Sessions.tsx')
  assert.equal(sessions.match(/<button type="button" className="link" disabled=\{!live\} onClick=\{onNew(Incognito)?\}>/g)?.length, 2)
  assert.match(sessions, /disabled=\{busy \|\| !live\} onClick=\{\(\) => void remove\(c\.id\)\}/)
  assert.match(sessions, /<button type="submit" className="btn" disabled=\{busy \|\| !live \|\| !name\.trim\(\)\}>/)
  assert.match(sessions, /const remove = async \(id: string\) => \{\n    if \(busy \|\| !live\) return/)
  assert.match(sessions, /if \(busy \|\| !live \|\| !title\) return/)
  assert.match(read('views/Faro.tsx'), /if \(!agent \|\| creating\.current \|\| !liveNow\.current\) return/)
  // The Bitácora's two small ones.
  assert.match(read('ui/Notices.tsx'), /disabled=\{resume\.busy \|\| !live\} onClick=\{\(\) => void resume\.run\(\(\) => setPaused\(false\)\)\}/)
  assert.match(read('ui/Trouble.tsx'), /className="link health-aside" disabled=\{!live\} onClick=\{onAside\}/)
})

test('the clock runs from the moment the link stopped being confirmed, starts again for a new try and back from the background, and marks the root', async (t) => {
  const dom = installDom()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  ;(dom.document as unknown as { visibilityState: string }).visibilityState = 'visible'
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { createRoot } = await import('react-dom/client')
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  const seen: Link[] = []
  function Probe({ f, attempt }: { f: LinkFacts; attempt: number }) {
    seen.push(useLinkClock(f, attempt))
    return null
  }
  const show = (f: LinkFacts, attempt = 0) => act(async () => root.render(createElement(Probe, { f, attempt })))
  const tick = (ms: number) => act(async () => t.mock.timers.tick(ms))
  const now = () => seen[seen.length - 1]
  const marked = () => dom.document.documentElement.getAttribute('data-link')
  try {
    await show(up)
    assert.equal(now(), 'live')
    assert.equal(marked(), 'live')
    // The socket goes: inside the grace nothing changes.
    await show(back)
    assert.equal(now(), 'settling')
    assert.equal(marked(), 'settling')
    await tick(QUIET_MS - 1)
    assert.equal(now(), 'settling')
    await tick(1)
    assert.equal(now(), 'slow')
    assert.equal(marked(), 'slow', 'art/art.css dims the lantern from here')
    await tick(STALL_MS - QUIET_MS - 1)
    assert.equal(now(), 'slow')
    await tick(1)
    assert.equal(now(), 'away')
    assert.equal(marked(), 'away')
    // «Reintentar»: a new try, with its own grace.
    await show(back, 1)
    assert.equal(now(), 'settling')
    await tick(QUIET_MS)
    assert.equal(now(), 'slow')
    // Back from the background: time spent there is not time she waited.
    await act(async () => void dom.document.dispatchEvent(new FakeEvent('visibilitychange')))
    assert.equal(now(), 'settling')
    await tick(QUIET_MS - 1)
    assert.equal(now(), 'settling')
    // A clock that comes due with the app behind says nothing: she comes back to a screen that has not changed, not
    // to «No llego a tu base» for a wait she never saw.
    ;(dom.document as unknown as { visibilityState: string }).visibilityState = 'hidden'
    await tick(STALL_MS)
    assert.equal(now(), 'settling')
    assert.equal(marked(), 'settling')
    ;(dom.document as unknown as { visibilityState: string }).visibilityState = 'visible'
    await act(async () => void dom.document.dispatchEvent(new FakeEvent('visibilitychange')))
    assert.equal(now(), 'settling')
    await tick(QUIET_MS - 1)
    assert.equal(now(), 'settling')
    await tick(1)
    assert.equal(now(), 'slow', 'in front again, the clock runs from the return')
    // Confirmed: live at once. A later gap counts from its own start, not from the first one.
    await show(up, 1)
    assert.equal(now(), 'live')
    await tick(60_000)
    await show(back, 1)
    assert.equal(now(), 'settling', 'the time it was live is not counted')
    // Her phone loses its network: away at once, without waiting for the clock.
    await show({ ...back, conn: 'offline', pathOffline: true }, 1)
    assert.equal(now(), 'away')
    // Where the link is always live, none of this.
    await show({ ...back, waits: false }, 1)
    assert.equal(now(), 'live')
    await tick(STALL_MS)
    assert.equal(now(), 'live')
    assert.equal(marked(), 'live')
  } finally {
    await act(async () => root.unmount())
    t.mock.timers.reset()
  }
  assert.equal(marked(), null, 'the mark leaves with the app')
  dom.remove()
})
