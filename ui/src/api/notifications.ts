import { useEffect, useSyncExternalStore } from 'react'
import type { Place } from '../App.tsx'
import { t } from '../i18n/index.ts'
import { choiceOnly, vaultReviewRequired } from './ask-policy.ts'
import { answerSoon, isBackground, lockSafe, onAsksLoaded, openAskReview, pendingNow, readAsk, readDigest } from './asks.ts'
import { flushDrafts } from './drafts.ts'
import * as phone from './notices/iphone.ts'
import { approvalLine, approvalWords, askChoice, catchUp as catchUpPlan, destinationOf, inbox, keptInBitacora, lockWords, macContext, noticeLine, offers, readDelivered, readNotice, readNotices, onItsBar, readTap, saysApproval, saysNotice, tapOf, toldLine, toldOrder, toldShown, type Destination, type Known, type Line, type Moment, type Notice, type NoticeAsk, type Permission, type Screen, type Tap, type Target, type ToldLine } from './notices/rules.ts'
import { FaroTailscale, noticeProof, platform, resetTailnetPort } from './platform.ts'
import { onPresenceReady } from './presence.ts'
import { api, bump, forgetRequests, getState, hasClient, onStateChange, requestBook, requestConversation, useStore, whenSynced, type Approval } from './store.ts'
import { watchMacUpdates } from './updates.ts'

export type { Line, Target } from './notices/rules.ts'

/*
 * Notices: everything that tells her something when she is not looking at it. The same on the Mac and the iPhone;
 * one module decides, for every event, what this device does (the rules are in notices/rules.ts, tested):
 *
 *   - Faro in front: one quiet line at the top of the window that leaves by itself (ui/Notices.tsx), never a system
 *     notification, and the server hears she saw it, so the other device does not say it again. Nothing is added
 *     when what it points to is already on screen (that conversation, a question's card);
 *   - the Mac with its window away: the app's main process has its own socket and shows the system notification
 *     itself (desktop/src/notifications.ts); this page only tells it what it shows and keeps the count on the icon;
 *   - the iPhone with Faro behind: a local notification with words fit for a lock screen (the server's `preview`;
 *     a permission says what and how much, never the request's words), after the Mac says this phone may show it.
 *     A question's options are its buttons, and answer it without opening Faro;
 *   - the iPhone with Faro closed: the native code asks the Mac on its own (notices/iphone.ts sets it up), and what
 *     is known in advance (the morning brief, reminders) is scheduled on the phone;
 *   - read or seen elsewhere: gone from this device's notification center and from the number on its icon;
 *   - back in front: what arrived meanwhile and this device did not show, as one line (or none on the Bitácora,
 *     which lists it under «Te aviso»).
 *
 * A tap leads to one of the three places: a conversation in Faro, the Bitácora, or Ajustes. A permission or a question
 * leads to where its card is: the conversation where Faro asked, or «Por revisar» with that card in view (goTo).
 */

const agentName = (agentId: string | null) => getState().agents.find((a) => a.id === agentId)?.name ?? 'Faro'

// ── Where she is ─────────────────────────────────────────────────────────────────────────────────────────

let screen: Screen = { place: 'bitacora', covered: false, chat: null }
let appActive = true
const frontSubs = new Set<() => void>()
const frontChanged = () => frontSubs.forEach((s) => s())

/** Faro is on screen and it is the app she is using: lines instead of system notifications. */
function inFront(): boolean {
  if (document.visibilityState !== 'visible') return false
  return platform === 'mobile' ? appActive : document.hasFocus()
}

const moment = (id: string): Moment => ({ front: inFront(), host: platform, shown: shown.has(id), screen })

/** The chat has this conversation open (and its cards on screen) until the returned function is called. */
export function showingConversation(agentId: string, conversationId: string): () => void {
  const chat = { agentId, conversationId }
  screen = { ...screen, chat }
  tellMac()
  return () => {
    if (screen.chat !== chat) return
    screen = { ...screen, chat: null }
    tellMac()
  }
}

/** The conversation the chat holds now, if any (a reconnect reads it again first: api/store.ts). */
export function chatOnScreen(): string | null {
  return screen.chat?.conversationId ?? null
}

let macTimer: number | undefined

/** The Mac's main process hears what the window shows: a notice about what she is reading stays quiet there too. */
function tellMac() {
  const mac = window.faroDesktop
  if (!mac?.noticeContext) return
  clearTimeout(macTimer)
  macTimer = window.setTimeout(() => mac.noticeContext!(macContext(screen, { visible: document.visibilityState === 'visible', focused: document.hasFocus() })), 50)
}

// ── Somebody at the window ───────────────────────────────────────────────────────────────────────────────

/** What this window shows and nobody has seen yet, for all it knows. */
const untouched = new Map<string, () => void>()
const TOUCHES = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const

/**
 * A window left in front may be in an empty room: what it shows is seen once she touches it, and until then her phone
 * may ring for it (server/src/services/push.ts). A phone in front is in her hand. `what`: newer words of the same
 * place take the place of the ones nobody saw.
 */
export function whenTouched(what: string, go: () => void) {
  if (platform === 'mobile') return go()
  if (!untouched.size) for (const type of TOUCHES) window.addEventListener(type, touched, { capture: true, passive: true })
  untouched.set(what, go)
}

function touched(e: Event) {
  // The page moved under a pointer that is still.
  if (e.type === 'pointermove' && !(e as PointerEvent).movementX && !(e as PointerEvent).movementY) return
  for (const type of TOUCHES) window.removeEventListener(type, touched, { capture: true })
  const seen = [...untouched.values()]
  untouched.clear()
  for (const go of seen) go()
}

// ── The quiet line ───────────────────────────────────────────────────────────────────────────────────────

let line: (Line & { key: number }) | null = null
let lineTimer: number | undefined
let lineKey = 0
const lineSubs = new Set<() => void>()

/** `notice`: the one whose own words the line says, so she has been told. */
function showLine(l: Line, notice?: string) {
  line = { ...l, key: ++lineKey }
  clearTimeout(lineTimer)
  whenTouched('line', () => {
    lineTimer = window.setTimeout(dismissLine, l.urgent ? 10_000 : 6000)
    if (notice) tell([notice])
  })
  lineSubs.forEach((s) => s())
}

function dismissLine() {
  clearTimeout(lineTimer)
  untouched.delete('line')
  if (!line) return
  line = null
  lineSubs.forEach((s) => s())
}

/** The line waits while the pointer or the focus rests on it, so it can be read. */
export function holdLine(hold: boolean) {
  clearTimeout(lineTimer)
  if (!hold && line) lineTimer = window.setTimeout(dismissLine, 4000)
}

export function useNoticeLine(): (Line & { key: number }) | null {
  return useSyncExternalStore(
    (cb) => {
      lineSubs.add(cb)
      return () => void lineSubs.delete(cb)
    },
    () => line,
  )
}

// ── Said on this device (each notice once per device), seen, the number on the icon ──────────────────────

/** Away from the front this long, the iPhone app is taken as suspended: its socket to the Mac is replaced, not asked. */
export const SUSPENDED_MS = 3000
/** Away this long, it was suspended for sure, whatever the page heard about being hidden. */
export const LONG_AWAY_MS = 30_000
const SHOWN_KEY = 'faro.notices.shown'
const shown = new Set<string>(
  (() => {
    try {
      const ids = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? '[]')
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string').slice(-300) : []
    } catch {
      return []
    }
  })(),
)

let savingShown = false
function remember(id: string) {
  const fresh = !shown.has(id)
  shown.add(id)
  if (shown.size > 300) shown.delete(shown.values().next().value!)
  // The native side hides a push that arrives with Faro in front only for what this page has live.
  if (platform === 'mobile') phone.handled([id])
  // A single summary can carry hundreds of IDs. Persist the batch once.
  if (!fresh || savingShown) return
  savingShown = true
  queueMicrotask(() => {
    savingShown = false
    if (!shown.size) return
    try { localStorage.setItem(SHOWN_KEY, JSON.stringify([...shown])) } catch {}
  })
}

/**
 * Notices whose own words this page put in front of her, and the day it did. They count as seen everywhere at once;
 * the Bitácora keeps them for that day, so a line that left by itself can still be found.
 */
const told = new Map<string, string>()
const dayNow = () => new Date().toDateString()

function tell(ids: string[]) {
  const day = dayNow()
  for (const [id, at] of told) if (at !== day) told.delete(id)
  for (const id of ids) {
    told.set(id, day)
    remember(id)
  }
  markSeen(ids)
}

/** What she did with it besides having it in front: open it, or put it away. */
type Did = 'opened' | 'away'
let pendingSeen: { ids: string[]; did?: Did }[] = []

/** Shown here: the other device drops it and does not say it again. */
function markSeen(ids: string[], did?: Did) {
  if (!ids.length) return
  const { clientEpoch } = getState()
  const retry = () => {
    if (clientEpoch !== getState().clientEpoch) return
    pendingSeen.push({ ids, did })
    if (pendingSeen.length > 50) pendingSeen.shift()
  }
  if (!hasClient()) return retry()
  void api().post('/api/notifications/seen', { ids, read: !!did, away: did === 'away' }).catch(retry)
}

function flushSeen() {
  const waiting = pendingSeen
  pendingSeen = []
  for (const w of waiting) markSeen(w.ids, w.did)
}

let badgeTimer: number | undefined
let badgeNow = -1

/** The number on the iPhone's icon and on the Mac's: what waits for her permission plus what nobody saw. */
function setBadge(n: number) {
  // The phone's icon is also written while this page sleeps (a push, the background refresh): what this page wrote last
  // says nothing of the number there now.
  if (platform === 'mobile') return phone.setBadge(n)
  if (n === badgeNow) return
  badgeNow = n
  if (platform === 'desktop') window.faroDesktop?.setBadge?.(n)
}

interface Summary {
  unseen: unknown
  approvals: Approval[]
  badge: number
}
const summary = () => api().get<Summary>('/api/notifications/summary')

// A live event, a newer summary or a change of base takes precedence over a slow HTTP response.
let noticeRevision = 0
let badgeRead = 0
let catchRead = 0

function refreshBadgeSoon() {
  noticeRevision++
  const read = ++badgeRead
  clearTimeout(badgeTimer)
  badgeTimer = window.setTimeout(() => {
    if (!hasClient() || returning()) return
    const epoch = getState().connectionEpoch
    void summary()
      .then((s) => {
        if (read === badgeRead && epoch === getState().connectionEpoch) setBadge(s.badge)
      })
      .catch(() => undefined)
  }, 700)
}

// ── Whether this device lets Faro notify ─────────────────────────────────────────────────────────────────

let permissionNow: Permission | undefined
let reported: Permission | undefined
const permSubs = new Set<() => void>()

async function checkPermission(): Promise<void> {
  let p: Permission = 'unknown'
  try {
    if (platform === 'mobile') p = await phone.permission()
    else if (platform === 'desktop') {
      const s = await window.faroDesktop?.notifyStatus?.()
      p = !s ? 'unknown' : !s.supported ? 'unsupported' : s.state
    } else p = 'unsupported'
  } catch {}
  if (p !== permissionNow) {
    permissionNow = p
    permSubs.forEach((s) => s())
  }
  void reportPermission()
}

/**
 * Back in front with the link still coming back (not online yet, or the return's sync under way: store.ts): what this
 * device would tell the Mac or ask it waits for the `ready` that ends the return, which runs it all again once the
 * state and the chat on screen are in (handleNoticeEvent). With the link as it was, at once.
 */
function returning() {
  const s = getState()
  return s.conn !== 'online' || s.syncing === true
}

/** The Mac's main process reports its own; the iPhone's is known only to this page. */
async function reportPermission() {
  if (platform !== 'mobile' || !hasClient() || returning() || !permissionNow || reported === permissionNow) return
  const p = permissionNow
  const { clientEpoch } = getState()
  try {
    await api().put('/api/notifications/device', { permission: p })
    if (clientEpoch === getState().clientEpoch) reported = p
  } catch {}
}

/** Allowed on the iPhone: its lock screen with Faro closed, and what is known in advance. */
function lockScreenReady() {
  if (platform !== 'mobile' || permissionNow !== 'granted') return
  void phone.setupLockScreen()
  syncScheduleSoon(1200)
}

let syncTimer: number | undefined
function syncScheduleSoon(delay = 1500) {
  if (platform !== 'mobile') return
  clearTimeout(syncTimer)
  syncTimer = window.setTimeout(() => permissionNow === 'granted' && !returning() && void phone.syncSchedule(), delay)
}

/** «¿Te aviso cuando te necesite?»: whether the Bitácora offers it on this device now. */
export function useNoticeOffer(): boolean {
  const permission = useSyncExternalStore(
    (cb) => {
      permSubs.add(cb)
      return () => void permSubs.delete(cb)
    },
    () => permissionNow,
  )
  return offers(platform, permission)
}

/**
 * She said yes. On the iPhone this is the one prompt iOS shows. On the Mac, macOS asks with the first notice, so
 * one is posted even with Faro in front.
 */
export async function allowNotices(): Promise<void> {
  try {
    if (platform === 'mobile') await phone.askPermission()
    else if (platform === 'desktop') {
      window.faroDesktop?.notify(t('avisos.avisosActivados'), t('avisos.asiTeAvisare'), { id: 'faro-permission', force: true, tap: { target: { kind: 'today' } } })
      await new Promise((r) => setTimeout(r, 1500))
    }
  } catch {}
  await checkPermission()
  lockScreenReady()
}

// ── The iPhone's lock screen, in the few seconds Faro still runs behind ──────────────────────────────────

/** `words` must be fit for a lock screen. It counts as said here unless iOS could not take it. */
async function onLockScreen(id: string, words: { title: string; body: string }, tap: Tap, o: { urgent?: boolean; ask?: NoticeAsk } = {}) {
  // Scheduling would make iOS ask for permission: that belongs to the Bitácora's offer, never to a notice.
  if (permissionNow !== 'granted') return
  const { clientEpoch } = getState()
  const claimed = await phone.mayShow(id)
  if (getState().clientEpoch !== clientEpoch) return
  const shownHere = !claimed || await phone.post(id, words, tap, o)
  if (shownHere && getState().clientEpoch === clientEpoch) remember(id)
}

// ── Coming back ──────────────────────────────────────────────────────────────────────────────────────────

let catchTimer: number | undefined
function catchUpSoon(delay = 500) {
  clearTimeout(catchTimer)
  catchTimer = window.setTimeout(() => void catchUp(), delay)
}

/** What this device showed outside the app (its lock screen, Notification Center), as the server recorded it. */
async function deliveredHere(): Promise<{ settled: string[]; waiting: string[] }> {
  if (platform === 'web') return { settled: [], waiting: [] }
  try {
    return readDelivered(await api().get<unknown>('/api/push/delivered'))
  } catch {
    return { settled: [], waiting: [] }
  }
}

/** Pushes the Mac still counts as shown only provisionally: not announced now, but not remembered as said either. */
const awaitingConfirmation = new Set<string>()

async function catchUp() {
  if (!hasClient() || returning()) return
  const { clientEpoch, connectionEpoch } = getState()
  const revision = noticeRevision
  const read = ++catchRead
  const current = () => {
    const state = getState()
    if (read !== catchRead || clientEpoch !== state.clientEpoch || connectionEpoch !== state.connectionEpoch || returning()) return false
    if (revision === noticeRevision) return true
    // A notice or decision overtook this response. Re-read the rest instead of dropping it.
    catchUpSoon()
    return false
  }
  const badge = ++badgeRead
  clearTimeout(badgeTimer)
  let s: Summary
  try {
    s = await summary()
  } catch {
    return
  }
  if (!current()) return
  if (badge === badgeRead) setBadge(s.badge)
  // Before the Mac is asked what was shown: what this phone really showed makes its pushes final there.
  if (platform === 'mobile') await phone.confirmShown()
  if (!current() || !inFront()) return
  // What this device's lock screen or Notification Center already showed is not announced again.
  const delivered = await deliveredHere()
  if (!current() || !inFront()) return
  for (const id of delivered.settled) remember(id)
  awaitingConfirmation.clear()
  for (const id of delivered.waiting) awaitingConfirmation.add(id)
  const plan = catchUpPlan(readNotices(s.unseen), Array.isArray(s.approvals) ? s.approvals : [], { shown: (id) => shown.has(id) || awaitingConfirmation.has(id), screen, nameOf: agentName, host: getState().host, proof: noticeProof() })
  for (const id of plan.remember) remember(id)
  // What this page itself counts as said now was shown here: the Mac does not offer it to the lock screen later.
  if (platform === 'mobile' && plan.remember.length) void phone.confirmShown(plan.remember)
  // Under a name of its own: the link may come back again before anybody touches the window, with nothing new to say.
  if (plan.seen.length || plan.told.length) whenTouched(`catch-up:${read}`, () => {
    markSeen(plan.seen)
    tell(plan.told)
  })
  if (plan.line) showLine(plan.line, plan.line.tap.noticeId)
}

// ── Events from the server ───────────────────────────────────────────────────────────────────────────────

function onNotice(n: Notice) {
  refreshBadgeSoon()
  const says = saysNotice(n, moment(n.id))
  if (says === 'none') return
  if (platform === 'mobile' && (n.kind === 'brief' || n.kind === 'digest')) void phone.dropScheduledBrief()
  if (says === 'lock') return void onLockScreen(n.id, lockWords(n, lockSafe), tapOf(n), { urgent: n.urgent, ask: n.ask })
  remember(n.id)
  if (says === 'line') showLine(noticeLine(n), n.id)
  // Quiet because the Bitácora is in front: it is read there, so it is told (kept there), not just marked seen.
  else if (says === 'seen') whenTouched(n.id, () => (keptInBitacora(n, screen) ? tell([n.id]) : markSeen([n.id])))
}

function onApproval(a: Approval) {
  refreshBadgeSoon()
  const id = `apr:${a.id}`
  const says = saysApproval(a, moment(id))
  if (says === 'none') return
  if (says === 'lock') return void onLockScreen(id, approvalWords(a, agentName(a.agentId), noticeProof(), getState().host), { approvalId: a.id, target: { kind: 'today' } }, { urgent: a.tier >= 3 })
  remember(id)
  if (says === 'line') showLine(approvalLine(a, agentName(a.agentId), noticeProof(), getState().host))
}

/** Answered, put off, expired or withdrawn (here or on the other device), or its contract changed: its line and its notification go. */
function onAskUpdated(raw: unknown) {
  const a = readAsk(raw)
  if (!a) return
  const changed = choiceOnly(a) || vaultReviewRequired(a)
  if (a.status === 'open' && !a.later && !changed) return
  if (line?.tap.askId === a.id) dismissLine()
  if (platform !== 'mobile') return
  if (changed) void phone.registerAskTypes()
  void phone.askLeft(a.id, a.status !== 'open')
}

/** The ⌥Space panel and the companion hear the same events as the window: only the window gives notices (or one that
 * arrived with the panel in front would be marked as seen with nobody having drawn it). */
const isPanel = typeof location !== 'undefined' && (location.hash === '#quick' || location.hash === '#companion')

// Bind after the modules are initialized. Mobile can start through asks.ts, which itself imports the store.
let listeningForAsks = false
function listenForAsks() {
  if (listeningForAsks) return
  listeningForAsks = true
  // iOS replaces the whole set of categories on every registration. Use only a completed read of open questions.
  if (platform === 'mobile') onAsksLoaded(() => void phone.registerAskTypes())
}

/** Every event from the server passes through here (api/store.ts). */
export function handleNoticeEvent(e: any) {
  if (isPanel) return
  if (!e || typeof e.type !== 'string') return
  switch (e.type) {
    case 'ready':
      listenForAsks()
      // Every connection hears this device's permission again: the Mac may be another one, or may have lost it.
      reported = undefined
      // After a gap the state and the chat on screen are read first (store.ts whenSynced): then all of this.
      whenSynced('notices', () => {
        flushSeen()
        onPresenceReady()
        tellMac()
        catchUpSoon(800)
        void checkPermission().then(lockScreenReady)
        if (platform === 'mobile') {
          phone.reportState(inFront())
          // Notifications already delivered keep their buttons: the open questions' categories are registered again
          // once the questions are read (onAsksLoaded below), never from a timer that may fire with none yet.
        }
      })
      return
    case 'notification': {
      const n = readNotice(e.notification)
      if (n) onNotice(n)
      // The phone keeps a stand-in of this one for a minute later, and there is nothing left for it to say.
      if (e.notification?.standIn) syncScheduleSoon()
      return
    }
    case 'notification.read':
    case 'notification.seen': {
      const ids: string[] = Array.isArray(e.ids) ? e.ids.filter((x: unknown) => typeof x === 'string') : []
      for (const id of ids) remember(id)
      // Opened on the other device: its line here has nothing left to say. (Seen is what this page itself reports.)
      if (e.type === 'notification.read' && line?.tap.noticeId && (e.ids === 'all' || ids.includes(line.tap.noticeId))) dismissLine()
      if (platform === 'mobile') void (e.ids === 'all' ? phone.clearAll() : phone.clear(ids))
      refreshBadgeSoon()
      return
    }
    case 'approval.created':
      if (e.approval?.id) onApproval(e.approval)
      return
    case 'approval.decided':
      if (e.approval?.id) {
        if (line?.tap.approvalId === e.approval.id) dismissLine()
        if (platform === 'mobile') void phone.clear([`apr:${e.approval.id}`])
      }
      refreshBadgeSoon()
      return
    case 'calendar.changed':
    case 'task.updated':
      syncScheduleSoon()
      return
    case 'ask.created':
      if (platform === 'mobile') void phone.registerAskTypes()
      return
    case 'ask.updated':
      refreshBadgeSoon()
      onAskUpdated(e.ask)
      return
  }
}

// ── Taps ─────────────────────────────────────────────────────────────────────────────────────────────────

type Opener = (place: Place) => void
let opener: Opener | undefined

/** To the chat as she left it, by her own choice: where an earlier tap asked to go is not followed any more. */
export function openChat() {
  forgetTap()
  forgetRequests()
  opener?.('faro')
}

/** The shell says how to go to one of the two places (App.tsx). */
export function setOpener(fn: Opener | undefined) {
  opener = fn
}

/** What this device knows as a tap lands (rules.ts destinationOf): what waits for her, her agents, Faro's own passes. */
const known = (): Known => {
  const s = getState()
  return { approvals: s.approvals, asks: s.asks.filter(pendingNow), agents: s.agents, background: isBackground }
}

/** There, now: the chat on that conversation, the Bitácora at that card (the phone opens its section), or Ajustes. */
function arrive(d: Destination) {
  if (d.kind === 'settings') {
    // On a phone that page is its own connection: the devices are seen, and taken out, where Faro runs.
    const level = platform === 'mobile' && d.level === 'iphone' ? undefined : d.level
    return void window.dispatchEvent(new CustomEvent('faro:open-settings', { detail: { level } }))
  }
  if (d.kind === 'conversation') requestConversation(d.agentId, d.conversationId ?? '', d.card, d.moment)
  else requestBook(d.spot)
  opener?.(d.kind === 'conversation' ? 'faro' : 'bitacora')
}

/** A tap that came before this device had read what it points to: followed once it has. */
let waitingTap: Tap | null = null
let stopWaiting: (() => void) | null = null
/** How long a tap may wait for the state: later than that, it would move her from what she is doing now. */
const TAP_WAIT_MS = 10 * 60_000
/** How long a phone back from the background waits for a permission it has not seen yet. */
export const UNSEEN_WAIT_MS = 4_000

/**
 * Runs `go` once this device knows what the tap points to: at once, mostly. A tap that opened Faro waits for the state
 * (the link may take a while to come up). On a phone, a permission it has not seen was most likely asked while Faro
 * was in the background, and the tap is what brings it back: it waits for that permission to arrive, until the state
 * has been read again (a return in progress, or one that begins now), and a few seconds at most (`UNSEEN_WAIT_MS`).
 * Known then, it goes to the conversation where Faro asked; not there, it was decided meanwhile, and it goes where its
 * notice pointed. Anything else goes at once. The last tap wins; choosing a place herself drops it (forgetTap).
 */
function whenKnown(tap: Tap, go: () => void) {
  forgetTap()
  waitingTap = tap
  const since = Date.now()
  const follow = () => {
    if (waitingTap !== tap) return
    waitingTap = null
    if (Date.now() - since <= TAP_WAIT_MS) go()
  }
  const unseen = () => !!tap.approvalId && !getState().approvals.some((a) => a.id === tap.approvalId)
  const read = () => {
    if (waitingTap !== tap) return
    if (!unseen() || platform !== 'mobile') return follow()
    let reading = getState().syncing
    const done = () => {
      stop()
      clearTimeout(timer)
      if (stopWaiting === cancel) stopWaiting = null
      follow()
    }
    const stop = onStateChange(() => {
      const syncing = getState().syncing
      if (syncing) reading = true
      if (!unseen() || (reading && !syncing)) done()
    })
    const timer = setTimeout(done, UNSEEN_WAIT_MS)
    const cancel = () => {
      stop()
      clearTimeout(timer)
    }
    stopWaiting = cancel
  }
  if (getState().ready) return read()
  const stop = onStateChange(() => {
    if (!getState().ready) return
    stop()
    if (stopWaiting === stop) stopWaiting = null
    // Not inside the store's own round of listeners: the places draw with the state first, then it goes there.
    queueMicrotask(read)
  })
  stopWaiting = stop
}

/**
 * Goes where a tap points (rules.ts destinationOf): a permission or a question to where its card is, anything else
 * where its notice pointed.
 */
export function goTo(tap: Tap) {
  whenKnown(tap, () => arrive(destinationOf(tap, known())))
}

/** Goes where a target points, from the page itself (a row of the Bitácora, a held control): as a tap would. */
export function openTarget(target: Target) {
  goTo({ target })
}

/**
 * «Te toca» over the field (chat/Needs.tsx), whose card is not in this thread: where that card is. Never the
 * conversation already on screen, which would leave her where she is: its card is then read in «Por revisar».
 */
export function goToCard(tap: Tap, card: string) {
  whenKnown(tap, () => {
    const d = destinationOf(tap, known())
    arrive(d.kind === 'conversation' && (!d.conversationId || d.conversationId === chatOnScreen()) ? { kind: 'book', spot: { panel: 'attention', card } } : d)
  })
}

/** She chose a place herself: a tap still waiting for the state is not followed any more. */
export function forgetTap() {
  stopWaiting?.()
  stopWaiting = null
  waitingTap = null
}

/**
 * A tapped line or notification (what it carried is outside data: read first). The notice counts as seen and read
 * everywhere, and Faro goes there (goTo).
 */
export function openTap(raw: unknown) {
  const tap = readTap(raw)
  dismissLine()
  if (tap.noticeId) {
    remember(tap.noticeId)
    markSeen([tap.noticeId], 'opened')
  }
  goTo(tap)
}

/** After answering from a notification's button: nothing more if it went; a few words if it must wait or was too late. */
function answered(result: 'sent' | 'queued' | 'gone' | 'review', askId: string, tap: Tap) {
  if (tap.noticeId) {
    remember(tap.noticeId)
    markSeen([tap.noticeId], 'opened')
    void phone.clear([tap.noticeId])
  }
  if (result === 'sent') return
  // A notification is never consent to change the Cofre: the full card, in the app.
  if (result === 'review') return void openAskReview(askId)
  const words = result === 'queued' ? { title: t('avisos.respuestaEnCamino'), body: t(getState().host === 'server' ? 'avisos.laEnvioEnCuantoLlegueATuBase' : 'avisos.laEnvioAlLlegar') } : { title: t('avisos.yaNoEstaAbierta'), body: t('avisos.abrelaEnFaro') }
  const back: Tap = { target: tap.target }
  if (inFront()) showLine({ ...words, urgent: false, tap: back })
  else if (permissionNow === 'granted') void phone.post(`askr:${askId}`, words, back)
}

/**
 * The iPhone: a tap on a notification, or one of a question's buttons. A button answers without opening Faro (the
 * action runs behind); a tap opens where it points. (With the lock screen set up, iOS hands a question's buttons to
 * the native code first: FaroNotices.swift answers them even with Faro not running.)
 */
function onPhoneAction(faro: unknown, actionId: string, input?: string) {
  const tap = readTap(faro)
  const askId = tap.askId
  if (!askId) return openTap(tap)
  if (actionId === 'review') return answered('review', askId, tap)
  const choice = askChoice(actionId, input)
  if (!choice) return openTap(tap)
  const { clientEpoch } = getState()
  void answerSoon(askId, choice).then((r) => {
    if (getState().clientEpoch === clientEpoch) answered(r, askId, tap)
  })
}

// ── The Bitácora ─────────────────────────────────────────────────────────────────────────────────────────

/** The page itself is what she is looking at: Faro in front, and Ajustes not open over it. */
function useFacing(): boolean {
  return useSyncExternalStore(
    (cb) => {
      frontSubs.add(cb)
      return () => void frontSubs.delete(cb)
    },
    () => inFront() && screen.place === 'bitacora' && !screen.covered,
  )
}

/** Notices she explicitly dismissed / marked seen from the Bitácora: hidden at once while the server records read. */
const dismissed = new Set<string>()
let dismissedVersion = 0
const dismissSubs = new Set<() => void>()

/** These taps, timers and read receipts belong only to the previous Mac. */
export function resetNotices() {
  clearTimeout(badgeTimer)
  clearTimeout(catchTimer)
  clearTimeout(syncTimer)
  catchRead++
  badgeRead++
  pendingSeen = []
  awaitingConfirmation.clear()
  untouched.clear()
  told.clear()
  dismissed.clear()
  dismissedVersion++
  shown.clear()
  try { localStorage.removeItem(SHOWN_KEY) } catch {}
  forgetTap()
  dismissLine()
  reported = undefined
  screen = { ...screen, chat: null }
  tellMac()
  if (!isPanel) setBadge(0)
  if (platform === 'mobile') phone.resetNoticeSession()
}

/**
 * Marks Bitácora notices as seen/read without navigating away, removing them from «Te aviso» immediately. Several at
 * once («Marcar todo como leído») are one call to the server and one repaint, not one per notice.
 */
export function dismissNotices(ids: readonly string[]) {
  const mine = ids.filter(Boolean)
  if (!mine.length) return
  for (const id of mine) {
    dismissed.add(id)
    told.delete(id)
    remember(id)
    if (line?.tap.noticeId === id) dismissLine()
  }
  dismissedVersion++
  markSeen(mine, 'away')
  bump('notifications')
  dismissSubs.forEach((s) => s())
}

export function dismissNotice(id: string) {
  dismissNotices([id])
}

/**
 * «Te aviso»: what Faro told her and she has not seen, as lines (`today` is what `/api/today` answered): what asks
 * for her attention first, then today's digest («Mientras dormías», with what it bundled: its only place on the
 * page), then the rest, newest first. A handoff's notice is not a line while its bar is on the page.
 * Only what the page really draws counts as seen (`all`: the list is unfolded): a notice waiting behind «Ver todo»
 * is not marked seen by a page that never showed it. Seen lines stay here for the day; the other device drops them.
 */
type LogbookNotice = ToldLine & { id: string; at: string; unread: boolean }

export function useTold(today: unknown, all = false, visible = true): LogbookNotice[] {
  const asks = useStore((s) => s.asks.map((a) => a.id))
  const bars = useStore((s) => (s.handoffs ?? []).map((h) => h.conversationId).join(' '))
  const facing = useFacing()
  useSyncExternalStore(
    (cb) => {
      dismissSubs.add(cb)
      return () => void dismissSubs.delete(cb)
    },
    () => dismissedVersion,
  )
  const held = new Set(bars.split(' ').filter(Boolean))
  const list = inbox(today, { asks: new Set(asks), told: (id) => told.get(id) === dayNow() }).filter((n) => !dismissed.has(n.id) && !onItsBar(n, held))
  const day = dayNow()
  const unread = (id: string) => told.get(id) !== day
  const lines = toldOrder(list.map((n) => ({ id: n.id, at: n.createdAt, unread: !n.seen && unread(n.id), ...toldLine(n) })))
  const digest = readDigest(today)
  const bundle: LogbookNotice[] =
    digest && !digest.read && !dismissed.has(digest.id)
      ? [{ id: digest.id, at: digest.createdAt, unread: unread(digest.id), title: digest.title, body: digest.items.length ? '' : digest.body, urgent: false, still: true, items: digest.items.map((i) => i.title), tap: { noticeId: digest.id, target: { kind: 'today' } } }]
      : []
  const first = lines.findIndex((l) => !l.urgent)
  const ordered = first < 0 ? [...lines, ...bundle] : [...lines.slice(0, first), ...bundle, ...lines.slice(first)]
  const drawn = new Set(toldShown(ordered, all).map((l) => l.id))
  // What this page already told the Mac today is not told again while the next read of the day is on its way.
  const unseen = ordered.filter((n) => n.unread && drawn.has(n.id))
    .map((n) => n.id)
    .join(' ')
  useEffect(() => {
    if (facing && visible && unseen) whenTouched('bitacora', () => tell(unseen.split(' ')))
  }, [facing, visible, unseen])
  return ordered
}

// ── Started once by App ──────────────────────────────────────────────────────────────────────────────────

/**
 * `place` and `covered` (Ajustes is open over it) are what the window shows. While the app lives: taps on system
 * notifications, Faro coming back to the front (catch up, wake the socket), and what the Mac and the phone must
 * keep hearing.
 */
export function useNotices(place: Place, covered: boolean) {
  useEffect(() => {
    screen = { ...screen, place, covered }
    frontChanged()
    tellMac()
  }, [place, covered])

  useEffect(() => {
    const stops: (() => void)[] = []
    let leftAt: number | null = null
    let hiddenScene = false
    let wake: 'none' | 'probed' | 'replaced' = 'none'
    let duration = 0
    let webReturnedAt = 0
    let nativeReturnedAt = 0
    void checkPermission()

    const markAway = (scene = true) => {
      hiddenScene ||= scene
      if (leftAt !== null) return
      leftAt = Date.now()
      duration = 0
      wake = 'none'
      flushDrafts()
      if (platform === 'mobile') resetTailnetPort()
    }

    const resumeFromBackground = (suspended = false, nativeAway?: number) => {
      if (leftAt !== null) {
        webReturnedAt = Date.now()
        duration = Math.max(0, webReturnedAt - leftAt)
        leftAt = null
      }
      duration = Math.max(duration, nativeAway ?? 0)
      if (!hasClient()) return
      if (suspended || duration >= LONG_AWAY_MS) {
        if (wake === 'replaced') return
        wake = 'replaced'
        api().wake(true, duration, true)
      } else if (wake === 'none' && (hiddenScene || duration >= SUSPENDED_MS)) {
        wake = 'probed'
        api().wake(false, duration, true)
      }
      hiddenScene = false
    }

    // Back in front: a socket that slept is woken at 0 ms (no 100 ms delay), what arrived meanwhile is said, and she
    // may have just answered the system's prompt or changed it in its settings.
    const back = () => {
      frontChanged()
      tellMac()
      if (document.visibilityState !== 'visible') return
      if (platform === 'mobile') {
        if (leftAt !== null) resumeFromBackground()
      } else if (hasClient()) api().wake()
      void checkPermission()
      catchUpSoon()
    }
    const away = () => {
      frontChanged()
      tellMac()
    }
    const hidden = () => {
      if (document.visibilityState === 'hidden') markAway()
    }
    document.addEventListener('visibilitychange', hidden)
    stops.push(() => document.removeEventListener('visibilitychange', hidden))
    document.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    window.addEventListener('blur', away)
    stops.push(() => document.removeEventListener('visibilitychange', back), () => window.removeEventListener('focus', back), () => window.removeEventListener('blur', away))

    if (platform === 'mobile' && typeof window.addEventListener === 'function') {
      const onScene = (e: Event) => {
        const fg = (e as CustomEvent<{ foreground?: boolean }>).detail?.foreground
        if (fg === false) markAway()
        else if (fg === true) resumeFromBackground()
      }
      window.addEventListener('faro:scene', onScene)
      stops.push(() => window.removeEventListener('faro:scene', onScene))
    }

    // A socket that looks open after a long sleep may be dead: a ping every 30 s while in front finds out. Every
    // minute the iPhone says it is still in front (its lines, not its lock screen) and the Mac hears what is shown.
    let tick = 0
    const keepAlive = window.setInterval(() => {
      if (inFront() && hasClient()) api().wake()
      if (++tick % 2) return
      if (platform === 'mobile' && inFront() && !returning()) phone.reportState(true)
      tellMac()
    }, 30_000)
    stops.push(() => clearInterval(keepAlive))

    if (platform === 'desktop') {
      stops.push(
        watchMacUpdates((n) => {
          if (inFront()) {
            showLine({ title: n.title, body: n.body, urgent: false, tap: n.tap })
            return true
          }
          if (permissionNow === 'denied' || permissionNow === 'unsupported') return false
          window.faroDesktop?.notify?.(n.title, n.body, { id: n.id, tap: n.tap })
          return true
        }),
      )
    }

    if (platform === 'mobile') {
      const netSub = FaroTailscale.addListener('networkChanged', ({ online }) => {
        resetTailnetPort()
        if (hasClient()) {
          api().noteNativePath(online)
          api().noteNetworkChanged(online)
        }
      }).catch(() => undefined)
      const fgSub = FaroTailscale.addListener('foreground', ({ suspended, online, awayMs, returnedAt }) => {
        // UIKit records one foreground event per cycle even when WebKit missed the entire departure.
        const at = returnedAt ?? Date.now()
        if (returnedAt !== undefined && at <= nativeReturnedAt) return
        if (leftAt === null && awayMs !== undefined && at - awayMs > webReturnedAt) {
          duration = 0
          wake = 'none'
          // A short UIKit-only departure is still a departure. WebKit may have
          // kept the stale listener and missed both visibility events.
          hiddenScene = true
          resetTailnetPort()
        }
        nativeReturnedAt = at
        if (!hasClient()) return
        const client = api()
        const wasOffline = client.status === 'offline'
        client.noteNativePath(online)
        if (!online) {
          client.noteOffline()
          resumeFromBackground(suspended, awayMs)
          return
        }
        // WebKit can return first and try to wake on the previous offline route. UIKit's
        // usable path must get its own dial when that attempt never opened a socket.
        if (wasOffline) wake = 'none'
        resumeFromBackground(suspended || wasOffline, awayMs)
      }).catch(() => undefined)
      stops.push(
        () => void netSub.then((h) => h?.remove()),
        () => void fgSub.then((h) => h?.remove()),
        phone.listen({
          action: onPhoneAction,
          active: (isActive) => {
            appActive = isActive
            frontChanged()
            // Leaving is said at once; being back, once the return is done if one is under way (`ready` says it).
            if (!isActive || !returning()) phone.reportState(isActive)
            // Leaving: flush unsent drafts to storage and schedule notices while the app still runs.
            if (!isActive) {
              markAway(false)
              return void (permissionNow === 'granted' && phone.syncSchedule())
            }
            resumeFromBackground()
            void checkPermission()
            catchUpSoon(600)
            syncScheduleSoon(1000)
          },
        }),
      )
    }
    return () => stops.forEach((s) => s())
  }, [])
}
