import type { App } from '../app.ts'
import { log } from '../util.ts'
import type { ControlState, HandbackHow } from './bridge.ts'
import { say } from '../i18n/index.ts'
import { challengeOutcomeText } from '../../../shared/challenge-session.ts'
import { retryOpen, verificationRetryNote } from './browser-verification.ts'
import { closeCodeWait, givenFor } from './codes.ts'
import { nativeLive } from './native-live.ts'
import { clearThreadNotices, listActiveHandoffs, nativeViewState, publishHandoffsUpdated } from './native-view-state.ts'
import { answerThread, cutKey } from './notices.ts'
import { leftToHerNote } from './paid.ts'
import { isBackgroundConversation } from './pass.ts'
import { expireStaleMacHandoffs } from '../tools/computer.ts'
import { goOnWorking, lastRun, workWaiting, type Surface } from '../tools/request-scope.ts'

export { listActiveHandoffs }

/*
 * What follows a browser handoff once it ends (services/bridge.ts keeps who holds each window), and one of the Mac that
 * nobody gave back (tools/computer.ts keeps that one, and what follows its other endings):
 *  - its notice leaves her devices (the phone's Notification Center too), whatever ended it;
 *  - «Listo, sigue» with no browser_handoff call waiting any more (the wait ran out, Faro restarted, the run had
 *    stopped) still lets the agent go on: a turn of its own, as if she had said «sigue». Only for a window the agent
 *    asked for, or one she took and kept until a step of its run gave up waiting for it (she is told then, once, that
 *    Faro waits: a phone in her pocket). One she took while nothing waited has nothing to continue, and neither has
 *    a run she stopped;
 *  - a verification she passed while she still held the window returns it by itself (`verified`: the challenge lease
 *    was watched from the outside, services/challenge-session.ts), and the agent goes on exactly as after her press;
 *  - one the agent waits for that nobody used, or that closed, is said (leftWaiting): it is never taken for done, and it
 *    does not vanish from the person's devices as if it had been. The Mac's, the same: the person may be using it with
 *    their own hands, so it is Faro's again only once they are away.
 */

/** The notices of a handoff carry this thread: the phone opens the live view from them (api/notifications.ts). */
export const handoffThread = (conversationId: string) => `browser:${conversationId}`
/** What a conversation handed over, a page or the Mac, carries one of these. */
export const handoffThreads = (conversationId: string) => [handoffThread(conversationId), `computer:${conversationId}`]

export const RESUME_NOTE = '[Tu persona terminó en el navegador y pulsó «Listo, sigue». Sigue donde lo dejaste: lee la página con browser_snapshot antes de actuar.]'
/** The same continuation when nobody pressed anything: said as it happened. */
export const VERIFIED_NOTE = '[Tu persona pasó la verificación humana y Faro recuperó el navegador sin esperar a «Listo, sigue». Sigue donde lo dejaste: lee la página con browser_snapshot antes de actuar.]'

/** Nobody came to the page it handed over: what the turn that goes on without it is told. */
export const UNUSED_NOTE = '[Tu persona no ha usado la página que le pasaste y la tienes tú otra vez: ese paso no consta como hecho. Ya tiene un aviso, y cuando escriba «sigue» se retoma. Sigue ahora con lo que no dependa de esa página; si no queda nada, termina con una frase.]'

/** The same of the Mac, when nobody has touched it since. */
export const UNTOUCHED_MAC_NOTE = '[Tu persona no ha tocado la Mac desde que se la pasaste y la tienes tú otra vez: ese paso no consta como hecho. Ya tiene un aviso, y cuando escriba «sigue» se retoma. Sigue ahora con lo que no dependa de ese paso; si no queda nada, termina con una frase.]'
/** They were at the Mac after it was handed over, and left without a word: the step may be done. */
export const LEFT_MAC_NOTE = '[Tu persona estuvo en la Mac después de que se la pasaras y se fue sin decir si terminó. La tienes tú otra vez: mira con mac_ui si ese paso quedó hecho. Si lo está, sigue; si no, díselo en una frase.]'

/** They held it in one conversation, and this work waited for it in another. */
export const FREE_MAC_NOTE = '[Tu persona ya no tiene el control de la Mac. Vuelve a leer la app con mac_ui y sigue donde ibas, sin repetir lo que ya hiciste.]'

/** A code she gave under «Te toca» waits for its field (services/codes.ts): what the turn that goes on is told. */
export const CODE_GIVEN_NOTE = '[Tu persona te dio el código (no lo ves): ponlo con browser_code en el campo del código.]'

/** Its open notices leave every device (read): what it asked for is done or gone. */
export function clearHandoffNotices(app: Partial<Pick<App, 'db' | 'notifications'>>, conversationId: string, keep?: string) {
  clearThreadNotices(app, handoffThread(conversationId), keep)
}

/** What Faro waited for: a window of the browser, or the Mac. Without `unusedMs`, a window that closed, or the Mac as Faro did. */
type Left = { site?: string; mac?: boolean; unusedMs?: number }

/**
 * Faro waited for what the person holds no more and nobody gave back: it closed, or it went `unusedMs` unused. Said on
 * their devices and in the conversation, where «sigue» takes it up again. Its notice goes with their next message
 * there, like an answer's.
 */
function leftWaiting(app: App, conversationId: string, { site, mac, unusedMs }: Left = {}) {
  const conversation = app.conversations.find(conversationId)
  if (!conversation) return
  const { agentId, incognito, tainted } = conversation
  const title = unusedMs === undefined ? say(mac ? 'bridge.seReinicioConLaMac' : 'bridge.seCerroElNavegador') : mac ? say('bridge.teEspereEnLaMac') : site && !incognito ? say('bridge.teEspereEn', { sitio: site }) : say('bridge.teEspere')
  const body = unusedMs === undefined ? say('bridge.teEsperabaParaSeguir') : say(mac ? 'bridge.recupereLaMac' : 'bridge.recupereLaPagina', { min: Math.round(unusedMs / 60_000) })
  const line = app.conversations.add(conversationId, { role: 'assistant', content: `${title}. ${body}`, source: 'interrupted' })
  app.notifications.send({ agentId, title, body, urgency: 'normal', conversationId, thread: answerThread(conversationId), tainted, idempotencyKey: cutKey(line.id) })
}

/** Her Stop in a conversation, wherever she pressed it, or its end: its work ends, and what it had handed her with it (one she took herself stays hers). */
export function stopWork(app: App, conversationId: string): boolean {
  const stopped = app.runtime.stop(conversationId)
  app.bridge.stopHandoff(conversationId)
  nativeLive(app).stopped(conversationId)
  return stopped
}

/** Sweeps stale/expired Browser and Mac handoffs periodically without interrupting active human typing. */
export async function sweepStaleHandoffs(
  app: App,
  opts?: { now?: number; staleMs?: number; idleExpireMs?: number; expireMs?: number },
): Promise<{
  browser: { stale: string[]; expired: string[] }
  mac: { expired: boolean; staleMarked: boolean }
}> {
  const browser = app.bridge?.sweepStale
    ? await app.bridge.sweepStale(opts?.now, opts).catch(() => ({ stale: [], expired: [] }))
    : { stale: [], expired: [] }
  const mac = await expireStaleMacHandoffs(app, opts).catch(() => ({ expired: false, staleMarked: false }))
  if (opts?.now !== undefined && (browser.stale.length || browser.expired.length || mac.staleMarked || mac.expired)) {
    publishHandoffsUpdated(app, opts.now)
  }
  return { browser, mac }
}

export function wireHandoffs(app: App) {
  const waits = (surface: Surface) => (key: string, hold: string) => {
    app.runtime.needsWhatSheHolds?.(key, surface, hold)
    keepWaited(app, surface === 'mac' ? 'mac' : key, hold)
  }
  // What the agent worked for when something left unused woke it (the person's last message there, or the last run of a
  // routine), by conversation: woken again once they come back, or it runs again, or a page handed over again and again
  // would ring every half hour with nobody there.
  const woken = new Map<string, string>()
  /**
   * What the agent waited for is its own again with nobody having said it was done: said, and it goes on without it
   * (`note`). `hold`: which time she took it. `seen`: they were there, so the step may be done; the agent looks, and
   * what it finds is what is said.
   */
  const unused = (key: string, hold: string, reason: ControlState['reason'], left: Left, note: string, seen = false) => {
    if (!app.conversations.find(key)) return
    const last = `${app.conversations.lastDirectHumanId(key) ?? ''} ${lastRun(app.db, key)?.seq ?? ''}`
    // One the person took may be as they want it: that one is only said, like one that closed.
    const wakes = left.unusedMs !== undefined && reason === 'handoff' && woken.get(key) !== last && !app.runtime.isRunning(key)
    if (!wakes || !seen) leftWaiting(app, key, left)
    if (!wakes) return
    if (woken.size > 200) woken.clear()
    woken.set(key, last)
    const surface = left.mac ? 'mac' : 'browser'
    goOnWorking(app, key, workWaiting(app, key, surface, hold), note, surface, { partial: !seen })
  }
  const mac = nativeViewState(app)
  mac.unused = (hold, unusedMs, seen) => unused(hold.conversationId, String(hold.since), hold.reason, { mac: true, unusedMs }, seen ? LEFT_MAC_NOTE : UNTOUCHED_MAC_NOTE, seen)
  mac.returned = (key) => void woken.delete(key)
  mac.waits = waits('mac')
  mac.freed = ({ conversationId, since }) => {
    // As Faro starts they may have been told already (sayMacWentBack).
    if (waited(app).mac !== String(since)) return
    keepWaited(app, 'mac')
    each(whoWaits(app, 'mac', String(since)), 'freed mac', (id) => {
      if (id !== conversationId) goOnWorking(app, id, workWaiting(app, id, 'mac', String(since)), FREE_MAC_NOTE, 'mac')
    })
  }
  app.bridge.waitsFor = waits('browser')
  app.bridge.awaiting = () => app.db.all<{ id: string }>("SELECT DISTINCT conversation_id AS id FROM approvals WHERE status = 'pending' AND conversation_id IS NOT NULL").map((r) => r.id)
  app.bridge.onControlChange?.(() => {
    publishHandoffsUpdated(app)
  })
  app.bridge.onKept((state: ControlState) => {
    try {
      app.notifications.send({
        agentId: app.conversations.get(state.sessionKey).agentId,
        title: say('bridge.tienesElControl'),
        body: say('bridge.faroEsperaAQueLoDevuelvas'),
        urgency: 'high',
        conversationId: state.sessionKey,
        thread: handoffThread(state.sessionKey),
      })
    } catch (e: any) {
      log.warn('held browser notice:', e?.message ?? e)
    }
  })
  app.bridge.onEnded((state: ControlState, how: HandbackHow, waited: boolean) => {
    const hold = state.controlId ?? ''
    keepWaited(app, state.sessionKey)
    clearHandoffNotices(app, state.sessionKey)
    // The box for a code under its card goes with it (services/codes.ts).
    closeCodeWait(state.sessionKey)
    // She took it herself: a payment that was authorized and not sent may have been sent by her.
    if (state.reason === 'person') app.runtime?.leaveToHer?.(state.sessionKey)
    // Tests and older embeddings wire this without the challenge service: the ordinary handoff must keep working.
    const challenge = (app as Partial<Pick<App, 'challenge'>>).challenge
    if (how !== 'done' && how !== 'verified') {
      // The hold ended without «Listo, sigue» and without a passed verification: its lease closes unverified.
      void challenge?.cancel(state.sessionKey, how === 'released' ? 'stopped' : 'control_changed').catch(() => undefined)
      // After a restart, only its mark says that a step waits for a page she took herself.
      const awaited = state.resumable || (!!hold && whoWaits(app, 'browser', hold).includes(state.sessionKey))
      if (awaited && !waited && (how === 'gone' || state.unusedMs !== undefined)) unused(state.sessionKey, hold, state.reason, { site: state.site, unusedMs: state.unusedMs }, UNUSED_NOTE)
      return
    }
    woken.delete(state.sessionKey)
    if (!app.conversations.find(state.sessionKey)) return
    const works = workWaiting(app, state.sessionKey, 'browser', hold)
    // A run she stopped continues nothing. One she took herself and a step waited for is known by its mark, once Faro restarts.
    if (!state.resumable && !works.some((w) => w.seq)) return
    const goesOn = (note: string, known?: Promise<string>) => goOnWorking(app, state.sessionKey, works, note, 'browser', { known })
    // A code she gave under the card waits for its field: the turn that goes on is told where it is (never the code).
    const code = givenFor(state.sessionKey)?.surface === 'browser' ? `\n${CODE_GIVEN_NOTE}` : ''
    const said = [`${how === 'verified' ? VERIFIED_NOTE : RESUME_NOTE}${code}`, leftToHerNote(app, state.sessionKey)].filter(Boolean).join('\n')
    // The call that heard it waiting reads the verdict itself.
    const live = waited ? undefined : challenge?.lease(state.sessionKey)
    if (!live || !challenge) return goesOn(said)
    // Exact resumption: the lease knows the document and the human step; the verdict is read before the agent goes on.
    // Only `clear` unlocks the suspended step; `unknown`/`blocked` say so in the note the resumed turn reads first. That
    // turn waits for it in the queue, where her Stop, her next words and a restart find it: until the verdict is read, or
    // when the probe itself fails, its note says that the verification is unconfirmed, never that it passed.
    const unconfirmed = `${said}\n\n${challengeOutcomeText(undefined, state.site)}`
    goesOn(unconfirmed, challenge
      .complete(state.sessionKey, { controlId: state.controlId })
      .then((result) => {
        const verdict = result.ok ? result.verdict : undefined
        // The site's generic rejection with her one retry still open: the resumed turn is told what is left to do.
        const code = verdict?.state === 'blocked' ? verdict.evidence.code : undefined
        const retry = !!code && !!result.lease && retryOpen({ app, agent: { id: result.lease.agentId } as any, conversationId: state.sessionKey }, result.lease.origin)
        const text = retry ? verificationRetryNote(code!) : challengeOutcomeText(verdict, state.site)
        return `${said}\n\n${text}${verdict && verdict.state !== 'clear' ? ' No des por hecho el paso suspendido: la verificación no está confirmada.' : ''}`
      })
      .catch(() => unconfirmed))
  })
  // A held challenge that is passed beyond doubt gives the window back to the agent; she may still press it herself.
  ;(app as Partial<Pick<App, 'challenge'>>).challenge?.onCleared?.((lease) => app.bridge.returnVerified(lease.conversationId, lease.controlId, lease.id))
  // Faro restarted, or the desktop came back.
  app.bridge.onSynced((held) => noLongerHeld(app, 'browser', held))
}

/** For each of these chats: one where it fails leaves the others theirs. */
function each(chats: Iterable<string>, what: string, does: (id: string) => void) {
  for (const id of chats) {
    try {
      does(id)
    } catch (e: any) {
      log.warn(`${what}:`, e?.message ?? e)
    }
  }
}

/** Which time she took what some work waits for: the Mac («mac»), or the page of a chat (its id). On disk: Faro may close before it ends. */
const WAITED = 'handoffs.waited'
const waited = (app: App) => app.db.setting<Record<string, string> | null>(WAITED, {}) ?? {}

/** Some work waits for it (`hold`), or it ended. */
function keepWaited(app: App, what: string, hold?: string) {
  const { [what]: before, ...others } = waited(app)
  if (before !== hold) app.db.setSetting(WAITED, hold === undefined ? others : { ...others, [what]: hold })
}

/** The chats with work that waits for what she holds since then. */
const whoWaits = (app: App, surface: Surface, hold: string) =>
  app.db.all<{ id: string }>("SELECT DISTINCT conversation_id AS id FROM messages WHERE role = 'user' AND json_valid(meta) AND json_extract(meta, ?) = ?", `$.waits.${surface}`, hold).map((r) => r.id)

/** Faro starts: the Mac it had handed over went back as it closed; only one they took from the phone is still theirs, while its chat is there. */
export function sayMacWentBack(app: App) {
  const { held } = nativeViewState(app)
  noLongerHeld(app, 'mac', held && app.conversations.find(held) ? [held] : [])
}

/** The notices of what nobody holds any more (`held`: who does) go, and whoever waited for it is told: this Faro never saw it end. */
function noLongerHeld(app: App, surface: Surface, held: string[]) {
  const mac = surface === 'mac', threads = mac ? 'computer:' : 'browser:'
  try {
    const left = new Set<string>()
    for (const { thread } of app.db.all<{ thread: string }>('SELECT DISTINCT thread FROM notifications WHERE thread GLOB ? AND read = 0', `${threads}*`)) {
      const key = thread.slice(threads.length)
      if (held.includes(key)) continue
      clearThreadNotices(app, thread)
      left.add(key)
    }
    // She may have opened its notice, and work of other chats that waited for the Mac has none.
    for (const [what, hold] of Object.entries(waited(app))) {
      if ((what === 'mac') !== mac) continue
      const still = mac ? held.length ? nativeViewState(app).control?.since : undefined : app.bridge.control(what)?.controlId
      if (String(still) === hold) continue
      keepWaited(app, what)
      for (const id of whoWaits(app, surface, hold)) if (!isBackgroundConversation(app.db, id)) left.add(id)
    }
    // One whose turn the restart cut goes on by itself, or has said why not (agents/runtime.ts takeUp).
    each(left, 'handoff notices', (id) => {
      if (!app.runtime.wasCutWaiting?.(id, surface)) leftWaiting(app, id, { mac })
    })
  } catch (e: any) {
    log.warn('handoff notices:', e?.message ?? e)
  }
}
