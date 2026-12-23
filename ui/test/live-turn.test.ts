/*
 * The live picture in the conversation (chat/Live.tsx, chat/WorkLine.tsx, chat/Handoff.tsx), by its rules without a
 * screen (components/chat/live.ts) and against the server's real routes and bridge:
 *
 *  - it shows by itself under the line of the turn that is running — never behind the opened steps, never for a
 *    finished turn, one per conversation;
 *  - «Tomar el control» → she holds the window (a plain request, the window stays hidden) → «Devolver el control»
 *    gives back the very hold she saw;
 *  - nothing in the interface can put Faro's browser window on the Mac's screen;
 *  - on the phone the keyboard never leaves what she types in out of sight, the page she drives takes the room the
 *    thread has, and the keyboard left up by the message she sent does not cover the picture;
 *  - while she holds a window there is always exactly one way to give it back on screen.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { BrowserBridge } from '../../server/src/services/bridge.ts'
import { browserRoutes } from '../../server/src/api/browser.ts'
import { applyControl, heldWhy, type ControlEntry } from '../src/api/browser-control.ts'
import { revealBy } from '../src/api/keyboard.ts'
import { turnSurface } from '../src/api/live-preview.ts'
import { holdCard, LIVE_DWELL_MS, LIVE_FOLD_MS, LIVE_GRACE_MS, LIVE_REST_MS, LIVE_SWAP_MS, liveRoom, liveShown, liveShownWait, liveStages, liveStagesWait, lowersKeyboard, returnBrowser, takeBrowser, takenSurface, turnFloor, turnLive, type LiveShown, type LiveStages, type LiveSurface } from '../src/components/chat/live.ts'

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
const row = (name: string, state = 'done') => ({ step: { name }, state })

test('the picture shows by itself from the first step in the browser or in an app, only for the running turn', () => {
  const steps = [row('web_search'), row('browser_open', 'running')]
  assert.equal(turnLive({ live: true, surface: turnSurface(steps), handoff: false, taken: undefined }), 'browser')
  assert.equal(turnLive({ live: true, surface: turnSurface([row('mac_open_app', 'running')]), handoff: false, taken: undefined }), 'computer')
  assert.equal(turnLive({ live: true, surface: turnSurface([row('web_search', 'running')]), handoff: false, taken: undefined }), undefined, 'nothing to look at')
  // A finished turn keeps its one line of words: its picture is gone, whatever it did.
  assert.equal(turnLive({ live: false, surface: 'browser', handoff: false, taken: undefined }), undefined)
  assert.equal(turnLive({ live: false, surface: undefined, handoff: false, taken: 'browser' }), undefined)
})

test('an announced next surface cannot displace the picture during a handoff or an owned window', () => {
  const surface = turnSurface([row('browser_snapshot', 'waiting'), row('mac_ui', 'running')])
  assert.equal(surface, 'browser')
  assert.equal(turnLive({ live: true, surface, handoff: true, taken: undefined }), undefined)
  const next = turnSurface([row('browser_snapshot'), row('mac_ui', 'running')])
  assert.equal(turnLive({ live: true, surface: next, handoff: false, taken: 'browser' }), 'browser')
  assert.equal(turnLive({ live: true, surface: next, handoff: false, taken: undefined }), 'computer')
})

test('the picture leaves as soon as Faro stops using the page, not when the turn ends: a grace, a slow fold, and it is gone', () => {
  const T = 1_000_000
  const using = (rows: { step: { name: string }; state: string }[], answering = false, extra: { handoff?: boolean; taken?: 'browser' | 'computer' } = {}) =>
    turnLive({ live: true, surface: turnSurface(rows, answering), handoff: !!extra.handoff, taken: extra.taken })
  let shown: LiveShown | undefined
  const at = (ms: number, wanted: ReturnType<typeof using>, o: { live?: boolean; cut?: boolean } = {}) => (shown = liveShown(shown, { wanted, live: o.live ?? true, cut: o.cut ?? false, now: T + ms }))

  // In the browser: there, whole, for as long as it is — also between two steps in it, however long Faro thinks.
  assert.deepEqual(at(0, using([row('browser_open', 'running')])), { surface: 'browser' })
  assert.deepEqual(at(60_000, using([row('browser_open'), row('browser_click')])), { surface: 'browser' })
  assert.equal(liveShownWait(shown, T + 60_000), undefined, 'nothing is counted while it is in use')
  // Faro goes on to another tool: the picture stays through the grace…
  const elsewhere = [row('browser_open'), row('browser_click'), row('memory_search', 'running')]
  assert.deepEqual(at(61_000, using(elsewhere)), { surface: 'browser', idleSince: T + 61_000 })
  assert.equal(liveShownWait(shown, T + 61_000), LIVE_GRACE_MS)
  assert.deepEqual(at(61_000 + LIVE_GRACE_MS - 1, using(elsewhere)), { surface: 'browser', idleSince: T + 61_000 })
  // …and a step back in the browser inside it keeps it there, without a blink.
  assert.deepEqual(at(62_000, using([...elsewhere.slice(0, 2), row('memory_search'), row('browser_snapshot', 'running')])), { surface: 'browser' })
  // It writes its answer: after the grace it folds, slowly, and then it is gone — while the turn still runs.
  const done = [row('browser_open'), row('browser_click')]
  assert.deepEqual(at(70_000, using(done, true)), { surface: 'browser', idleSince: T + 70_000 })
  assert.deepEqual(at(70_000 + LIVE_GRACE_MS, using(done, true)), { surface: 'browser', idleSince: T + 70_000, foldSince: T + 70_000 + LIVE_GRACE_MS })
  assert.equal(liveShownWait(shown, T + 70_000 + LIVE_GRACE_MS), LIVE_FOLD_MS)
  assert.equal(at(70_000 + LIVE_GRACE_MS + LIVE_FOLD_MS - 1, using(done, true))?.foldSince, T + 70_000 + LIVE_GRACE_MS, 'still folding')
  assert.equal(at(70_000 + LIVE_GRACE_MS + LIVE_FOLD_MS, using(done, true)), undefined)
  assert.equal(liveShownWait(shown, T + 80_000), undefined)

  // The turn ends with the picture up: no grace is owed, it folds at once (also half way through a grace).
  shown = { surface: 'computer' }
  assert.deepEqual(at(0, undefined, { live: false }), { surface: 'computer', idleSince: T, foldSince: T })
  assert.equal(at(LIVE_FOLD_MS, undefined, { live: false }), undefined)
  shown = { surface: 'browser', idleSince: T }
  assert.deepEqual(at(1500, undefined, { live: false }), { surface: 'browser', idleSince: T, foldSince: T + 1500 })
  // Used again while it folds: whole again.
  assert.deepEqual(at(1600, 'browser'), { surface: 'browser' })

  // What she holds stays, whatever Faro goes on to do; «Te toca» takes the page without a second picture folding beside its card.
  assert.equal(using(done, true, { taken: 'browser' }), 'browser')
  assert.equal(using(elsewhere, false, { taken: 'computer' }), 'computer')
  shown = { surface: 'browser' }
  assert.equal(at(0, using([row('browser_handoff', 'waiting')], false, { handoff: true }), { cut: true }), undefined)
  // A turn that never used anything has nothing to fold.
  shown = undefined
  assert.equal(at(0, undefined), undefined)
  assert.equal(at(0, undefined, { live: false }), undefined)
})

test('the line folds the picture in its own box, cut only while it folds, and tells the thread nothing: the page keeps its place by itself', () => {
  const line = src('chat/WorkLine.tsx')
  assert.match(line, /useLiveShown\(turnLive\(\{ live, surface: live \? turnSurface\(rows, !working\) : undefined, handoff, taken \}\), live \|\| moved, handoff\)/)
  // A stretch the run went on below (a mark) keeps its picture its moment, and gives it up to «Te toca» as the live one does.
  assert.match(line, /const handoff = useStore\(\(s\) => \(live \|\| moved\) && !!pendingHandoff\(s, conversationId\)\)/)
  assert.match(line, /<div className=\{`live-fold\$\{surface\.foldSince !== undefined \? ' away' : ''\}`\}>\s*<LiveView conversationId=\{conversationId\} surface=\{surface\.surface\} \/>/)
  const css = src('styles/live.css')
  const fold = css.slice(css.indexOf('.live-fold {'), css.indexOf('/* Dentro del turno la imagen ya está'))
  assert.match(fold, /\.live-fold \{[^}]*grid-template-rows: 1fr;[^}]*transition:\s*grid-template-rows var\(--calm\) var\(--ease\),\s*opacity var\(--calm\) var\(--ease\);/)
  assert.match(fold, /\.live-fold\.away \{[^}]*grid-template-rows: 0fr;[^}]*opacity: 0;[^}]*pointer-events: none;/)
  // Whole, nothing clips it (its header sticks to the top of the thread); folding, it is cut to its shrinking box.
  assert.doesNotMatch(fold.slice(0, fold.indexOf('.live-fold.away')), /overflow/)
  assert.match(fold, /\.live-fold\.away > \.live-turn \{[^}]*min-height: 0;[^}]*overflow: hidden;/)
  // The fold outlasts its transition (tokens.css --calm), so the picture is never taken away half folded.
  const calm = Number(/--calm: (\d+)ms/.exec(src('styles/tokens.css'))![1])
  assert.ok(calm > 0 && calm < LIVE_FOLD_MS)
})

test('the line draws it outside the opened steps: she does not open anything to see it', () => {
  const line = src('chat/WorkLine.tsx')
  const view = line.indexOf('<LiveView ')
  const steps = line.indexOf('className="work-open"')
  assert.ok(view > 0 && steps > 0)
  assert.ok(view < steps, 'before the steps, not inside them')
  assert.equal(/\{open && canOpen && \([^]*<LiveView /.test(line), false)
  // …and only the live stretch of the running turn is `live` (chat/Thread.tsx): one picture per conversation.
  assert.match(src('chat/Thread.tsx'), /live=\{live && i === last\} moved=\{live && i !== last\}/)
})

test('«Te toca» has the picture while Faro asked for her hand; a window she took stays under its turn', () => {
  assert.equal(turnLive({ live: true, surface: 'browser', handoff: true, taken: undefined }), undefined, 'the card shows the page then')
  assert.equal(turnLive({ live: true, surface: undefined, handoff: false, taken: 'browser' }), 'browser', 'Faro went on to something else: her stage stays')
  assert.equal(turnLive({ live: true, surface: 'browser', handoff: false, taken: 'computer' }), 'computer', 'what she holds comes first: its way back is on its picture')
  // What she holds, as the server says it: her take of the browser, or of the Mac; never a handoff.
  const person = { holder: 'person' as const, reason: 'person' as const, waiting: false, since: 1 }
  assert.equal(takenSurface({ control: { c1: person }, macHeld: null }, 'c1'), 'browser')
  assert.equal(takenSurface({ control: { c1: { ...person, reason: 'handoff' } }, macHeld: null }, 'c1'), undefined)
  assert.equal(takenSurface({ control: {}, macHeld: 'c1' }, 'c1'), 'computer')
  assert.equal(takenSurface({ control: {}, macHeld: 'c2' }, 'c1'), undefined, 'the Mac is held in another conversation')
  // The card under the thread and the turn's picture are never both there.
  assert.equal(holdCard({ running: true, handoff: false, taken: true }), false)
  assert.equal(holdCard({ running: false, handoff: false, taken: true }), true, 'the turn is over and she still holds it: there is a way to give it back')
  assert.equal(holdCard({ running: true, handoff: true, taken: false }), true)
  assert.equal(holdCard({ running: false, handoff: false, taken: false }), false)
})

/** The server's real routes and bridge, with a desktop that answers as agent-browser.ts does. */
function fixture() {
  const bridge = new BrowserBridge()
  const desktop = new EventEmitter() as any
  desktop.readyState = 1
  desktop.close = () => {}
  desktop.sent = [] as any[]
  let n = 0
  let held: string | undefined
  const key = 'cnv_fixture'
  desktop.send = (raw: string) => {
    const msg = JSON.parse(raw)
    desktop.sent.push(msg)
    if (msg.op === 'take') {
      held = `fixture-control-${++n}-take`
      desktop.emit('message', JSON.stringify({ type: 'control', sessionKey: key, holder: 'person', controlId: held, reason: 'person' }))
      desktop.emit('message', JSON.stringify({ id: msg.id, result: { ok: true, holder: 'person', controlId: held } }))
    } else if (msg.op === 'handback') {
      const controlId = held
      held = undefined
      desktop.emit('message', JSON.stringify({ type: 'control', sessionKey: key, holder: 'agent', controlId, how: 'done', source: 'live', reason: 'person' }))
      desktop.emit('message', JSON.stringify({ id: msg.id, result: { ok: true, holder: 'agent', controlId } }))
    } else if (msg.id) desktop.emit('message', JSON.stringify({ id: msg.id, result: { ok: true } }))
  }
  bridge.attach(desktop)
  const routes = browserRoutes({ bridge } as any)
  const post = async <T,>(path: string, body?: unknown): Promise<T> => {
    const route = routes.find((r) => path.endsWith(r.path.slice(r.path.lastIndexOf('/'))))!
    // No `who` and no `prove`: taking the window is a plain request (Face ID is for money and saved passwords).
    return (await route.handler({ params: { key }, body, query: new URLSearchParams() })) as T
  }
  return { bridge, desktop, key, post }
}

test('take → the stage is hers → give back: a plain request each way, for the hold she saw', async () => {
  const { bridge, desktop, key, post } = fixture()
  let control: Record<string, ControlEntry> = {}
  const { bus } = await import('../../server/src/bus.ts')
  const off = bus.subscribe((e: any) => {
    if (e.type === 'browser.control') control = applyControl(control, e)
  })
  try {
    assert.equal(heldWhy(control, key), undefined)
    await takeBrowser(post, key)
    assert.deepEqual(desktop.sent.filter((m: any) => m.op).map((m: any) => m.op), ['take'])
    // Nothing in the request asks for the window to be shown: there is no such thing to ask for.
    assert.deepEqual(Object.keys(desktop.sent.find((m: any) => m.op).params), ['sessionKey'])
    assert.equal(heldWhy(control, key), 'person', 'she holds it: the same picture is now the stage')
    assert.equal(turnLive({ live: true, surface: 'browser', handoff: false, taken: 'browser' }), 'browser')
    const controlId = control[key]!.controlId
    assert.ok(controlId)
    // Taking it again while she holds it answers with the same hold and asks the desktop nothing.
    await takeBrowser(post, key)
    assert.equal(desktop.sent.filter((m: any) => m.op === 'take').length, 1)
    // A hold that is not the one she saw is never given back by her button.
    await assert.rejects(returnBrowser(post, key, 'fixture-control-other'))
    assert.equal(bridge.isHeld(key), true)
    await returnBrowser(post, key, controlId)
    assert.equal(heldWhy(control, key), undefined, 'Faro has it again')
    assert.equal(bridge.isHeld(key), false)
  } finally {
    off()
  }
})

test('nothing in the interface can put Faro\'s browser window on the Mac\'s screen', () => {
  for (const file of ['chat/Handoff.tsx', 'chat/Live.tsx', 'chat/WorkLine.tsx', 'api/platform.ts']) {
    assert.equal(/showBrowser/.test(src(file)), false, file)
  }
  // The card offers the page itself and the way back, on the Mac as on the iPhone: no «Abrir», no «Hacerlo aquí».
  const card = src('chat/Handoff.tsx')
  assert.equal(/chat\.abrir|chat\.hacerloAqui/.test(card), false)
  for (const lang of ['es', 'en']) assert.equal(/^\s+(abrir|hacerloAqui):/m.test(src(`i18n/${lang}/chat.ts`)), false, lang)
})

test('the phone: what she types in stays in the room the keyboard leaves', () => {
  // The room: from under the page's own bar (roof) to the composer riding the keyboard (floor).
  const roof = 110
  const floor = 430
  assert.equal(revealBy({ top: 200, bottom: 201 }, roof, floor), 0, 'already in view: the page does not move')
  assert.equal(revealBy({ top: 520, bottom: 521 }, roof, floor), 91, 'under the keyboard: it comes up just enough')
  assert.equal(revealBy({ top: 40, bottom: 41 }, roof, floor), -230, 'carried above the room: it comes back down to its middle')
  assert.equal(revealBy({ top: 120, bottom: 700 }, roof, floor), 10, 'a tall field shows its first lines')
  // While she types the thread does not chase its own end (that is what carried the page out of sight).
  const live = src('chat/Live.tsx')
  assert.match(live, /function useTypingHolds\(typing: boolean\)[^]*follow\.letGo\(\)[^]*follow\.toEnd\(true\)/)
  assert.equal(live.match(/useTypingHolds\(typing\)/g)?.length, 2, 'the page and the Mac alike')
})

test('while she holds the browser or the Mac there is exactly one way back on screen, running or not', () => {
  for (const running of [true, false]) {
    for (const handoff of [true, false]) {
      for (const taken of ['browser', 'computer', undefined] as const) {
        if (!handoff && !taken) continue
        // The running turn's line is live (chat/Thread.tsx: the last agent row while the run is under way).
        const picture = turnLive({ live: running, surface: undefined, handoff, taken: running ? taken : undefined })
        const card = holdCard({ running, handoff, taken: !!taken })
        assert.equal(!!picture !== card, true, JSON.stringify({ running, handoff, taken }))
      }
    }
  }
  // Both carry the control itself: «Devolver el control» under the picture, and on the card.
  assert.match(src('chat/Live.tsx'), /function LiveActs[^]*onClick=\{onReturn\}[^]*chat\.devolverElControl/)
  assert.match(src('chat/Handoff.tsx'), /returnBrowser\(api\(\)\.post, conversationId, controlId\)/)
})

test('the phone: the page she drives takes the room the thread has, and keeps its size under the keyboard', () => {
  const down = { height: 0, moving: false }
  assert.equal(liveRoom(undefined, 682, down), 682, 'the thread\'s own height, keyboard down')
  assert.equal(liveRoom(682, 640.4, down), 640, 'the room changed (a rotation, a taller composer): followed')
  // The keyboard comes up: the thread shrinks, the page does not (a page resized under the keyboard is laid out again
  // as she types, and the field that takes her keys is switched off while its picture changes size).
  assert.equal(liveRoom(682, 426, { height: 336, moving: true }), 682)
  assert.equal(liveRoom(682, 426, { height: 336, moving: false }), 682)
  assert.equal(liveRoom(682, 540, { height: 0, moving: true }), 682, 'on its way down: not yet')
  assert.equal(liveRoom(682, 682, down), 682)
  // Taken with the keyboard already up: what there is, until it goes down.
  assert.equal(liveRoom(undefined, 426, { height: 336, moving: false }), 426)
  assert.equal(liveRoom(undefined, 0, down), undefined, 'nothing measured yet')
  // The room reaches the stylesheet as --live-room, only while she drives it on the phone; the stage is what is
  // left of it, with no height of its own in pixels, and a line of status never changes that height.
  const live = src('chat/Live.tsx')
  assert.match(live, /className=\{`live\$\{phone && held \? ' fill' : ''\}\$\{rest \? ' rest' : ''\}`\}/)
  // Under the turn, the box takes that room while the page she drives is the surface in sight.
  assert.match(live, /const fill = mobileLayout && held && stages\.shown === 'browser'\n\s+const room = useLiveRoom\(box, fill\)/)
  assert.match(live, /'--live-room': `\$\{room\}px`/)
  assert.match(src('chat/Handoff.tsx'), /const fill = mobileLayout && here\n\s+const room = useLiveRoom\(card, fill\)/)
  const css = src('styles/live.css')
  assert.match(css, /\.live-turn\.fill,\n\.ask\.handoff\.fill \{[^}]*min-height: calc\(var\(--live-room, 34rem\) - 28px - 36px\);/)
  assert.match(css, /\.live\.fill > \.live-stage\.phone \{\n\s+flex: 1 0 20rem;\n\s+height: auto;/)
  assert.match(css, /\.live\.fill > \.live-note,\n\.live > \.live-note\.over \{\n\s+position: absolute;/)
  // While she only watches too: what it says of the picture (it loads, it is late) goes over its foot, never under it.
  const stage = readFileSync(new URL('../src/chat/Live.tsx', import.meta.url), 'utf8')
  assert.equal(stage.match(/className=\{`live-note\$\{frame \? ' over' : ''\}`\}/g)?.length, 1, 'the Mac window')
  assert.equal(stage.match(/className=\{`live-note\$\{frame \|\| opening \? ' over' : ''\}`\}/g)?.length, 1, 'the page, and the box waiting for it')
})

test('the touch toolbar fits every tap target inside its own button, including the links next to zoom', () => {
  const css = src('styles/live.css')
  // The generic link pseudo-element reaches 8px to either side and 13px into the page.
  assert.match(css, /\.browser-tool\s*\{[^}]*width: 44px;[^}]*height: 44px;/)
  assert.match(css, /\.browser-tools \.link\s*\{[^}]*min-height: 44px;/)
  assert.match(css, /\.browser-tools \.link\s*\{[^}]*min-width: 44px;/)
  assert.match(css, /\.browser-tools \.link::before\s*\{[^}]*content: none;/)
})

test('the phone: the keyboard left up by the message she sent goes down when the picture appears, never while she writes', () => {
  assert.equal(lowersKeyboard({ touch: true, inComposer: true, draft: '' }), true)
  assert.equal(lowersKeyboard({ touch: true, inComposer: true, draft: '  \n' }), true)
  assert.equal(lowersKeyboard({ touch: true, inComposer: true, draft: 'y de paso' }), false, 'she is already writing something new')
  assert.equal(lowersKeyboard({ touch: true, inComposer: false, draft: '' }), false, 'another field (a private form) keeps its keyboard')
  assert.equal(lowersKeyboard({ touch: false, inComposer: true, draft: '' }), false, 'the Mac keeps the focus where it is')
  // Once, when the picture mounts under the running turn.
  assert.match(src('chat/Live.tsx'), /export const LiveView = memo\(function LiveView[^]*useEffect\(\(\) => \{[^]*lowersKeyboard\(\{ touch: mobileLayout, inComposer: !!field\.closest\('\.composer'\), draft: field\.value \}\)\) field\.blur\(\)\n\s+\}, \[\]\)/)
})

test('one box for the turn: the surface Faro went to comes into sight with its picture drawn, the one it left waits a moment out of sight', () => {
  const none = () => false
  let s = liveStages(undefined, { wanted: 'browser', drawn: none, now: 0 })
  assert.deepEqual(s, { shown: 'browser', since: 0 }, 'the first surface shows at once, with its words until its picture comes')
  // Faro goes to the Mac: it is made ready out of sight; the browser stays in sight until the Mac's picture is drawn.
  s = liveStages(s, { wanted: 'computer', drawn: none, now: 1000 })
  assert.deepEqual(s, { shown: 'browser', since: 0, other: { surface: 'computer', wanted: true, since: 1000 } })
  assert.equal(liveStages(s, { wanted: 'computer', drawn: none, now: 1400 }), s, 'still on its way: the very same value, nothing to draw again')
  assert.equal(liveStagesWait(s, 1400), LIVE_SWAP_MS - 400)
  s = liveStages(s, { wanted: 'computer', drawn: (x) => x === 'computer', now: 1450 })
  assert.deepEqual(s, { shown: 'computer', since: 1450, other: { surface: 'browser', wanted: false, since: 1450 } }, 'drawn: it takes the place, the browser rests out of sight')
  assert.equal(liveStagesWait(s, 1450), LIVE_REST_MS)
  // Back to the browser after the Mac had its moment: still drawn, it comes back without a wait.
  s = liveStages(s, { wanted: 'browser', drawn: () => true, now: 1450 + LIVE_DWELL_MS })
  assert.deepEqual(s, { shown: 'browser', since: 1450 + LIVE_DWELL_MS, other: { surface: 'computer', wanted: false, since: 1450 + LIVE_DWELL_MS } })
  // Not used again: the one it left goes out of the box.
  assert.deepEqual(liveStages(s, { wanted: 'browser', drawn: () => true, now: s.since + LIVE_REST_MS }), { shown: 'browser', since: s.since })
  assert.equal(liveStagesWait({ shown: 'browser', since: 0 }, 5), undefined, 'one surface: nothing pending')
  // A picture that never comes: the surface is shown anyway after LIVE_SWAP_MS, with its words.
  let late = liveStages({ shown: 'browser', since: 0 }, { wanted: 'computer', drawn: none, now: 5000 })
  late = liveStages(late, { wanted: 'computer', drawn: none, now: 5000 + LIVE_SWAP_MS - 1 })
  assert.equal(late.shown, 'browser')
  late = liveStages(late, { wanted: 'computer', drawn: none, now: 5000 + LIVE_SWAP_MS })
  assert.equal(late.shown, 'computer')
  // Faro came back before the Mac was shown: the Mac rests, ready for the next time.
  const back = liveStages({ shown: 'browser', since: 0, other: { surface: 'computer', wanted: true, since: 10 } }, { wanted: 'browser', drawn: none, now: 50 })
  assert.deepEqual(back, { shown: 'browser', since: 0, other: { surface: 'computer', wanted: false, since: 50 } })
})

test('a model that goes back and forth several times a second: one surface at a time, each in sight long enough to be looked at, never one without its picture', () => {
  // Faro alternates every 150 ms for six seconds; the Mac's first picture takes 400 ms to be drawn.
  let s: LiveStages = liveStages(undefined, { wanted: 'browser', drawn: () => true, now: 0 })
  const changes: number[] = []
  let wanted: LiveSurface = 'browser'
  for (let now = 150; now <= 6000; now += 150) {
    wanted = wanted === 'browser' ? 'computer' : 'browser'
    const before = s
    s = liveStages(s, { wanted, drawn: (x) => x === 'browser' || now >= 400, now })
    if (s.shown !== before.shown) changes.push(now)
    if (s.shown === 'computer') assert.ok(now >= 400, 'the Mac is never in sight before its picture is drawn')
    assert.ok(!s.other || s.other.surface !== s.shown, 'never two of one surface')
  }
  assert.ok(changes.length > 0, 'it does follow Faro')
  for (let i = 1; i < changes.length; i++) assert.ok(changes[i]! - changes[i - 1]! >= LIVE_DWELL_MS, 'each surface stays at least as long as the line\'s words')
  // The words of the line stay as long (chat/WorkLine.tsx): the picture and its line change together.
  assert.equal(LIVE_DWELL_MS, 700)
  assert.match(src('chat/WorkLine.tsx'), /const line = useSteady\(wanted, working \? 700 : 0\)/)
})

test('the turn\'s box keeps the height of its tallest picture, whichever surface it was of, and another width starts again', () => {
  // The browser's page: its picture's box begins 30 px down (its site), 450 px tall.
  let kept = turnFloor(undefined, { width: 640, top: 30, picture: 450 })
  assert.deepEqual(kept, { width: 640, reach: 480, top: 30 })
  // The Mac's window: one more line above its picture (the keyboard's), a lower window. The box keeps its foot where it was.
  kept = turnFloor(kept, { width: 640, top: 56, picture: 300 })
  assert.deepEqual(kept, { width: 640, reach: 480, top: 56 })
  assert.equal(kept.reach - kept.top, 424, 'the Mac window\'s box keeps 424 px, so the turn does not move')
  assert.equal(turnFloor(kept, { width: 640, top: 56, picture: 0 }), kept, 'no picture this moment: the very same value')
  assert.equal(turnFloor(kept, { width: 640.6, top: 56, picture: 120 }), kept, 'a fraction of a pixel is the same width')
  assert.deepEqual(turnFloor(kept, { width: 640, top: 56, picture: 600 }), { width: 640, reach: 656, top: 56 }, 'a taller window: taller box')
  assert.deepEqual(turnFloor(kept, { width: 360, top: 30, picture: 253 }), { width: 360, reach: 283, top: 30 }, 'the phone turned: from the picture there is now')
  assert.equal(turnFloor(kept, { width: 360, top: 30, picture: 0 }), undefined, 'another width with no picture yet: the box\'s own')
})

test('the box is one for the turn: both surfaces live in it, the one out of sight cannot be reached, and it is opened once', () => {
  const live = src('chat/Live.tsx')
  const view = live.slice(live.indexOf('export const LiveView = memo('))
  // One section, the turn's, drawn by LiveView alone: the surfaces are drawn in it at fixed places.
  assert.equal((live.match(/<section /g) ?? []).length, 1)
  assert.match(view, /<section ref=\{box\} className=\{`live-turn\$\{fill \? ' fill' : ''\}\$\{mine\.kept \? ' kept' : ''\}`\}/)
  assert.match(view, /\{present\('browser'\) && <BrowserLive \{\.\.\.body\('browser'\)\} \/>\}\s*\{present\('computer'\) && <MacLive \{\.\.\.body\('computer'\)\} \/>\}/)
  // Watched once for both: on screen is the box's, not each surface's.
  assert.match(view, /const seen = useOnScreen\(box\)/)
  assert.match(live, /<BrowserStage [^>]*onScreen=\{seen\} rest=\{!shown\}/)
  assert.match(live, /useMacSession\(conversationId, seen, true\)/)
  // Out of sight: not a finger, a key or a screen reader reaches it, and it has nothing under it.
  assert.equal((live.match(/inert=\{rest\} aria-hidden=\{rest \|\| undefined\}/g) ?? []).length, 2)
  assert.match(live, /\{shown && \(held \|\| !refused\) && \(\s*<LiveActs/)
  assert.match(live, /\{shown && <LiveActs /)
  assert.match(live, /const enabled = held && preview\.ready && !busy && seen && !rest/)
  // Shown only drawn: decoded before it comes into sight.
  assert.match(view, /img\.decode\(\)\.then\(done, done\)/)
  // …and a picture decoded once its surface had left the box says nothing: back later, that surface would come into
  // sight before its own picture is drawn.
  assert.match(view, /const done = \(\) => \{\n(\s*\/\/[^\n]*\n)*\s*if \(!img\.isConnected\) return\n\s*setDrawn/)
  // Boxes that went too long ago to be kept are forgotten when the next one opens: nothing stays for good.
  assert.match(view, /for \(const \[key, entry\] of boxes\) if \(entry\.left !== undefined && now - entry\.left >= LIVE_KEPT_MS\) boxes\.delete\(key\)\n\s*boxes\.set\(conversationId,/)
  const css = src('styles/live.css')
  assert.match(css, /\.live-turn \{\s*position: relative;/)
  assert.match(css, /\.live-turn > \.live\.rest \{[^}]*position: absolute;[^}]*visibility: hidden;[^}]*pointer-events: none;/)
  // Opened again at once (a mark, a new turn, Faro back in its browser): the same window does not appear again.
  assert.match(css, /\.live-turn\.kept \{\s*animation: none;\s*\}/)
  // The browser's first picture comes into a box with a page's shape, not into one line that it would push open.
  assert.match(css, /\.live-turn \.live-stage\[data-opening\]:not\(\.phone\) \{\s*aspect-ratio: 1280 \/ 900;\s*max-height: 76svh;/)
  // …only while a page is coming: one her hands could not open, or no connection, is still one calm line.
  assert.match(live, /const opening = !frame && \(preview\.state === 'opening' \|\| preview\.state === 'loading' \|\| preview\.state === 'delayed'\)/)
  assert.match(live, /data-opening=\{opening \? '' : undefined\}/)
  // While it waits, «Actualizar» sits over the foot of that box, as over a picture: the box does not grow and shrink
  // as the line comes and goes (the bench: 508 → 536 → 508 px before the first picture).
  assert.match(live, /className=\{`live-note\$\{frame \|\| opening \? ' over' : ''\}`\}/)
  // A resting surface stays out of the box's height even with its line over it (both rules weigh the same, and the
  // later one would win).
  assert.match(css, /\.live:not\(\.rest\):has\(> \.live-note\.over\) \{\s*position: relative;/)
  assert.doesNotMatch(css, /^\.live:has\(> \.live-note\.over\)/m)
  // Faro's pointer keeps up with a fast model.
  const hand = css.slice(css.indexOf('.live-hand {'), css.indexOf('.live-hand.down::before'))
  assert.doesNotMatch(hand, /var\(--calm\)/)
  assert.equal((hand.match(/var\(--quick\)/g) ?? []).length, 4)
})

test('the line\'s drawing goes on from one step to the next of the same kind, and does not flash between two steps', () => {
  const line = src('chat/WorkLine.tsx')
  // It is the drawing of the words in sight, which stay their moment: a new step of the same kind does not start its film again.
  assert.match(line, /const line = useSteady\(wanted, working \? 700 : 0\)/)
  assert.match(line, /line\.row \? actionKind\(\{ name: line\.row\.step\.name, icon: line\.row\.view\.icon \}\) : working \? 'think' : ''/)
  assert.match(line, /<ActionArt key=\{art\} kind=\{art\} still=\{held\} \/>/)
})
