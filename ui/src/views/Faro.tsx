import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { loadAsks, pendingNow } from '../api/asks.ts'
import { heldWhy } from '../api/browser-control.ts'
import { protectsConversation } from '../api/ask-policy.ts'
import { showingConversation } from '../api/notifications.ts'
import { haptic, mobileLayout, platform } from '../api/platform.ts'
import { ApiError } from '../api/client.ts'
import { forgetConversationDrafts, isDraftBlocked, keepUnsent, releaseUnsent } from '../api/drafts.ts'
import { cameSince, newestStored, pictureOf } from '../api/held.ts'
import { useLink } from '../api/link.ts'
import { chatDevice, forgetMobileChat, readMobileChat, rememberMobileChat } from '../api/mobile-chat.ts'
import { goToMoment, leaveMoment, left, meetTheLatest, readBeyond, readingIn } from '../api/moment.ts'
import { isStopping, stopTurn } from '../api/stop.ts'
import { api, consumeComposerFocus, dropLocal, getState, loadEarlier, loadMessages, lookForCodeOnce, readBehind, rememberUnsent, sendCode, sendMessage, setTaskProgress, takeComposerText, takeRequest, unsentPayload, useStore, type Agent, type SendHow, type State } from '../api/store.ts'
import { speak, stopSpeaking } from '../api/voice.ts'
import { PlaceArt } from '../art/PlaceArt.tsx'
import { SkyBirds } from '../art/SkyBirds.tsx'
import { ControlArt } from '../art/ControlArt.tsx'
import { Beginnings } from '../chat/Beginnings.tsx'
import { Composer, type ComposerHandle, type Outgoing } from '../chat/Composer.tsx'
import { Edge } from '../chat/Edge.tsx'
import { Elsewhere, useElsewhere } from '../chat/Elsewhere.tsx'
import { Needs } from '../chat/Needs.tsx'
import { FollowContext, useFollowEnd } from '../chat/follow.ts'
import { HeldControlBar } from '../chat/Handoff.tsx'
import { GuestDesktopButton } from '../chat/GuestDesktop.tsx'
import { clearPicks } from '../chat/picks.ts'
import { readingAt, useStandAt } from '../chat/place.ts'
import { AsideContext, type Aside } from '../chat/say.ts'
import { useSeen } from '../chat/seen.ts'
import { useWriting } from '../chat/writing.ts'
import { atEndOf, leaving, without, writingIn, type Place, type Trail } from '../chat/trail.ts'
import { ReaderHost } from '../chat/Reader.tsx'
import { readSheetAhead, sessionStatus, Sessions, sheetShownLast, type Conversation } from '../chat/Sessions.tsx'
import { Thread } from '../chat/Thread.tsx'
import { ActivityAnnouncements } from '../chat/ActivityAnnouncements.tsx'
import { Tray, TrayContext, type TrayActions } from '../chat/Tray.tsx'
import { pendingHandoff } from '../components/chat/steps.ts'
import { spokenReply } from '../components/chat/spoken-reply.ts'
import { loginComplete, loginPrefill, saveProblem, type LoginPrefill } from '../components/chat/vault-create.ts'
import { returnBrowser, returnMac } from '../components/chat/live.ts'
import { isMark } from '../components/chat/turn.ts'
import { t, type Key } from '../i18n/index.ts'
import { Icon } from '../ui/Icon.tsx'
import { TopSlot } from '../ui/TopSlots.tsx'
import { providerKeyIn } from '../../../shared/provider-key.ts'
import { privateAsWritten } from '../../../shared/as-written.ts'
import { isOneTimeCodeText, isVaultSecretText } from '../../../shared/vault-chat.ts'
import { codeInChat } from '../../../shared/code-given.ts'

/** Why her login was not saved, by what the server answered; the private form opens right after, in any case. */
const NOT_SAVED = { missing: 'chat.secretoFalta', changed: 'chat.secretoAhoraNo', failed: 'chat.noPudeGuardarlo', unproven: 'chat.cuentaSinFaceId' } as const

/*
 * Faro: one conversation at a time. What she says goes on the right, on sunk paper; what Faro says is text on the
 * paper; what it does meanwhile is one calm line that opens. Above, its name: behind it, her conversations («Faro», her
 * main one, first). Below, the field. What she writes goes to the conversation on screen, always, and «Detener» stops
 * this one and nothing else; another one at work, or waiting for her, is one line at the top (chat/Elsewhere.tsx).
 *
 * Each conversation is its own, and nothing moves her between them but her. When something she touches is said
 * elsewhere (what a search found, a link of Faro's, something in hand, one that waits for her) it opens at that very
 * moment, however long ago it was, and one line at the top takes her back to where she was, as she had it.
 *
 * This file holds which conversation is on screen and what leaves it (a message, a stop, a retry). The thread is
 * chat/Thread.tsx, the field chat/Composer.tsx, the sheet chat/Sessions.tsx; what each row means is decided in
 * components/chat/ (pure, tested).
 */

/** The desktop keeps its live conversation in memory. Mobile only remembers an authenticated pointer. */
let remembered: { clientEpoch: number; agentId: string; conversation: Conversation } | null = null

function rememberChat(deviceId: string | undefined, agentId: string, conversation: Conversation) {
  // Reading a scheduled result is a detour. Keep the last chat on this device
  // as the return address, even when she opens a second task from the first.
  if (conversation.kind === 'task') {
    if (deviceId && deviceId === chatDevice(getState().me)) forgetMobileChat(conversation.id)
    return
  }
  if (platform !== 'mobile') {
    remembered = { clientEpoch: getState().clientEpoch, agentId, conversation }
    return
  }
  if (!deviceId || deviceId !== chatDevice(getState().me)) return
  if (conversation.incognito) forgetMobileChat()
  else rememberMobileChat(deviceId, agentId, conversation.id)
}

/**
 * What she reads when a request failed: the server's own sentence (already in her language), else this screen's —
 * never what the browser says of a request that did not get through («Load failed», «The operation was aborted.»).
 */
const failedWords = (e: unknown, fallback: Key) => (e instanceof ApiError && e.message ? e.message : t(fallback))

/**
 * Her message, held while the private form it opened is open (or the line under a whole login the Cofre took), for
 * «Enviar tal cual»: in this view's memory only, never in a draft, storage or the outbox, and dropped when the form goes.
 */
interface Held {
  payload: Outgoing
  spoken: boolean
  /** The key her words already went to the Cofre with: sent again under it, a Mac that still reads them as a password keeps nothing twice. */
  requestId?: string
}

/** A login she began to give while talking: its private form, or the line under a whole one the Cofre took (`saved`). */
interface Login {
  key: number
  prefill: LoginPrefill
  requestId?: string
  held?: Held
  saved?: boolean
}

/** How a conversation is opened. */
interface Going {
  /** The conversation as the list she tapped knows it. */
  shown?: Conversation
  /** The message to stand at (its id, or the name Faro has for it: «r123»); none, its end. */
  moment?: string
  /** What she looked for, marked there. */
  words?: readonly string[]
  /** Where on screen she had it. */
  offset?: number
  /** Something takes her there from what she was at: the way back is kept. */
  aside?: boolean
  /** The way back that is left. */
  trail?: Trail
}

const nameOf = (c: Conversation, agentName: string) => (c.incognito ? t('chat.efimero') : c.title?.trim() || (c.main ? agentName : t('chat.sesionNueva')))

/** The agent a conversation opens with when nothing says otherwise. */
const mainOf = (list: Agent[]) => list.find((a) => a.role === 'main') ?? list[0]

/**
 * A question that takes only its buttons is open here: nothing can be written until it is answered, as the Mac would
 * refuse it.
 */
function lockedHere(s: State, id: string | undefined): boolean {
  // A restored phone can load the chat before its questions. The saved choice-only policy applies to this
  // conversation until a new list or closing event updates it.
  if (platform === 'mobile' && isDraftBlocked(id)) return true
  return id ? s.asks.some((a) => protectsConversation(a, id)) : false
}

export function Faro({ selected = true }: { selected?: boolean }) {
  // The cached conversation stays hers while the link comes back (api/link.ts): she reads, scrolls, opens what is in
  // it and writes (a message waits for the link: store.ts heldToSend). What acts on the Mac waits for `live`.
  const live = useLink() === 'live'
  const active = selected && live
  const liveNow = useRef(live)
  liveNow.current = live
  const agents = useStore((s) => s.agents)
  const name = useStore((s) => String(s.settings?.userName ?? '').trim())
  const previous = remembered?.clientEpoch === getState().clientEpoch ? remembered : null
  const [agentId, setAgentId] = useState(() => previous?.agentId ?? mainOf(agents)?.id ?? '')
  // Coming back, what she left is on screen at once (its messages are still in the store) while it is read again.
  const [conversation, setConversation] = useState<Conversation | null>(() => previous?.conversation ?? null)
  const [problem, setProblem] = useState('')
  const [sheet, setSheet] = useState(false)
  // A login she began to give while talking: its private form in the thread (a site and an address are kept here to
  // write them again, never the secret; and, while it is open, her message as she wrote it, for «Enviar tal cual»).
  const [login, setLogin] = useState<Login | null>(null)
  const loginNow = useRef(login)
  loginNow.current = login
  const agent = agents.find((a) => a.id === agentId) ?? mainOf(agents)
  const id = conversation?.id
  // Only a request spoken in this visible conversation can start automatic audio.
  const voiceClient = useStore(s => s.clientEpoch)
  const spokenTo = useRef(new Map<string, string>()).current
  useLayoutEffect(() => {
    const silence = () => {
      spokenTo.clear()
      stopSpeaking()
    }
    const hidden = () => { if (document.hidden) silence() }
    const scene = (e: Event) => { if ((e as CustomEvent).detail?.foreground === false) silence() }
    if (!selected || !id) return
    const off = window.faroDesktop?.onVoiceTaken?.(silence)
    window.addEventListener('pagehide', silence)
    window.addEventListener('faro:scene', scene)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      off?.()
      silence()
      window.removeEventListener('pagehide', silence)
      window.removeEventListener('faro:scene', scene)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [id, selected, spokenTo, voiceClient])
  const shownId = useRef(id)
  shownId.current = id
  // For a message held for the link (api/held.ts): the conversation on screen now.
  const scopeNow = useRef(id)
  scopeNow.current = id
  const loaded = useStore((s) => (id ? !!s.messages[id] : false))
  // The moment she went to in it, if any; and, until it meets the latest messages, the stretch of then (api/moment.ts).
  const moment = useStore((s) => (id && s.moment?.conversationId === id ? s.moment : null))
  const past = moment?.stretch
  /** On her way to a moment of another conversation, not here yet: nothing of its end is shown meanwhile. */
  const [onWay, setOnWay] = useState(false)
  const [trail, setTrail] = useState<Trail>([])
  const running = useStore((s) => (id ? id in s.running : false))
  const inTask = conversation?.kind === 'task'
  const taskState = useStore(s => inTask && id ? sessionStatus(id, s) : 'idle')
  // Nothing said yet and nothing waiting on her here: the lighthouse and what to begin with (chat/Beginnings.tsx).
  const blank = useStore((s) => {
    if (!id || !s.messages[id]) return false
    if (id in s.running || s.messages[id]!.some((m) => !m.hidden || isMark(m))) return false
    return !s.approvals.some((a) => a.conversationId === id) && !s.asks.some((a) => a.conversationId === id && pendingNow(a)) && !pendingHandoff(s, id) && !s.codes[id]
  })
  const empty = blank && !login && !past
  const locked = useStore((s) => lockedHere(s, id))
  // The conversation on screen whose own card shows a hold of hers (a turn at work, a «Te toca» waiting): the strip
  // above leaves it to it (chat/Handoff.tsx HeldControlBar).
  const cardsHere = useStore((s) => (id && (id in s.running || !!pendingHandoff(s, id)) ? id : ''))
  // The others at work or waiting for her, named by the line at the top: the one over the field leaves their questions to it.
  const others = useElsewhere(agent?.id, id)
  const namedAbove = useMemo(() => new Set(others.map((o) => o.c.id)), [others])
  const version = useStore((s) => s.versions.conversation ?? 0)
  // A new connection: whatever happened while it was away (a Mac restart ends the incognito chats) is read again.
  const epoch = useStore((s) => s.connectionEpoch)
  const online = useStore((s) => s.conn === 'online')
  const guestDesktop = useStore(s => s.guestDesktop)

  const chatEl = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const tail = useRef<HTMLDivElement>(null)
  const who = useRef<HTMLButtonElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const latestFirst = useStore((s) => (id ? s.messages[id]?.[0]?.id : undefined))
  const firstId = past ? past.rows[0]?.id : latestFirst
  const { atEnd, follow, onScroll, herInput } = useFollowEnd({ scroller, content, tail, hold: running && !past, resetKey: moment ? `${id}:at:${moment.n}` : `${id ?? ''}:${loaded}:${empty}`, firstKey: firstId, past: !!past })
  useStandAt(scroller, follow, moment)
  // Its latest messages may come in after the stretch that already reaches them.
  useLayoutEffect(() => {
    if (past && loaded) meetTheLatest()
  }, [past, loaded, latestFirst])

  // ── What was said before and after what is on screen: read as she comes near it (chat/Edge.tsx) ──

  const more = useStore((s) => (id ? !!s.reach[id]?.more : false))
  const before = past ? past.before : more
  const readEarlier = useCallback(() => (past ? readBeyond('before', follow.keep) : id ? loadEarlier(id, follow.keep) : Promise.resolve()), [past, id, follow])
  const readLater = useCallback(() => readBeyond('after'), [])

  const returnToList = useRef(false)
  const closeSheet = useCallback(() => {
    returnToList.current = true
    setSheet(false)
  }, [])
  useEffect(() => {
    if (sheet || !returnToList.current) return
    returnToList.current = false
    who.current?.focus({ preventScroll: true })
  }, [sheet])

  // ── Which conversation ──

  const attempt = useRef(0)
  /** What the last opening asked for: «Reintentar» asks for that again, not for the agent's current one. */
  const asked = useRef<{ id?: string; how?: Going }>({})
  /** Where she is now, to come back to it. */
  const place = useRef<() => Place | undefined>(() => undefined)
  place.current = () => {
    if (!conversation || !agent) return undefined
    const at = scroller.current && (past || !atEnd) ? readingAt(scroller.current) : undefined
    return { agentId: agent.id, conversation, ...(at ? { at } : {}) }
  }
  const trailNow = useRef(trail)
  trailNow.current = trail
  /** Why she could not be taken to that moment: said over the field of the conversation, once it is the one on screen. */
  const [unsaid, setUnsaid] = useState('')
  useEffect(() => {
    if (!unsaid || !loaded) return
    composer.current?.say(unsaid)
    setUnsaid('')
  }, [unsaid, loaded])
  /** Which conversation the last opening read, and as of when. */
  const readAs = useRef('')
  /**
   * What is known of where she goes is on screen at once (the row she tapped, or the one her list had when it was last
   * read) with whatever of it was read before, never a blank page first; it is read again behind, and what was missing
   * goes in as it lands. With no conversation named, the agent's current one: for her main agent, «Faro».
   */
  const open = useCallback(async (toAgent: string, named?: string, how: Going = {}) => {
    const ahead = how.shown ?? sheetShownLast(toAgent)?.list.find((c) => (named ? c.id === named : c.main)) ?? null
    const conversationId = named ?? ahead?.id
    const mine = ++attempt.current
    const { clientEpoch, connectionEpoch, versions } = getState()
    const asOf = `${versions.conversation ?? 0}:${connectionEpoch}`
    const deviceId = platform === 'mobile' ? chatDevice(getState().me) : undefined
    const saved = readMobileChat(deviceId)
    const restoring = saved && saved.agentId === toAgent && saved.conversationId === conversationId
    const stillOpening = () => mine === attempt.current && getState().clientEpoch === clientEpoch && (!deviceId || deviceId === chatDevice(getState().me))
    const here = !!conversationId && shownId.current === conversationId
    const was = trailNow.current
    const from = how.aside && (!here || how.moment) ? place.current() : undefined
    const way = how.trail ?? (how.aside ? leaving(was, from) : [])
    asked.current = { id: conversationId, how: { ...how, aside: false, trail: way } }
    setTrail(way)
    setProblem('')
    setSheet(false)
    setAgentId(toAgent)
    setConversation((c) => (conversationId && c?.id === conversationId ? c : ahead))
    // Its words start on their way with it, not after it (an incognito one's only once the base has said it is hers to open).
    const words = conversationId && !ahead?.incognito ? loadMessages(conversationId) : undefined
    words?.catch(() => undefined)
    // So does the moment she goes to. Its end is not shown first, unless it is what she already has in front.
    const going = conversationId && how.moment ? goToMoment(conversationId, how.moment, how) : undefined
    setOnWay(!!going && !here)
    if (!going) leaveMoment(conversationId)
    void going
      ?.catch((e) => {
        if (!stillOpening()) return
        setUnsaid(failedWords(e, 'chat.noPudeIrAEseMomento'))
        if (here) setTrail(was)
      })
      .finally(() => stillOpening() && setOnWay(false))
    readAs.current = `${conversationId}:${asOf}`
    try {
      let found: Conversation | undefined
      // A conversation that is gone (deleted on the other device: the server says 404) falls back to the agent's
      // current one. Any other failure (a timeout, no network, a 500) is not «gone»: it says so, and «Reintentar» asks again.
      if (conversationId)
        found = await api()
          .get<Conversation>(`/api/conversations/${conversationId}`)
          .catch((e) => {
            if (e instanceof ApiError && e.status === 404) return undefined
            throw e
          })
      if (!stillOpening()) return
      let targetAgent = toAgent
      if (restoring && (!found || found.incognito || found.agentId !== toAgent)) {
        forgetMobileChat(saved.conversationId)
        if (!found) forgetConversationDrafts(saved.conversationId)
        found = undefined
        targetAgent = mainOf(getState().agents)?.id ?? toAgent
      }
      found ??= await api().get<Conversation>(`/api/agents/${targetAgent}/current`)
      if (!stillOpening()) return
      if (found.id !== conversationId) {
        // The agent's current one: it may be the one she was already in.
        const back = atEndOf(way, found.id)
        asked.current = { id: found.id, how: { trail: back } }
        setTrail(back)
        leaveMoment(found.id)
        readAs.current = `${found.id}:${asOf}`
      }
      const openedAgent = found.agentId || targetAgent
      setAgentId(openedAgent)
      setConversation(found)
      if (found.taskProgress) setTaskProgress(found.id, found.taskProgress)
      rememberChat(deviceId, openedAgent, found)
      await (words && found.id === conversationId ? words : loadMessages(found.id))
    } catch (e) {
      if (!stillOpening()) return
      const { messages, moment } = getState()
      // What this screen has of it stays hers to read, and is brought up to date behind.
      if (conversationId && shownId.current === conversationId && (messages[conversationId] || moment?.conversationId === conversationId)) void readBehind(conversationId)
      else setProblem(failedWords(e, 'chat.noPudeAbrirla'))
    }
  }, [])

  // Where she is reading in it is asked of the page itself; of one she leaves, her place goes, and what she had gone back to read.
  useEffect(() => {
    if (!id) return
    const done = readingIn(id, () => place.current()?.at)
    return () => {
      done()
      left(id)
    }
  }, [id])

  // Back at the end of the conversation she had jumped within, or at a moment of it that is in view from there: she is
  // where she was. Asked of the page itself, which going to the moment has just moved.
  const atItsEnd = atEnd && !past && !onWay
  useEffect(() => {
    if (atItsEnd && follow.endInView()) setTrail((way) => atEndOf(way, id))
  }, [atItsEnd, id, moment?.n, follow])

  /** Where she was before something took her here, as she had it. */
  const goBack = () => {
    const to = trail.at(-1)
    if (!to) return
    void haptic('selection')
    void open(to.agentId, to.conversation.id, { shown: to.conversation, moment: to.at?.messageId, offset: to.at?.offset, trail: trail.slice(0, -1) })
  }

  const returnFromTask = () => {
    const state = getState()
    const back = platform === 'mobile' ? readMobileChat(chatDevice(state.me))
      : remembered?.clientEpoch === state.clientEpoch && !remembered.conversation.incognito
        ? { agentId: remembered.agentId, conversationId: remembered.conversation.id } : null
    if (back && back.conversationId !== id && state.agents.some(a => a.id === back.agentId)) {
      void open(back.agentId, back.conversationId)
    } else {
      const main = mainOf(state.agents)
      if (main) void open(main.id)
    }
  }

  // Android's back button (mobile/): what is open over the chat closes, then the way back that is on screen.
  const goesBack = useRef<() => boolean>(() => false)
  goesBack.current = () => {
    if (!selected) return false
    if (sheet) closeSheet()
    else if (trail.length) goBack()
    else if (inTask) returnFromTask()
    else return false
    return true
  }
  useEffect(() => {
    const onBack = (e: Event) => { if (!e.defaultPrevented && goesBack.current()) e.preventDefault() }
    window.addEventListener('faro:back', onBack)
    return () => window.removeEventListener('faro:back', onBack)
  }, [])

  // On opening: what a notice or the Mac's menu asked for, else where she was, else the main agent's conversation.
  useEffect(() => {
    const requested = () => {
      const r = takeRequest()
      if (!r) return false
      const known = getState().agents.some((a) => a.id === r.agentId)
      void open(known ? r.agentId : (mainOf(getState().agents)?.id ?? r.agentId), known ? r.conversationId || undefined : undefined, { moment: r.moment, aside: true })
      return true
    }
    if (!requested()) {
      const list = getState().agents
      const saved = platform === 'mobile' ? readMobileChat(chatDevice(getState().me)) : null
      if (saved && list.some((a) => a.id === saved.agentId)) {
        void open(saved.agentId, saved.conversationId)
      } else {
        if (saved) forgetMobileChat(saved.conversationId)
        const back = previous && list.some((a) => a.id === previous.agentId) ? previous : null
        const first = back?.agentId ?? mainOf(list)?.id
        if (first) void open(first, back?.conversation.id)
      }
    }
    const onRequest = () => void requested()
    window.addEventListener('faro:open-conversation', onRequest)
    return () => {
      window.removeEventListener('faro:open-conversation', onRequest)
    }
  }, [open])

  // The agent on screen was removed: back to the main one.
  useEffect(() => {
    if (agentId && agents.length && !agents.some((a) => a.id === agentId)) void open(mainOf(agents)!.id)
  }, [agents, agentId, open])

  // Retry a failed opening once per connection. A persistent server error leaves the manual retry available.
  const retriedEpoch = useRef(-1)
  useEffect(() => {
    if (online && problem && agent && retriedEpoch.current !== epoch) {
      retriedEpoch.current = epoch
      void open(agent.id, asked.current.id, asked.current.how)
    }
  }, [online, epoch, problem, agent, open])

  // Its title is the server's (her first words): it arrives a moment after she sends them. Read with the link up and a
  // return's own reads in (store.ts `syncing`), never ahead of them.
  const quiet = useStore((s) => s.conn === 'online' && !s.syncing)
  useEffect(() => {
    if (!id || !version || !quiet) return
    // Its opening is reading it already.
    if (readAs.current === `${id}:${version}:${epoch}`) return
    let alive = true
    api()
      .get<Conversation>(`/api/conversations/${id}`)
      .then((c) => {
        if (!alive) return
        if (c.taskProgress) setTaskProgress(c.id, c.taskProgress)
        setConversation((now) => (now?.id === c.id ? { ...now, title: c.title, updatedAt: c.updatedAt, ...(c.main ? { main: true } : {}) } : now))
      })
      .catch((e) => {
        // It is gone (deleted on another screen, or an incognito chat that ended): on to the agent's current one,
        // not a blank thread with a field that cannot send.
        if (alive && (e as { status?: number } | null)?.status === 404 && agentId) {
          remembered = null
          if (platform === 'mobile') forgetMobileChat(id)
          void open(agentId)
        }
      })
    return () => {
      alive = false
    }
  }, [id, version, epoch, agentId, open, quiet])

  // On the Mac the field has the caret as the conversation opens; on the iPhone only when she asked to write. Also
  // while the link comes back: she can write then.
  useEffect(() => {
    if (!id || !loaded) return
    const asked = consumeComposerFocus()
    if (selected && (asked || !mobileLayout)) composer.current?.focus()
  }, [id, loaded, selected])

  // Words to start from (she touched «Hablar sobre esto» under what Faro learned): in the field of the chat in
  // front, as soon as it is, with the caret after them.
  useEffect(() => {
    const take = () => {
      if (!id || !loaded || !selected) return
      const words = takeComposerText()
      if (words) composer.current?.quote(words)
    }
    take()
    window.addEventListener('faro:composer-text', take)
    return () => window.removeEventListener('faro:composer-text', take)
  }, [id, loaded, selected])

  // A private form belongs to the conversation it was opened in; so do the cards she picked (never kept).
  useEffect(() => {
    setLogin(null)
    clearPicks()
  }, [id])

  // ── What leaves ──

  /**
   * How a message goes. Written while the link is not confirmed (api/link.ts, `hold`), it waits for the link and the
   * fresh picture (store.ts heldToSend), then goes with what she saw as she pressed; so does any whose try did not get
   * there (`patient`: it waits for the link and goes again), whichever conversation she is in by then. Not if something
   * she had not seen came meanwhile in the one it was written in (api/held.ts).
   */
  const heldHow = useCallback((origin: string, hold = true): SendHow => {
    const inFront = new Set([origin])
    // What there is to read: the newest stored row she did not write. Not `seen`: her own words (another device's, one
    // held just before) are no news to her.
    const top = () => newestStored(getState().messages[origin])
    const before = pictureOf(getState(), inFront, top())
    return {
      hold,
      patient: true,
      allowed: () => !lockedHere(getState(), origin),
      changed: () => cameSince(before, pictureOf(getState(), inFront, top())),
    }
  }, [])

  const retryBubble = useCallback(async (origin: string, localId: string) => {
    const bubble = getState().messages[origin]?.find(m => m.id === localId)
    if (!bubble?.failed) return
    // Words she sent as she wrote them read as a password: never held for the link, as «Enviar tal cual» is not
    // (asWritten). They are tried again only on a confirmed one (its button waits for it: chat/Thread.tsx).
    if (bubble.plain && !liveNow.current) return
    const payload = unsentPayload(localId) ?? { text: bubble.content, images: [] }
    // Tried again while the link is not confirmed, it waits for it as a new message would, against what she has in
    // front as she presses.
    const scope = scopeNow.current
    const how = heldHow(origin, !liveNow.current)
    const ok = await sendMessage(origin, { ...payload, requestId: bubble.requestId, plain: bubble.plain }, localId, how)
    if (ok) return
    const now = getState().messages[origin]?.find(m => m.id === localId)
    if (now?.refused) dropLocal(origin, localId)
    // Something she had not seen came in front meanwhile: it stays «No se envió», for her to look and try again.
    else if (now?.outdated && scopeNow.current === scope) composer.current?.say(t('chat.llegoAlgo'))
  }, [heldHow])

  const saveCodes = useCallback(async () => {
    const client = api()
    const { saveSetting } = await import('../ajustes/acts.ts')
    if (api() !== client || scopeNow.current !== id || !liveNow.current) return false
    return (await saveSetting({ useCodes: true }))?.useCodes === true
  }, [id])

  const saying = useCallback(() => {
    if (!id) return
    spokenTo.delete(id)
    stopSpeaking()
    // What she says is said now, at its end.
    leaveMoment(id)
    setTrail((way) => writingIn(way, id))
    // What she says next ends the offer under a whole login the Cofre took: that message is no longer her last one.
    if (loginNow.current?.saved) setLogin(null)
  }, [id, spokenTo])

  /**
   * What is private in her words goes where only it goes, whatever field of the conversation she wrote them in (the
   * one below, or a card's: chat/say.ts): never into a bubble, a draft or a copy to try again. Nothing, for ordinary
   * words.
   */
  const aside = useCallback(
    async (payload: Outgoing, spoken: boolean): Promise<Aside | undefined> => {
      if (!id) return undefined
      // A page or an app waits for a verification code and this can be nothing but one: it goes straight there, never
      // to Faro's words, and the thread shows her bubble masked. To the wait the composer named when she sent it (one
      // that took its place meanwhile refuses it, in the Mac's words). Under «Te toca» the control goes back with it,
      // as «Listo, sigue» would (if that fails, the card is still there to press).
      const wait = payload.codeWait ?? getState().codes[id]?.id
      const code = wait && !payload.images.length && !payload.files?.length ? codeInChat(payload.text) : undefined
      const secret = isVaultSecretText(payload.text)
      if (code || secret) saying()
      if (wait && code) {
        try {
          const went = await sendCode(id, code, wait)
          void haptic('success')
          if (went.kind === 'handoff') await (went.surface === 'mac' ? returnMac(api(), id) : returnBrowser(api().post, id, getState().control[id]?.controlId)).catch(() => undefined)
          return 'code'
        } catch (e) {
          composer.current?.say(failedWords(e, 'chat.codigoNoLlego'))
          return 'held'
        } finally {
          follow.toEnd()
        }
      }
      // A one-time code belongs in the page that asked for it: it is not sent, kept, or shown. When that page is in
      // her hands right now, the sentence says where it is.
      if (isOneTimeCodeText(payload.text)) {
        composer.current?.say(t(heldWhy(getState().control, id) ? 'chat.codigoEnTeToca' : 'chat.codigoPrivado'))
        return 'held'
      }
      // A model provider's key is not the Cofre's: the Mac keeps her words with the key masked and opens that
      // provider's private form in the thread. No bubble with it, no draft, no retry copy.
      if (providerKeyIn(payload.text)) {
        const went = await sendMessage(id, { text: payload.text, images: [] }).catch(() => false)
        if (!went) composer.current?.say(t('chat.noSeEnvio'))
        follow.toEnd()
        return went ? 'private' : 'held'
      }
      // A password or a key goes to the Cofre, never into the conversation: no bubble, no draft, no retry copy. A
      // whole login goes by the store's private path (the server answers with its receipts); anything less, or one
      // the server would not take, gets a private form in the thread, so she is never left without a way.
      if (secret) {
        // The same key for the private form: if the first try did reach the Mac and only its answer was lost, the
        // form's save is that same login, not a second one.
        const requestId = crypto.randomUUID()
        // If these words are no password after all, «Enviar tal cual» sends them as she wrote them; never what is
        // private by its shape alone (a key's token), which the Mac would not take that way either.
        const held = privateAsWritten(payload.text) ? undefined : { payload, spoken }
        const form = (sent = false) => {
          setLogin({ key: Date.now(), prefill: loginPrefill(payload.text), ...(sent ? { requestId } : {}), ...(held ? { held: { ...held, ...(sent ? { requestId } : {}) } } : {}) })
          follow.toEnd()
        }
        if (!loginComplete(payload.text)) {
          form()
          return 'held'
        }
        try {
          await sendMessage(id, { text: payload.text, images: [], requestId })
          // A whole login the Cofre took: its receipts say so, and a line under them can still send it as she wrote it.
          if (held) setLogin({ key: Date.now(), prefill: {}, saved: true, held: { ...held, requestId } })
          return 'private'
        } catch (e) {
          // A fixed sentence chosen by the server's status, never its text: that could repeat what she typed.
          composer.current?.say(t(NOT_SAVED[saveProblem((e as { status?: number } | null)?.status, (e as { name?: string } | null)?.name)]))
          form(true)
          return 'held'
        }
      }
      return undefined
    },
    [id, follow, saying],
  )
  const asideFromCard = useCallback((text: string) => aside({ text, images: [], files: [] }, false), [aside])

  const post = useCallback(
    async (payload: Outgoing, spoken: boolean) => {
      if (!id) return false
      if (await aside(payload, spoken)) return true
      saying()
      if (payload.codeLookupWait) {
        const s = getState()
        const offered = s.codes[id]
        const box = scroller.current?.getBoundingClientRect()
        const card = scroller.current?.querySelector('[data-code-once]') as HTMLElement | null
        const rect = card?.getBoundingClientRect()
        const visible = box && rect && rect.top < box.bottom && rect.bottom > box.top && rect.height > 0
        if (!visible || !offered?.canLookOnce || offered.id !== payload.codeLookupWait || card?.dataset.codeOnce !== offered.id ||
          s.approvals.some(a => a.conversationId === id) || s.asks.some(a => a.conversationId === id && pendingNow(a)) || pendingHandoff(s, id)) {
          composer.current?.say(t('chat.codigoSolicitudCambio'))
          follow.toEnd()
          return false
        }
        try {
          await lookForCodeOnce(id, offered.id, 'reply')
          void haptic('success')
          return true
        } catch (e) {
          composer.current?.say(failedWords(e, 'chat.codigoSolicitudCambio'))
          return false
        }
      }
      follow.toEnd()
      void haptic('light')
      const requestId = crypto.randomUUID()
      if (spoken && selected && !document.hidden && getState().settings?.voiceAutoSpeak === true) spokenTo.set(id, requestId)
      const disarm = () => { if (spokenTo.get(id) === requestId) spokenTo.delete(id) }
      // Written while the link is not confirmed (api/link.ts): its bubble says «Enviando…» while it waits for the link
      // and the fresh picture, then it goes once; not if a question that takes only its buttons came meanwhile, nor if
      // anything she had not seen is in front by then (heldHow). Its words wait in the field's draft meanwhile, so
      // closing the app does not lose them (they leave once it went).
      const how = heldHow(id, !liveNow.current)
      if (how.hold) keepUnsent(id, !!conversation?.incognito, payload.text, id, requestId)
      const ok = await sendMessage(id, { ...payload, requestId }, undefined, how)
      if (!ok) {
        disarm()
        const failed = getState().messages[id]?.find((m) => m.failed && m.requestId === requestId)
        if (failed?.refused) {
          // The Mac refused these words: a question here takes only its buttons, and this screen did not know yet.
          // The bubble leaves, nothing of it is kept for another try, and the question is fetched so its buttons
          // are what she sees.
          dropLocal(id, failed.id)
          releaseUnsent(id, payload.text, requestId)
          void loadAsks()
          composer.current?.say(t('choiceCard.respuestaPrivada'))
        } else if (failed?.outdated && scopeNow.current === id && composer.current?.free()) {
          // Held for the link, it met something she had not seen (api/held.ts): it did not go. The bubble leaves, and
          // her words and attachments go back to the field, to send again with that before her. The draft keeps them
          // meanwhile (not released: a relaunch must not lose them).
          dropLocal(id, failed.id)
          composer.current?.say(t('chat.llegoAlgo'))
          return false
        } else if (failed?.fileRefusal) {
          // The Mac did not take one of the documents: trying again would end the same way. Its sentence is said,
          // the bubble leaves, and her words and attachments go back to the field so she can take that one out.
          dropLocal(id, failed.id)
          composer.current?.say(failed.fileRefusal)
          return false
        } else if (failed) {
          // The bubble says it did not go; what it carried is kept on this screen for «Reintentar». So for one held
          // that met something new when the field cannot take her words back (she wrote on meanwhile, another came
          // back first, she is elsewhere now): nothing she wrote is lost. The line only where she wrote them.
          if (failed.outdated && scopeNow.current === id) composer.current?.say(t('chat.llegoAlgo'))
          rememberUnsent(failed.id, { text: payload.text, images: payload.images.map(({ mime, data }) => ({ mime, data })), files: payload.files, refs: payload.refs })
          // And her words wait in the field's draft too, so a relaunch before she retries does not lose them.
          keepUnsent(id, !!conversation?.incognito, payload.text, id, requestId)
        } else if ((how.hold || how.patient) && !getState().messages[id]?.some((m) => m.requestId === requestId)) {
          // Held for the link (or waiting for it after a try that did not get there), and its conversation is gone by
          // the time the link is back (deleted on the Mac meanwhile: the store let go of it, and of the bubble): no
          // bubble is left to say it did not go. Where the field is still the one she wrote in, her words go back to it
          // with one line.
          if (scopeNow.current === id && composer.current?.free()) {
            composer.current.say(t('chat.noSeEnvio'))
            return false
          }
        }
      }
      return true
    },
    [id, conversation?.incognito, follow, heldHow, selected, spokenTo, aside, saying],
  )

  /**
   * «Enviar tal cual»: the message that opened the private form, or that the Cofre took whole, goes as she wrote it,
   * as any message does (her bubble, the queue while Faro works, «Reintentar»). Once: the form leaves before it goes.
   * A Mac that does not take it that way (one that still reads it as a password) gets the form back, with her words
   * held again and without this way, and the field says it did not go.
   */
  const asWritten = useCallback(async () => {
    const was = loginNow.current
    // Words that read as a password are never held for the link: they go only on a confirmed one (api/link.ts).
    if (!id || !was?.held || !liveNow.current) return
    loginNow.current = null
    setLogin(null)
    const { payload, spoken, requestId = crypto.randomUUID() } = was.held
    follow.toEnd()
    void haptic('light')
    if (spoken && selected && !document.hidden && getState().settings?.voiceAutoSpeak === true) spokenTo.set(id, requestId)
    if (await sendMessage(id, { ...payload, plain: true, requestId })) return
    if (spokenTo.get(id) === requestId) spokenTo.delete(id)
    const failed = getState().messages[id]?.find((m) => m.failed && m.plain && m.content === payload.text && !unsentPayload(m.id))
    if (failed?.refused) {
      dropLocal(id, failed.id)
      // A question here may take only its buttons now: its card is fetched so they are what she sees.
      void loadAsks()
      // Back only where it was opened: in another conversation it would save to another agent.
      if (shownId.current !== id) return
      if (!was.saved) setLogin({ ...was, key: Date.now(), held: undefined })
      composer.current?.say(t('chat.talCualNoSalio'))
    } else if (failed) {
      // The bubble says it did not go; what it carried waits on this screen for «Reintentar» (never in the draft).
      rememberUnsent(failed.id, { text: payload.text, images: payload.images.map(({ mime, data }) => ({ mime, data })), files: payload.files, refs: payload.refs })
    }
  }, [id, follow, selected, spokenTo])

  // The tray (chat/Tray.tsx): what she points to goes to the field as chips, or leaves at once as her message.
  const sendNow = useRef(post)
  sendNow.current = post

  const tray = useMemo<TrayActions>(
    () => ({
      ask: (pointed) => composer.current?.point(pointed),
      send: (text, refs) => void sendNow.current({ text, images: [], files: [], refs }, false),
    }),
    [],
  )

  /** «Detener»: this conversation's turn, and nothing else. */
  const stopping = useStore((s) => isStopping(s, id))
  const stop = useCallback(() => {
    if (!id || isStopping(getState(), id)) return
    void haptic('medium')
    spokenTo.delete(id)
    stopSpeaking()
    stopTurn(id).catch((e) => shownId.current === id && composer.current?.say(failedWords(e, 'chat.noPudeDetenerlo')))
  }, [id, spokenTo])

  /** «Reintentar» under a turn that broke. */
  const retry = useCallback((conversationId?: string) => {
    const target = conversationId ?? id
    if (!target) return
    void api()
      .post(`/api/conversations/${target}/retry`)
      .catch((e) => composer.current?.say(failedWords(e, 'chat.noPudeReintentar')))
  }, [id])

  const creating = useRef(false)
  const startNew = useCallback(async (incognito = false) => {
    setSheet(false)
    // A new conversation is made on the Mac: only on a link that is confirmed (api/link.ts).
    if (!agent || creating.current || !liveNow.current) return
    // A page not yet written on is already new: no second empty one is made (an ordinary one, asked for again; an
    // incognito one is always its own page, marked before a word is written on it; «Faro» is never the new one).
    const list = id ? getState().messages[id] : undefined
    if (!incognito && !inTask && !conversation?.incognito && !conversation?.main && id && list && !list.some((m) => !m.hidden) && !(id in getState().running)) return composer.current?.focus()
    creating.current = true
    const mine = ++attempt.current
    const { clientEpoch } = getState()
    const deviceId = platform === 'mobile' ? chatDevice(getState().me) : undefined
    const stillCreating = () => mine === attempt.current && getState().clientEpoch === clientEpoch && (!deviceId || deviceId === chatDevice(getState().me))
    try {
      let c = await api().post<Conversation>(`/api/agents/${agent.id}/conversations`)
      if (getState().clientEpoch !== clientEpoch) return
      if (incognito) {
        // Marked on the server before it is shown: if that fails there is no page, never an ordinary one in its place.
        c = await api().put<Conversation>(`/api/conversations/${c.id}/incognito`, { on: true })
        if (!c.incognito) throw new Error(t('chat.noPudeAbrirla'))
      }
      if (!stillCreating()) return
      asked.current = { id: c.id }
      setTrail([])
      setConversation(c)
      rememberChat(deviceId, agent.id, c)
      await loadMessages(c.id)
    } catch (e) {
      if (stillCreating()) composer.current?.say(failedWords(e, 'chat.noPudeAbrirla'))
    } finally {
      creating.current = false
    }
  }, [agent, id, inTask, conversation?.incognito, conversation?.main])

  // The Mac's menu: «Nueva conversación» and «Detener» act on what is on screen.
  const menu = useRef({ startNew, stop })
  menu.current = { startNew, stop }
  useEffect(() => {
    const onNew = (e: Event) => void menu.current.startNew((e as CustomEvent<{ incognito?: boolean } | undefined>).detail?.incognito === true)
    const onStop = () => menu.current.stop()
    const onSessions = () => setSheet(true)
    window.addEventListener('faro:new-conversation', onNew)
    window.addEventListener('faro:stop', onStop)
    window.addEventListener('faro:sessions', onSessions)
    return () => {
      window.removeEventListener('faro:new-conversation', onNew)
      window.removeEventListener('faro:stop', onStop)
      window.removeEventListener('faro:sessions', onSessions)
    }
  }, [])

  // She spoke: when the answer is whole, it is read back to her only if she switched that on (Ajustes › Cómo trabajo).
  const wasRunning = useRef<{ id?: string; running: boolean }>({ id, running: false })
  useEffect(() => {
    const prev = wasRunning.current
    const request = id && spokenTo.get(id)
    if (prev.id === id && prev.running && !running && id && request && selected && !document.hidden) {
      const state = getState()
      const reading = spokenReply(state.messages[id] ?? [], id, request)
      if (reading !== 'waiting' && spokenTo.delete(id) && getState().settings?.voiceAutoSpeak === true) {
        if (reading && !state.errors[id]) void speak(reading.answer, reading.answerIds[0] ?? request, id).catch(() => undefined)
      }
    }
    wasRunning.current = { id, running }
  }, [running, id, selected, spokenTo])

  // Her list is read ahead once the conversation settles (and after each turn, which may name it), so the name at the
  // top opens it whole, at once, even over the iPhone's network.
  const sheetAgent = agent?.id
  useEffect(() => {
    if (!live || running || !sheetAgent) return
    const ahead = window.setTimeout(() => readSheetAhead({ id: sheetAgent }), 450)
    return () => window.clearTimeout(ahead)
  }, [sheetAgent, live, running, id, version])

  // La conversación que está mirando no le manda avisos de sí misma («Tu respuesta está lista»).
  useEffect(() => (id && agent ? showingConversation(agent.id, id) : undefined), [agent?.id, id])
  useSeen(id, active && atItsEnd)
  const writing = useWriting(loaded ? id : undefined, active)

  // What the thread draws of it: never her words, only whether they can go as she wrote them.
  const loginView = useMemo(() => login && { key: login.key, prefill: login.prefill, requestId: login.requestId, asWritten: !!login.held, saved: login.saved }, [login])

  // Its name at the top: her main agent's conversations by their own name («Faro», «TikTok»); another agent's after
  // the agent's («Ana · Viaje»). An ephemeral one says so; a new one, until Faro names it, says it is new.
  const agentName = agent?.name ?? 'Faro'
  const ownName = conversation ? nameOf(conversation, agentName) : ''
  const byName = agent?.role === 'main' || !conversation
  const title = byName ? ownName || agentName : agentName
  const after = byName ? '' : ownName
  const back = trail.at(-1)
  const backTo = back && (back.conversation.id === id ? t('chat.dondeEstabas') : nameOf(back.conversation, agents.find((a) => a.id === back.agentId)?.name ?? agentName))
  return (
    <FollowContext.Provider value={follow}>
      {/* An article she opens from a card is read here (chat/Reader.tsx): beside the chat on a wide window, over it on a narrow one. */}
      <TrayContext.Provider value={tray}>
        <ReaderHost scope={chatEl} reset={id} foot={<Tray inReader />}>
          <div ref={chatEl} className="chat" data-stopping={stopping || undefined}>
            <SkyBirds variant="chat" />
            {/* The current conversation goes up in the app's one bar while Faro is the place in front
                (ui/TopSlots.tsx): the thread starts right under it. The model has its one place, by the field she
                writes in (chat/ThinkWith.tsx). */}
            <TopSlot where="context" shown={selected}>
              <button ref={who} type="button" className="who" aria-haspopup="dialog" aria-expanded={sheet} aria-label={`${title}${after ? ` · ${after}` : ''}. ${t('chat.conversaciones')}`} onPointerDown={() => !sheet && readSheetAhead(agent)} onClick={() => { void haptic('soft'); setSheet(!sheet) }}>
                <span className="who-brand" aria-hidden="true"><PlaceArt place="faro" size={24} /></span>
                <b>{title}</b>
                {after && <span className="who-title">· {after}</span>}
                <Icon name="down" size={14} />
              </button>
            </TopSlot>
            <TopSlot where="tools" shown={selected}>
              {id && guestDesktop && <GuestDesktopButton key={id} conversation={id} connected={live} />}
            </TopSlot>
            <div className="chat-top">
              {(back || inTask) && <div className="way">
                <button type="button" aria-label={backTo && t('chat.volverA', { name: backTo })} onClick={back ? goBack : returnFromTask}>
                  <Icon name="back" size={15} />
                  <span>{backTo ?? t('chat.vivoVolverAlChat')}</span>
                </button>
                {inTask && (
                  <span className="way-here" role="status">
                    <Icon name="clock" size={14} />
                    {t('chat.sesionTarea')}
                    {live && taskState !== 'idle' && <> · {t(taskState === 'turn' ? 'chat.sesionTeToca' : 'chat.sesionActiva')}</>}
                  </span>
                )}
              </div>}
              {agent && <Elsewhere shown={others} onGo={(c) => void open(c.agentId || agent.id, c.id, { shown: c, aside: true })} />}
              <HeldControlBar currentConversationId={id} shownHere={cardsHere} />
            </div>

            <div className="thread-wrap">
              <div
                ref={scroller}
                className="thread"
                tabIndex={0}
                role="region"
                aria-label={t('chat.conversacionCon', { name: agentName })}
                onScroll={onScroll}
                onWheel={herInput}
                onTouchMove={herInput}
                onPointerDown={(e) => e.target === e.currentTarget && herInput()}
                onKeyDown={(e) => ['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(e.key) && herInput()}
              >
                {problem ? (
                  <div className="chat-empty">
                    {/* La frase es de Faro; el motivo, tal cual lo dijo el servidor, va debajo y en pequeño. */}
                    <p className="chat-problem" role="alert">
                      {t('chat.noPudeAbrirla')}
                    </p>
                    {problem !== t('chat.noPudeAbrirla') && <p className="chat-why selectable">{problem}</p>}
                    <button type="button" className="btn" onClick={() => agent && void open(agent.id, asked.current.id, asked.current.how)}>
                      {t('ui.reintentar')}
                    </button>
                  </div>
                ) : !id || !(loaded || past) || (onWay && !moment) ? null : empty && inTask ? (
                  <div className="chat-empty rise-in">
                    <Icon name="clock" size={24} />
                    <p>{t('chat.sinResultadoTarea')}</p>
                  </div>
                ) : empty ? (
                  <Beginnings name={name} incognito={!!conversation?.incognito} onIdea={(words) => { void haptic('soft'); composer.current?.fill(words) }} />
                ) : (
                  <div ref={content} className="thread-in">
                    {before && live && <Edge scroller={scroller} from={firstId} onNear={readEarlier} />}
                    <ActivityAnnouncements key={id} visible={active}>
                      <AsideContext.Provider value={asideFromCard}>
                        <Thread conversationId={id} agentId={conversation?.agentId || agent?.id || ''} login={loginView} onLoginClose={() => setLogin(null)} onLoginAsWritten={() => void asWritten()} onRetry={retry} onRetryBubble={retryBubble} />
                      </AsideContext.Provider>
                    </ActivityAnnouncements>
                    {past && !past.end && live && <Edge scroller={scroller} from={past.rows.at(-1)?.id} onNear={readLater} />}
                  </div>
                )}
                <div ref={tail} className="thread-tail" aria-hidden="true" />
              </div>
              {!atEnd && !empty && (
                <button type="button" className="round to-end" aria-label={t('chat.irAlFinal')} title={t('chat.irAlFinal')} onClick={() => { void haptic('soft'); past ? leaveMoment(id) : follow.toEnd(true) }}>
                  {/* Drawn, as every control over a piece or a slide is (art/controls.ts), not a stock chevron. */}
                  <ControlArt name="down" />
                </button>
              )}
            </div>

            <Composer ref={composer} viewKey={id} olderDraft={conversation?.main && agent ? `trunk:${agent.id}` : undefined} conversationId={loaded ? id : undefined} incognito={!!conversation?.incognito} agentName={agentName} running={running} stopping={stopping} locked={locked} selected={selected} reconnecting={!live} saveCodes={saveCodes} onSend={post} onStop={stop} onVoiceStart={() => spokenTo.clear()} onWriting={writing} tray={<>
              <Needs scroller={scroller} namedAbove={namedAbove} />
              <Tray />
            </>} />

            {sheet && agent && (
              <Sessions
                agent={agent}
                current={id}
                onOpen={(c, found) => {
                  void haptic('selection')
                  void open(c.agentId || agent.id, c.id, { shown: c, ...(found ? { ...found, aside: true } : {}) })
                }}
                onNew={() => {
                  void haptic('selection')
                  void startNew()
                }}
                onNewIncognito={() => {
                  void haptic('selection')
                  void startNew(true)
                }}
                onDeleted={(gone) => {
                  void haptic('medium')
                  setTrail((way) => without(way, gone))
                  if (gone === id) {
                    if (inTask) returnFromTask()
                    else void open(agent.id)
                  }
                }}
                onClose={closeSheet}
              />
            )}
          </div>
        </ReaderHost>
      </TrayContext.Provider>
    </FollowContext.Provider>
  )
}
