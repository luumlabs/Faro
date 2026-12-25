import type { App } from '../app.ts'
import { liveCursor } from '../../../shared/live-cursor.ts'
import { HANDOFF_IDLE_EXPIRE_MS, handoffIdleMs, type HandoffReturnMode } from '../../../shared/handoffs.ts'
import type { Principal } from '../api/auth.ts'
import { bus } from '../bus.ts'
import { id, oneEach, sha256, UserError } from '../util.ts'
import {
  EngineError,
  expireStaleMacHandoffs,
  nativeComputerEngine,
  nativeHandoffOwner,
  resumeMacConversation,
  returnMacHandoff,
} from '../tools/computer.ts'
import {
  clearThreadNotices,
  nativeControlView,
  nativeViewState,
  setNativeControl,
  setNativeHeld,
  touchNativeControl,
  type NativeTarget,
} from './native-view-state.ts'
import { say } from '../i18n/index.ts'
import { workWaiting } from '../tools/request-scope.ts'

type Event = { t: 'click'; x: number; y: number; button: 'left' | 'right' } | { t: 'scroll'; dx: number; dy: number; x?: number; y?: number } | { t: 'key'; key: string } | { t: 'text'; text: string }
type Engine = { call<T = any>(cmd: string, args?: Record<string, unknown>, timeout?: number): Promise<T>; on?(name: string, listener: (event: any) => void): unknown; off?(name: string, listener: (event: any) => void): unknown; readonly running?: boolean; readonly info?: { liveLane?: boolean } }
/** Receipts kept per hold, for retries of a request whose answer was lost. */
const RECEIPTS_MAX = 2000
type Hold = {
  conversation: string
  owner: string
  lease: string
  resume: boolean
  confirmed: boolean
  since: number
  lastActivityAt: number
  lastPersistedAt?: number
  target: NativeTarget
  receipts: Map<string, { fingerprint: string; ok: boolean }>
}
/** A watcher gets the picture again at least this often, changed or not. */
const HEARTBEAT_MS = 2000
/** The pace of a watched window where nothing happens (ms). */
const PICTURE_PACE_MS = 700
/** The least time between the starts of two rounds of pictures (ms): a burst of fast steps costs a few pictures, not one each. */
const PICTURE_GAP_MS = 66
/** After an agent step, the moment its app takes to draw what it did (ms). */
const STEP_PICTURE_MS = 40
/** A window that could not be pictured for a reason that lasts (closed, locked, a permission) is tried again after this (ms). */
const RETRY_MS = 2500
/** A window that moved under its picture this many times in a row is said as a picture that could not be made. */
const RACES_SAID = 5

/**
 * The window a picture was taken of is still the one the conversation looks at: the same app, process and window
 * (`pictured`: what the helper says it pictured), however its frame or its title changed since it was asked for.
 */
export function sameWindow(now: NativeTarget | undefined, asked: NativeTarget | undefined, pictured?: { pid?: unknown; windowId?: unknown }): boolean {
  if (!now || !asked || now.app !== asked.app) return false
  const pid = Number.isInteger(pictured?.pid) ? (pictured!.pid as number) : asked.pid
  const windowId = Number.isInteger(pictured?.windowId) ? (pictured!.windowId as number) : asked.windowId
  return (now.pid === undefined || pid === undefined || now.pid === pid) && (now.windowId === undefined || windowId === undefined || now.windowId === windowId)
}
const owner = (who: Principal) => who.kind === 'device' ? `device:${who.deviceId}` : 'desktop'
export const nativeLive = oneEach((app: App): NativeLive => new NativeLive(app))

export function nativeInput(value: unknown): Event[] {
  if (!Array.isArray(value) || !value.length || value.length > 24) throw new UserError(say('computerLive.invalidInput'))
  let chars = 0
  const finite = (v: unknown, max: number) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max
  return value.map((e): Event => {
    if (!e || typeof e !== 'object') throw new UserError(say('computerLive.invalidInput'))
    if (e.t === 'click' && finite(e.x, 1) && finite(e.y, 1) && e.x >= 0 && e.y >= 0) return { t: 'click', x: e.x, y: e.y, button: e.button === 'right' ? 'right' : 'left' }
    if (e.t === 'scroll' && finite(e.dx, 2000) && finite(e.dy, 2000)) {
      // Where on the picture she scrolled (the same 0…1 as a click); without it, the helper scrolls at the middle.
      const at = finite(e.x, 1) && finite(e.y, 1) && e.x >= 0 && e.y >= 0 ? { x: e.x, y: e.y } : {}
      return { t: 'scroll', dx: Math.round(e.dx), dy: Math.round(e.dy), ...at }
    }
    if (e.t === 'key' && typeof e.key === 'string' && e.key.length > 0 && e.key.length <= 60 && /^[a-z0-9+ ,.;:/?\[\]\\=_-]+$/i.test(e.key)) {
      return { t: 'key', key: e.key.replace(/\bMeta\b/gi, 'cmd').replace(/\bArrow(Up|Down|Left|Right)\b/gi, '$1') }
    }
    if (e.t === 'text' && typeof e.text === 'string' && e.text.length && (chars += e.text.length) <= 4000) return { t: 'text', text: e.text }
    throw new UserError(say('computerLive.invalidInput'))
  })
}

/** Frames/text never enter messages, provider requests, logs or disk. Only authenticated viewers get frame events. */
export class NativeLive {
  private watched = new Set<string>()
  private watchRevision = new Map<string, number>()
  private timer?: ReturnType<typeof setTimeout>
  /** When the timer is due, and when the last round of pictures began (ms). */
  private timerAt = 0
  private pollAt = 0
  private polling = false
  /** Something asked for a picture while a round was under way: another follows it at once. */
  private rerun = false
  /** Per conversation: when a window that could not be pictured is tried again; how many times in a row it moved under its picture. */
  private retryAt = new Map<string, number>()
  private raced = new Map<string, number>()
  private closed = false
  private hold?: Hold
  private frames = new Map<string, { conversation: string; at: number }>()
  /** What was last sent for each watched window: a picture that did not change is not sent again until the heartbeat. */
  private sent = new Map<string, { sig: string; at: number; revision: number | undefined }>()
  private errors = new Map<string, string>()
  private codes = new Map<string, string>()
  private locked = false
  private observationRevision = 0
  private tail: Promise<unknown> = Promise.resolve()
  private app: App
  private helper: () => Engine
  private returning = 0
  private taking = false
  private events?: Engine
  private unsubscribe: () => void
  constructor(app: App, helper: () => Engine = () => nativeComputerEngine(app)) {
    this.app = app; this.helper = helper
    nativeViewState(app).stepped = (conversation) => this.stepped(conversation)
    nativeViewState(app).kept = (conversation) => {
      if (this.hold?.conversation !== conversation || this.hold.resume) return
      this.hold.resume = true
      this.persist()
    }
    const saved = app.db.setting<(Omit<Hold, 'receipts' | 'since' | 'lastActivityAt'> & { since?: number; lastActivityAt?: number }) | null>('computer.live.hold', null)
    if (saved?.conversation && saved?.target?.app && saved?.owner && saved?.lease) {
      const now = Date.now()
      const since = typeof saved.since === 'number' ? saved.since : now
      const lastActivityAt = typeof saved.lastActivityAt === 'number' ? saved.lastActivityAt : since
      // However long ago her last tap was: she may have kept working at the Mac with her own hands, which never touches
      // the hold. The sweep gives it back once the helper says she is away (tools/computer.ts expireStaleMacHandoffs).
      if (this.exists(saved.conversation)) {
        this.hold = { ...saved, since, lastActivityAt, lastPersistedAt: lastActivityAt, confirmed: false, receipts: new Map() }
        let agentId: string | undefined
        try { agentId = app.conversations.get(saved.conversation)?.agentId } catch {}
        setNativeControl(app, {
          conversationId: saved.conversation,
          handoffId: saved.lease,
          reason: 'person',
          waiting: false,
          app: saved.target.app,
          ...(agentId ? { agentId } : {}),
          owner: saved.owner,
          since,
          lastActivityAt,
          resumable: saved.resume,
        })
      } else {
        // Held in a deleted chat: nobody could give it back. Cleared without waking anybody: who waited is told, or goes
        // on, as Faro starts (services/handoff.ts sayMacWentBack).
        app.db.setSetting('computer.live.hold', null)
        const state = nativeViewState(app)
        state.targets.delete(saved.conversation)
        state.held = state.control = undefined
      }
    }
    // A chat deleted, an incognito one ended, or an external release/expiration gives the Mac back cleanly.
    this.unsubscribe = bus.subscribe((event) => {
      if (event.type === 'conversation.updated') this.releaseIfGone()
      if (
        event.type === 'computer.control'
        && event.holder === 'agent'
        && typeof event.sessionKey === 'string'
        && this.hold?.conversation === event.sessionKey
        && !this.returning
        && (event.how === 'released' || event.how === 'done')
      ) {
        this.hold = undefined
        this.persist()
        this.frames.clear()
      }
    })
  }
  private exists(conversation: string) {
    return !!this.app.db.get('SELECT 1 AS x FROM conversations WHERE id = ?', conversation)
  }
  private releaseIfGone() {
    if (this.closed || !this.hold || this.exists(this.hold.conversation)) return
    void this.serial(async () => {
      const held = this.hold
      if (this.closed || !held || this.exists(held.conversation)) return
      const engine = this.engine()
      // A helper that is not running holds nothing; one that refuses holds another lease; one that times out is restarted.
      if (engine.running !== false) await engine.call('live_return', { handoffId: held.lease }, 12_000).catch(() => undefined)
      nativeViewState(this.app).targets.delete(held.conversation)
      if (this.hold !== held) return
      this.hold = undefined
      this.persist()
      setNativeHeld(this.app, undefined, { how: 'released' })
      this.frames.clear()
    })
  }
  private persist() {
    const held = this.hold
    this.app.db.setSetting('computer.live.hold', held ? {
      conversation: held.conversation,
      owner: held.owner,
      lease: held.lease,
      resume: held.resume,
      confirmed: false,
      since: held.since,
      lastActivityAt: held.lastActivityAt,
      target: { app: held.target.app, pid: held.target.pid, windowId: held.target.windowId, frame: held.target.frame, paymentIntentId: held.target.paymentIntentId },
    } : null)
  }
  private onEvent = (event: any) => {
    if (event.event === 'locked' || event.event === 'unlocked' || (event.event === 'ready' && typeof event.locked === 'boolean')) {
      this.observationRevision++
      this.locked = event.event === 'locked' || event.locked === true
      this.frames.clear()
      if (event.event === 'ready' && this.hold) this.hold.confirmed = false
      return
    }
    const held = this.hold
    if (!held || event.event !== 'handback' || event.handoffId !== held.lease) return
    this.hold = undefined
    this.persist()
    setNativeHeld(this.app, undefined, { how: 'done' })
    clearThreadNotices(this.app, `computer:${held.conversation}`)
    this.frames.clear()
    if (!this.returning) this.resume(held)
  }
  private engine() {
    const engine = this.helper()
    if (this.events !== engine) { this.events?.off?.('event', this.onEvent); engine.on?.('event', this.onEvent); this.events = engine }
    return engine
  }
  private resume({ resume, conversation, since, target }: Hold) {
    if (resume) resumeMacConversation(this.app, conversation, workWaiting(this.app, conversation, 'mac', String(since)), target.paymentIntentId)
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work)
    this.tail = result.catch(() => undefined)
    return result
  }
  private target(conversation: string) {
    this.app.conversations.get(conversation) // Deleted/unknown conversations cannot acquire or keep a live view.
    return nativeViewState(this.app).targets.get(conversation)
  }
  private holder(conversation: string) {
    if (this.hold?.conversation === conversation) return 'person'
    return nativeViewState(this.app).held === conversation ? 'person' : 'agent'
  }
  status(conversation: string, who: Principal) {
    let target: NativeTarget | undefined
    try { target = this.target(conversation) } catch {}
    const liveHeld = this.hold?.conversation === conversation
    const stateControl = nativeViewState(this.app).control
    const heldByState = !this.hold && (stateControl?.conversationId === conversation || nativeViewState(this.app).held === conversation)
    const canReturn = liveHeld ? this.hold!.owner === owner(who) : heldByState
    const control = liveHeld || heldByState ? nativeControlView(this.app) : null
    return {
      available: !!target,
      app: target?.app ?? control?.app,
      title: target?.title,
      locked: this.locked,
      holder: this.holder(conversation),
      canReturn,
      canInput: !!target && !this.locked && !this.errors.has(conversation) && !!this.hold?.confirmed && liveHeld && this.hold!.owner === owner(who),
      ...(control ? { control } : {}),
      ...(this.errors.has(conversation) ? { error: this.errors.get(conversation), code: this.codes.get(conversation) } : {}),
    }
  }
  /** `again`: a view asks for the picture as it is now, even if it is the one sent last. */
  watch(conversation: string, on: boolean, again = false) {
    if (this.closed) return
    const was = this.watched.has(conversation)
    if (on) { this.app.conversations.get(conversation); if (this.watched.size >= 4 && !was) return; this.watched.add(conversation) }
    else this.watched.delete(conversation)
    const now = this.watched.has(conversation)
    // Said again with nothing changed (another of her views, a repeat on its way): the picture being taken stays good.
    // Voiding it each time left a view that was asked for twice waiting a whole round more for its first picture.
    if (was !== now) this.watchRevision.set(conversation, (this.watchRevision.get(conversation) ?? 0) + 1)
    if (now && (again || !was)) {
      this.sent.delete(conversation)
      this.soon()
    }
    if (!this.watched.size) { clearTimeout(this.timer); this.timer = undefined; this.retryAt.clear(); this.raced.clear() }
  }
  /**
   * An agent step in this conversation's window just ended: a picture of what it did, as soon as one can be made. Only
   * when the helper takes pictures beside the agent's actions (macctl's live lane); one that takes them in the same
   * line as the actions would make the agent's next step wait behind it, so there the pictures keep their own pace.
   */
  stepped(conversation: string) {
    if (!this.watched.has(conversation) || this.engine().info?.liveLane !== true) return
    this.soon(STEP_PICTURE_MS)
  }
  /** The next round of pictures, `delay` ms from now (never sooner than PICTURE_GAP_MS after the last one began); right after the one under way, if there is one. */
  private soon(delay = 0) {
    if (this.closed || !this.watched.size) return
    if (this.polling) { this.rerun = true; return }
    const at = Math.max(Date.now() + delay, this.pollAt + PICTURE_GAP_MS)
    if (at <= Date.now()) {
      clearTimeout(this.timer)
      this.timer = undefined
      void this.poll()
      return
    }
    if (this.timer && this.timerAt <= at) return
    clearTimeout(this.timer)
    this.timerAt = at
    this.timer = setTimeout(() => { this.timer = undefined; void this.poll() }, at - Date.now())
    this.timer.unref?.()
  }
  private async poll() {
    this.polling = true
    this.pollAt = Date.now()
    try {
      for (const conversation of this.watched) {
        if (this.closed) break
        // A window that could not be pictured for a reason that lasts (closed, locked, no permission) is tried again
        // later; the others keep their pace.
        if ((this.retryAt.get(conversation) ?? 0) > Date.now()) continue
        const revision = nativeViewState(this.app).revision
        const watchRevision = this.watchRevision.get(conversation)
        const observationRevision = this.observationRevision
        let target: NativeTarget | undefined
        // The picture is of the window the conversation still looks at: the same app, process and window, however
        // its frame or its title changed meanwhile (a fast agent changes them at every step; a picture thrown away
        // for that left her with none at all). Taking the Mac, giving it back or a lock still void it.
        const current = (pictured?: { pid?: unknown; windowId?: unknown }) => this.watched.has(conversation) && watchRevision === this.watchRevision.get(conversation) && observationRevision === this.observationRevision && !this.closed && revision === nativeViewState(this.app).revision && sameWindow(nativeViewState(this.app).targets.get(conversation), target, pictured)
        try {
          target = this.target(conversation)
          if (!target) {
            this.clearFrames(conversation)
            this.errors.delete(conversation); this.codes.delete(conversation)
            bus.publish({ type: 'computer.frame', sessionKey: conversation, available: false, code: 'no_window', locked: this.locked, holder: this.holder(conversation) })
            continue
          }
          const frame = await this.engine().call('live_capture', { ...target, conversationId: conversation }, 12_000)
          if (!current(frame)) {
            // It moved to another window meanwhile: that one's picture, right away.
            if (this.watched.has(conversation)) this.rerun = true
            continue
          }
          this.retryAt.delete(conversation)
          this.raced.delete(conversation)
          if (typeof frame?.frameId !== 'string' || typeof frame?.data !== 'string' || frame.data.length > 8_000_000 || !(frame.width > 0 && frame.height > 0)) throw new Error('Invalid frame')
          // The helper names the picture's type (a JPEG now; a helper from before this said nothing and sent a PNG). The
          // apps show what the frame says it is, and one that says anything else is not shown as an image.
          const mime = frame.mime === undefined || frame.mime === 'image/png' ? 'image/png' : frame.mime === 'image/jpeg' ? 'image/jpeg' : undefined
          if (!mime) throw new Error('Invalid frame')
          const at = Date.now()
          for (const [key, f] of this.frames) if (at - f.at > 8000) this.frames.delete(key)
          this.locked = frame.locked === true
          if (this.locked) this.frames.clear()
          else this.frames.set(frame.frameId, { conversation, at })
          if (nativeViewState(this.app).targets.get(conversation) === target && Number.isInteger(frame.windowId)) {
            target.windowId = frame.windowId
            if (Number.isInteger(frame.pid)) target.pid = frame.pid
          }
          if (this.hold?.conversation === conversation && frame.holder === 'agent') this.hold.confirmed = false // Helper lost this lease: reclaim explicitly.
          this.errors.delete(conversation)
          this.codes.delete(conversation)
          // The same picture, cursor and state as the last one sent, to the same watchers, a moment ago: nothing new to
          // send (a still window would otherwise cost the same bandwidth as a moving one). It is sent again every
          // HEARTBEAT_MS, so a watcher never holds a frame the helper has forgotten (the helper keeps them 8 s).
          const cursor = this.locked || this.hold || frame.holder === 'person' ? undefined : liveCursor(frame.cursor)
          // How wide the window is, whatever the pixels of its picture: from it the apps tell how small its words are.
          const points = Number.isInteger(frame.points) && frame.points > 0 ? frame.points : undefined
          const sig = sha256(`${frame.data}\n${JSON.stringify([mime, frame.width, frame.height, points, frame.app, frame.title, cursor, this.locked, this.holder(conversation), this.errors.has(conversation)])}`)
          const before = this.sent.get(conversation)
          if (before && before.sig === sig && before.revision === watchRevision && at - before.at < HEARTBEAT_MS) continue
          this.sent.set(conversation, { sig, at, revision: watchRevision })
          // The Mac is exclusive while any person holds it; no other chat should paint an agent cursor.
          bus.publish({ type: 'computer.frame', sessionKey: conversation, available: true, locked: this.locked, at, frameId: frame.frameId, data: frame.data, mime, width: frame.width, height: frame.height, points, app: frame.app, title: frame.title, cursor, holder: this.holder(conversation) })
        } catch (cause) {
          if (!current()) continue
          // The window moved or changed while it was being pictured (macctl Live.capture): nothing to say about it, and
          // the last picture stays; it is taken again at once. Only a window that never holds still is said, as a
          // picture that could not be made.
          if (cause instanceof EngineError && cause.code === 'capture_raced') {
            const races = (this.raced.get(conversation) ?? 0) + 1
            this.raced.set(conversation, races)
            if (races < RACES_SAID) { this.rerun = true; continue }
          }
          // No helper error payload (which could include native text) travels to a shared log.
          const code = cause instanceof EngineError && ['screen_locked', 'protected_unavailable', 'no_window', 'app_not_found', 'no_screen_recording', 'no_accessibility', 'cua_unavailable'].includes(cause.code ?? '') ? cause.code! : 'capture_failed'
          if (code === 'capture_failed') this.retryAt.delete(conversation)
          else this.retryAt.set(conversation, Date.now() + RETRY_MS)
          if (code === 'screen_locked' || code === 'cua_unavailable') this.locked = true
          // The installed protection refused on an unlocked Mac (native/macctl ProtectedAccess): said as that, never as a lock.
          const refused = code === 'protected_unavailable' ? (cause as EngineError).info?.reason : undefined
          const error = say(code === 'screen_locked' ? 'computerLive.locked' : refused === 'service' ? 'computerLive.protectedUnavailable' : refused === 'busy' ? 'computerLive.protectedBusy' : code === 'no_screen_recording' ? 'computerLive.screenPermission' : code === 'no_accessibility' ? 'computerLive.accessPermission' : code === 'cua_unavailable' ? 'computerLive.cuaUnavailable' : code === 'no_window' || code === 'app_not_found' ? 'computerLive.windowGone' : 'computerLive.unavailable')
          this.clearFrames(conversation)
          this.errors.set(conversation, error)
          this.codes.set(conversation, code)
          bus.publish({ type: 'computer.frame', sessionKey: conversation, error, code, available: !!target, locked: this.locked, holder: this.holder(conversation) })
        }
      }
    } finally {
      this.polling = false
      const rerun = this.rerun
      this.rerun = false
      // The pace of a window where nothing happens; right after this round when something asked for one meanwhile.
      if (!this.closed && this.watched.size) this.soon(rerun ? 0 : PICTURE_PACE_MS)
    }
  }
  private clearFrames(conversation: string) {
    this.sent.delete(conversation)
    for (const [id, frame] of this.frames) if (frame.conversation === conversation) this.frames.delete(id)
  }
  take(conversation: string, who: Principal) {
    const start = async () => {
      if (this.locked) throw new UserError(say('computerLive.locked'), 409)
      if (this.returning || this.taking) throw new UserError(say('computerLive.controlChanging'), 409)
      const existingCtrl = nativeViewState(this.app).control
      if (existingCtrl && existingCtrl.conversationId !== conversation && handoffIdleMs(existingCtrl.lastActivityAt) >= HANDOFF_IDLE_EXPIRE_MS) {
        await expireStaleMacHandoffs(this.app).catch(() => undefined)
      }
      const target = this.target(conversation)
      if (!target) throw new UserError(say('computerLive.noWindow'), 409)
      // A hold left by a chat that no longer exists is replaced: nobody could give that one back.
      const orphan = this.hold && this.hold.conversation !== conversation && !this.exists(this.hold.conversation) ? this.hold : undefined
      if (this.hold && this.hold.conversation !== conversation && !orphan) throw new UserError(say('computerLive.otherChat'), 409)
      const externalHeld = nativeViewState(this.app).held
      if (!this.hold && externalHeld && externalHeld !== conversation) {
        if (this.exists(externalHeld)) throw new UserError(say('computerLive.otherChat'), 409)
      }
      if (orphan) nativeViewState(this.app).targets.delete(orphan.conversation)
      const old = orphan ? undefined : this.hold
      const before = existingCtrl?.conversationId === conversation ? existingCtrl : undefined
      // It has been theirs since then, though the chat where they took it is gone: what waits for it waits still.
      const since = nativeViewState(this.app).control?.since ?? Date.now()
      const previousLease = orphan?.lease ?? old?.lease ?? nativeHandoffOwner(conversation)
      const lease = id('native_hold')
      const now = Date.now()
      let agentId: string | undefined
      try { agentId = this.app.conversations.get(conversation)?.agentId } catch {}
      // Block server mutations before waiting for the helper's current operation to stop.
      const claim: Hold = {
        conversation,
        owner: owner(who),
        lease,
        // What is at work there goes on with her giving it back only once a step of it needs the Mac (waitsForMac), now or
        // since she had it in another chat.
        resume: old?.resume ?? (before?.resumable === true || workWaiting(this.app, conversation, 'mac', String(since)).some((w) => w.seq > 0)),
        confirmed: false,
        since,
        lastActivityAt: now,
        lastPersistedAt: now,
        target,
        receipts: new Map(),
      }
      this.hold = claim
      setNativeControl(this.app, {
        conversationId: conversation,
        handoffId: lease,
        reason: 'person',
        waiting: false,
        app: target.app,
        ...(agentId ? { agentId } : {}),
        owner: claim.owner,
        since: claim.since,
        lastActivityAt: now,
        resumable: claim.resume,
      })
      this.frames.clear()
      this.persist()
      nativeHandoffOwner(conversation, lease)
      this.taking = true
      try {
        // Out of the capture queue: the helper must receive its interrupt while an agent operation is in flight.
        await this.engine().call('live_take', { handoffId: lease, previousHandoffId: previousLease, conversationId: conversation }, 15_000)
        if (this.hold !== claim) return this.status(conversation, who)
        claim.confirmed = true
        this.persist()
        nativeHandoffOwner(conversation, lease)
        this.frames.clear()
        return this.status(conversation, who)
      } catch {
        // An uncertain handoff stays held. A new explicit take/return can recover; no agent silently resumes.
        if (this.hold === claim) { claim.confirmed = false; this.persist() }
        throw new UserError(say('computerLive.takeUncertain'), 409)
      } finally { this.taking = false }
    }
    const result = start()
    // Subsequent input/return waits for the handoff acknowledgement; captures never delay sending the interrupt.
    this.tail = Promise.allSettled([this.tail, result])
    return result
  }
  giveBack(
    conversation: string,
    who: Principal,
    stop = false,
    opts?: { anyDevice?: boolean; controlId?: unknown; requireActive?: boolean },
  ) {
    this.returning++
    return this.serial(async () => {
      const held = this.hold
      const state = nativeViewState(this.app)
      const stateHeld = state.held === conversation
      const heldHere = held?.conversation === conversation
      if (!heldHere && !stateHeld) {
        if (!opts?.requireActive && !held && !this.exists(conversation)) return this.status(conversation, who)
        if (opts?.requireActive) {
          throw new UserError(say(opts?.controlId !== undefined && opts.controlId !== null ? 'browserApi.controlChanged' : 'computerLive.takeFirst'), 409)
        }
        if (opts?.controlId !== undefined && opts.controlId !== null) {
          throw new UserError(say('browserApi.controlChanged'), 409)
        }
        this.target(conversation)
        if (held || state.held) throw new UserError(say('computerLive.takeFirst'), 409)
        return this.status(conversation, who)
      }
      const activeControlId = (heldHere ? held!.lease : undefined) ?? state.control?.handoffId ?? nativeHandoffOwner(conversation)
      if (opts?.controlId !== undefined && opts.controlId !== null) {
        if (typeof opts.controlId !== 'string' || !opts.controlId || activeControlId !== opts.controlId) {
          throw new UserError(say('browserApi.controlChanged'), 409)
        }
      }
      const activeDeviceOwner = (heldHere ? held!.owner : undefined) ?? (stateHeld ? state.control?.owner : undefined)
      const matchedControlId = typeof opts?.controlId === 'string' && opts.controlId.length > 0 && activeControlId === opts.controlId
      if (activeDeviceOwner && activeDeviceOwner !== owner(who) && !(opts?.anyDevice && matchedControlId)) {
        throw new UserError(say('computerLive.takeFirst'), 409)
      }
      if (stop) {
        this.app.runtime.stop(conversation)
        // A page it had handed her there ends with it, as with any Stop of hers (services/handoff.ts stopWork).
        this.app.bridge?.stopHandoff?.(conversation)
      }
      if (heldHere && held) {
        try { await this.engine().call('live_return', { handoffId: held.lease }, 12_000) }
        catch { throw new UserError(say('computerLive.returnFailed'), 409) }
        this.hold = undefined
        this.persist()
        setNativeHeld(this.app, undefined, { how: stop ? 'released' : 'done' })
        clearThreadNotices(this.app, `computer:${conversation}`)
        this.frames.clear()
        if (!stop) this.resume(held)
      } else if (stateHeld) {
        await returnMacHandoff(this.app, conversation, {
          mode: stop ? 'release' : 'done',
          expectedControlId: activeControlId,
        })
      }
      return this.status(conversation, who)
    }).finally(() => { this.returning-- })
  }
  /**
   * Stop pressed in that conversation: what the agent handed over ends with its run, one she took stays hers, and giving
   * it back afterwards continues nothing (as in the browser: services/bridge.ts stopHandoff).
   */
  stopped(conversation: string) {
    const control = nativeViewState(this.app).control
    if (control?.conversationId !== conversation) return
    control.resumable = false
    if (this.hold?.conversation === conversation) {
      this.hold.resume = false
      this.persist()
    } else if (control.reason === 'handoff' && !control.waiting) void returnMacHandoff(this.app, conversation, { mode: 'release' })
  }
  /** Returns or releases any Mac hold for `conversation` (live take or `mac_handoff`) with lease/device validation. */
  returnControl(conversation: string, who: Principal, mode: HandoffReturnMode = 'done', controlId?: unknown) {
    return this.giveBack(conversation, who, mode === 'release', {
      anyDevice: true,
      controlId,
      requireActive: true,
    })
  }
  input(conversation: string, who: Principal, body: any) {
    const events = nativeInput(body?.events)
    const requestId = body?.requestId
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,120}$/.test(requestId)) throw new UserError(say('computerLive.invalidInput'))
    const fingerprint = sha256(JSON.stringify({ frameId: body?.frameId, events }))
    return this.serial(async () => {
      this.target(conversation)
      if (this.locked) throw new UserError(say('computerLive.locked'), 409)
      const held = this.hold
      if (!held?.confirmed || held.conversation !== conversation || held.owner !== owner(who)) throw new UserError(say('computerLive.takeFirst'), 409)
      const receipt = held.receipts.get(requestId)
      if (receipt) {
        if (receipt.fingerprint === fingerprint && receipt.ok) return { ok: true }
        throw new UserError(say('computerLive.uncertainInput'), 409)
      }
      const frame = this.frames.get(body?.frameId)
      if (!frame || frame.conversation !== conversation || Date.now() - frame.at > 8000) throw new UserError(say('computerLive.staleFrame'), 409)
      // A bounded ring: what was done long ago is forgotten, oldest first. One whose result is unknown stays (it must never be replayed).
      if (held.receipts.size >= RECEIPTS_MAX) {
        for (const [id, r] of held.receipts) {
          if (r.ok) held.receipts.delete(id)
          if (held.receipts.size < RECEIPTS_MAX) break
        }
        if (held.receipts.size >= RECEIPTS_MAX) throw new UserError(say('computerLive.takeFirst'), 409)
      }
      const entry = { fingerprint, ok: false }
      held.receipts.set(requestId, entry) // Mark before native dispatch; an unknown result must never be replayed.
      try { await this.engine().call('live_input', { handoffId: held.lease, conversationId: conversation, frameId: body.frameId, events }, 10_000) }
      catch { throw new UserError(say('computerLive.uncertainInput'), 409) }
      entry.ok = true
      const touchedAt = Date.now()
      held.lastActivityAt = touchedAt
      touchNativeControl(this.app, conversation, touchedAt)
      if (!held.lastPersistedAt || touchedAt - held.lastPersistedAt > 30_000) {
        held.lastPersistedAt = touchedAt
        this.persist()
      }
      // What her tap did is looked at now, not at the next turn of the clock: she sees the answer to her hand.
      if (!this.polling && this.watched.size) { clearTimeout(this.timer); this.timer = undefined; void this.poll() }
      return { ok: true }
    })
  }
  close() { this.closed = true; this.unsubscribe(); clearTimeout(this.timer); this.watched.clear(); this.frames.clear(); this.events?.off?.('event', this.onEvent); nativeViewState(this.app).stepped = undefined; nativeViewState(this.app).kept = undefined }
}
