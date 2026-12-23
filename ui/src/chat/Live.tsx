import { ChatIcon } from '../ui/ChatIcon.tsx'
import { listenSeen, unlistenSeen, unseen } from '../api/front.ts'
import { createPortal } from 'react-dom'
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode, type RefObject } from 'react'
import type { LiveCursor } from '../../../shared/live-cursor.ts'
import { fieldFor, heldWhy, onTextField, pointOn, zoomOffset, SENTINEL, typedDiff } from '../api/browser-control.ts'
import { keyboardHeight, onKeyboard, revealFocused } from '../api/keyboard.ts'
import { useLink, type Link } from '../api/link.ts'
import { browserPreview, closedByPage, refusedPage } from '../api/live-preview.ts'
import { haptic, mobileLayout } from '../api/platform.ts'
import { watching } from '../api/screen-on.ts'
import { api, getState, useStore } from '../api/store.ts'
import { visible } from '../components/approval-words.ts'
import { computerSrc, FrameFence, liveStages, liveStagesWait, livePlace, liveRoom, liveSite, lowersKeyboard, NativeSession, ownSentence, pageMoved, RemoteInput, resetKeys, returnBrowser, stageFloor, takeBrowser, turnFloor, viewportSize, type FenceFrame, type InputScope, type LiveStages, type LiveSurface, type NativeEvent, type NativeView, type RemoteEvent, type TurnFloor } from '../components/chat/live.ts'
import { closeUp, follow, shotTransform, WHOLE } from '../components/chat/live-camera.ts'
import { stillNow } from '../components/explore/motion.ts'
import { holdInertOutside, topModal } from '../components/inert.ts'
import { siteLabel } from '../components/site.ts'
import { t } from '../i18n/index.ts'
import { FollowContext } from './follow.ts'
import { useLasting, useNow } from './hooks.ts'
import { SiteName, windowGone, WindowMark, windowTaken } from './Window.tsx'
import '../styles/live.css'

/*
 * What Faro is doing in its browser or on the Mac, seen from the conversation — and the same picture as something
 * she can touch. The Mac can also show that same window directly when she explicitly opens it from a held view.
 *
 *  - Under the line of the turn that is running (`LiveView`): a window as wide as the column that opens by itself, with
 *    its picture in it, from the first step in which Faro uses its browser or an app. Its bar says whose page it is and
 *    ends in «Tomar el control». Taking it turns that window, in place, into a stage; «Devolver el control» lets Faro go
 *    on from where she left the page. The picture is followed close, so that it can be read (`useClose`). When Faro
 *    shows how it left something, that window is what becomes the picture (chat/Window.tsx); and when it goes on in it
 *    after that, it opens again over that picture.
 *  - Inside «Te toca» (chat/Handoff.tsx): the same stage, when Faro asked for her hand.
 *  - A stage (`BrowserStage`, `MacStage`): while she holds the window, her taps, typing and scrolling go to it over
 *    the live channel, within the rules of components/chat/live.ts (who holds it, which picture she touched). While
 *    she does not, it only shows. Frames are asked for only while the picture is on screen and this app is in front.
 *
 * Nothing she types here is kept: the field the keyboard writes into is hidden, holds one space, and is emptied
 * before what she typed is sent — it is never React state, a draft, a log line or a bubble. The site named over
 * a picture is the host of the window's own address, never the page's title or words: it is written on the top edge,
 * outside the image (a page cannot paint over it), its own domain in strong ink and never cut on the right.
 */

// ── Seeing ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The element is in view and the app in front: the only time a live picture is worth asking for. `told`: the box it
 * is in already knows (chat/Live.tsx LiveView watches once for the surfaces in it).
 */
function useOnScreen(ref: RefObject<Element | null>, told?: boolean): boolean {
  const [seen, setSeen] = useState(false)
  const [front, setFront] = useState(() => !unseen())
  const asked = told === undefined
  useEffect(() => {
    if (!asked) return
    const el = ref.current
    const io = el && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => setSeen(entries.some((e) => e.isIntersecting))) : undefined
    if (el && io) io.observe(el)
    else setSeen(true)
    const onVisibility = () => setFront(!unseen())
    listenSeen(onVisibility)
    return () => {
      io?.disconnect()
      unlistenSeen(onVisibility)
    }
  }, [ref, asked])
  return told ?? (seen && front)
}

/**
 * This view's own subscription to the window's frames (one owner: api/live-watch.ts adds them up, so closing one
 * view never stops another's). `drive` changes it in place — never an «off» in between, which would restart the
 * capture and lose the page's size.
 */
function tryApi() {
  try {
    return api()
  } catch {
    return undefined
  }
}

function useBrowserWatch(sessionKey: string, on: boolean, drive: boolean): (again?: boolean) => void {
  const clientEpoch = useStore((s) => s.clientEpoch)
  const owner = useRef('')
  if (!owner.current) owner.current = crypto.randomUUID()
  const latest = useRef({ on, drive })
  latest.current = { on, drive }
  const say = useCallback((again = false) => {
    tryApi()?.watch(sessionKey, latest.current.on && !unseen(), latest.current.drive, false, owner.current, again)
  }, [sessionKey, clientEpoch])
  useEffect(() => {
    const client = tryApi()
    if (!client) return
    const id = owner.current
    return () => client.watch(sessionKey, false, false, false, id)
  }, [sessionKey, clientEpoch])
  useEffect(() => say(), [say, on, drive])
  return say
}

const PREVIEW = {
  opening: 'chat.vivoAbriendo',
  loading: 'chat.vivoCargando',
  withheld: 'chat.vivoTarjeta',
  offline: 'chat.vivoSinConexion',
  unavailable: 'chat.vivoNoDisponible',
  error: 'chat.vivoError',
  private: 'chat.vivoPrivada',
  delayed: 'chat.vivoTarda',
} as const

/** Where the picture stands: a wait that always ends in words, even if the Mac never sends a frame. `on`: it is being asked for (the wait counts from then). */
function usePreview(sessionKey: string, received: number | undefined, on: boolean) {
  const online = useStore((s) => s.conn === 'online')
  const connected = useStore((s) => s.browser.connected)
  const stream = useStore((s) => s.browserStreams[sessionKey])
  const [started, setStarted] = useState(() => Date.now())
  const now = useNow(true)
  const restart = useCallback(() => setStarted(Date.now()), [])
  useEffect(() => {
    restart()
    listenSeen(restart)
    return () => unlistenSeen(restart)
  }, [sessionKey, online, connected, on, restart])
  const state = browserPreview({ online, connected, received, stream, started, now: Math.max(now, started) })
  const words = state === 'ready' ? '' : t(state === 'error' && stream?.code === 'input_unavailable' ? 'chat.vivoSinEntrada' : state === 'withheld' && refusedPage(stream) ? 'chat.vivoPaginaPrivada' : state === 'unavailable' && closedByPage(stream) ? 'chat.vivoPaginaCerrada' : PREVIEW[state])
  return { state, ready: state === 'ready', words, online, restart }
}

/**
 * Where Faro's own pointer is, drawn over the picture (never part of the page): an arrow in ink filled with its light,
 * its tip on the point, and round it a little more of that light, which opens where it presses. As large however close
 * the picture is seen (`k`).
 */
function Hand({ at, k }: { at: LiveCursor | undefined; k: number }) {
  // The last press it made: its light opens once, also when the next picture already shows the hand lifted.
  const [press, setPress] = useState(0)
  if (at?.pressed && at.sequence !== press) setPress(at.sequence)
  if (!at) return null
  return (
    <span className="live-hand" aria-hidden="true" style={{ transform: `translate(${at.x * 100}%, ${at.y * 100}%)` }}>
      <span style={{ transform: `scale(${(1 / k).toFixed(4)})` }}>
        <i className="live-hand-light" />
        {press > 0 && <i key={press} className="live-hand-press" />}
        <svg viewBox="0 0 18 23" width="18" height="23">
          <path d="M2 1.5 L2 18.5 L6.3 14.7 L9.4 21.6 L12.5 20.2 L9.4 13.4 L15 13.4 Z" />
        </svg>
      </span>
    </span>
  )
}

/** How long the picture stays close to Faro's hand after the last thing it did. */
const CLOSE_MS = 5000

/**
 * The picture, followed close while Faro works in it (components/chat/live-camera.ts): where its hand goes, as near as it
 * takes to read it, and all of it again on another page (`where`) or once the hand has rested. She sees it as she likes
 * with a touch (`turn`): close where she touches, or all of it, and then it stays so until she touches again. `page`: how
 * wide the page is in its own pixels. Not while she has it (`on`), nor if she asks for less motion.
 */
function useClose(img: RefObject<HTMLImageElement | null>, hand: LiveCursor | undefined, where: string | undefined, page: number | undefined, on: boolean) {
  const [shot, setShot] = useState(WHOLE)
  const whole = useRef(false)
  const rests = useRef<ReturnType<typeof setTimeout>>(undefined)
  const near = () => (on && !stillNow() ? closeUp(img.current?.offsetWidth ?? 0, page ?? 0) : 1)
  // Another page is seen whole first, until Faro does something in it.
  useEffect(() => setShot(WHOLE), [where, on])
  const does = on ? hand?.sequence : undefined
  useEffect(() => {
    if (does === undefined || !hand || whole.current) return
    clearTimeout(rests.current)
    setShot((shot) => follow(shot, hand, near()))
    rests.current = setTimeout(() => setShot(WHOLE), CLOSE_MS)
  }, [does])
  useEffect(() => () => clearTimeout(rests.current), [])
  const turn = (e: { clientX: number; clientY: number }) => {
    const k = near()
    const r = img.current?.getBoundingClientRect()
    if (k <= 1 || !r?.width || !r.height) return
    clearTimeout(rests.current)
    whole.current = shot !== WHOLE
    setShot(whole.current ? WHOLE : follow(WHOLE, { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }, k))
  }
  return { shot: on ? shot : WHOLE, turn }
}

function nativeEnv(link: () => Link) {
  return {
    client: api(),
    hidden: () => unseen(),
    link,
    onVisibility: (fn: () => void) => {
      listenSeen(fn)
      return () => unlistenSeen(fn)
    },
    now: () => Date.now(),
    setTimeout: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
    clearTimeout: (id: number) => window.clearTimeout(id),
    setInterval: (fn: () => void, ms: number) => window.setInterval(fn, ms),
    clearInterval: (id: number) => window.clearInterval(id),
    newId: () => crypto.randomUUID(),
    words: { failed: t('chat.macNoPude'), busy: t('chat.macDespacio'), long: t('chat.vivoMuyLargo') },
  }
}

/**
 * One window of the Mac while `on`: its frames live in this hook's session, nowhere else. `quiet`: the view shows by
 * itself (under a turn), so a window marked private is not drawn in it. `takeOnOpen` is only for a view the person
 * explicitly opened to take control; ordinary previews never request it.
 */
export function useMacSession(sessionKey: string, on: boolean, quiet: boolean, takeOnOpen = false): { session: NativeSession; view: NativeView } {
  const clientEpoch = useStore((s) => s.clientEpoch)
  // The link as the screen shows it now: the session reads it when she acts (NativeSession.action), not when it was made.
  const shown = useLink()
  const link = useRef(shown)
  link.current = shown
  const session = useMemo(() => new NativeSession(nativeEnv(() => link.current), sessionKey, crypto.randomUUID(), { thumbnail: quiet }), [sessionKey, quiet, clientEpoch])
  useEffect(() => {
    if (!on) return
    session.start()
    if (takeOnOpen) session.takeWhenReady()
    return () => session.stop()
  }, [session, on, takeOnOpen])
  const view = useSyncExternalStore(session.subscribe, session.view)
  return { session, view }
}

/** What to say instead of (or beside) the Mac's picture. */
function macWords(v: NativeView): { warning: string; empty: string } {
  const warning = !v.online ? t('chat.vivoSinConexion') : v.error || (v.status?.locked ? t('chat.macBloqueada') : v.frame && !v.fresh ? t('chat.vivoTarda') : v.waiting ? t('chat.vivoTarda') : '')
  return { warning, empty: warning || (v.privateView ? t('chat.vivoPrivada') : v.status?.available === false ? t('chat.macSinVentana') : t('chat.vivoAbriendo')) }
}

// ── Her hands on the page ─────────────────────────────────────────────────────────────────────────────────

/** Which document the picture on screen really shows (components/chat/live.ts, FrameFence). */
function useFence(frame: FenceFrame | undefined, img: RefObject<HTMLImageElement | null>, controlId: string | undefined) {
  const made = useRef<FrameFence | null>(null)
  if (!made.current) made.current = new FrameFence()
  const fence = made.current
  const [, redraw] = useState(0)
  const isCurrent = () => fence.isCurrent(frame, img.current, controlId)
  const confirm = () => {
    const was = isCurrent()
    if (fence.confirm(frame, img.current) && !was) redraw((n) => n + 1)
  }
  // A new generation may have the very same pixels: a cached <img> gets no second load event.
  useLayoutEffect(confirm, [frame?.viewId, frame?.viewportId, controlId, frame?.received, frame?.data, frame?.mime])
  return { isCurrent, ready: isCurrent(), onLoad: confirm, resize: () => fence.resize(), shown: () => fence.shown(frame, img.current), context: `${frame?.viewId ?? ''}:${controlId ?? ''}` }
}

function useRemoteInput(scope: InputScope, onRefused: (code: 'drag_unavailable' | 'input_unavailable') => void): RemoteInput {
  const clientEpoch = useStore((s) => s.clientEpoch)
  const made = useRef<RemoteInput | null>(null)
  if (!made.current) {
    made.current = new RemoteInput(
      {
        state: getState,
        socketOnline: () => tryApi()?.status === 'online',
        hidden: () => unseen(),
        now: () => Date.now(),
        send: (m) => {
          tryApi()?.send(m)
        },
        later: (fn) => queueMicrotask(fn),
      },
      scope,
    )
  }
  const input = made.current
  input.update(scope)
  const refused = useRef(onRefused)
  refused.current = onRefused
  useEffect(() => {
    const client = tryApi()
    if (!client) return
    input.mount()
    const off = client.on((e) => {
      const code = input.onEvent(e)
      if (code) refused.current(code)
    })
    const offStatus = client.onStatus((s) => input.onStatus(s))
    const onVisibility = () => input.onVisibility()
    listenSeen(onVisibility)
    return () => {
      input.dispose()
      off()
      offStatus()
      unlistenSeen(onVisibility)
    }
  }, [input, clientEpoch])
  return input
}

const PAGE_KEYS = new Set(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'])
/** A paste longer than this is not a password or a code: it is not sent. */
const PASTE_MAX = 8000

/**
 * The keyboard: a hidden field that holds one space. What she types, pastes or lets her phone fill in (a password
 * from her Passwords app, the code iOS offers) goes to the page and the field holds its space again — emptied first,
 * sent after, so the words exist nowhere in this app once they have left.
 */
function useKeys(send: (...e: RemoteEvent[]) => void, onTooLong: () => void) {
  const ref = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const flush = () => {
    const el = ref.current
    if (!el || composing.current) return
    // Only what she types with the field in her hands leaves: what a field that was let go commits afterwards
    // (an IME's pending letters) is dropped with it.
    if (document.activeElement !== el) {
      el.value = SENTINEL
      return
    }
    const { text, back } = typedDiff(el.value)
    el.value = SENTINEL
    try {
      el.setSelectionRange(1, 1)
    } catch {}
    const clean = text.replace(/\n/g, '')
    if (clean.length > PASTE_MAX) return onTooLong()
    for (let i = 0; i < clean.length; i += 2000) send({ t: 'text', text: clean.slice(i, i + 2000) })
    for (let i = 0; i < Math.min(back, 23); i++) send({ t: 'key', key: 'Backspace' })
  }
  const onKeyDown = (e: RKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.key === 'Unidentified') return
    // Backspace is read from the field itself (the space it deletes), so it is never sent twice.
    if (!PAGE_KEYS.has(e.key) || (e.metaKey && e.key !== 'Enter') || e.ctrlKey || e.altKey) return
    e.preventDefault()
    send({ t: 'key', key: e.key, ...(e.shiftKey ? { shift: true } : {}), ...(e.metaKey ? { meta: true } : {}) })
  }
  const props = {
    ref,
    defaultValue: SENTINEL,
    className: 'live-keys',
    'aria-label': t('chat.vivoEscribeAqui'),
    autoCapitalize: 'none',
    autoCorrect: 'off',
    spellCheck: false,
    enterKeyHint: 'go' as const,
    'data-1p-ignore': '',
    'data-lpignore': 'true',
    tabIndex: -1,
    onInput: flush,
    onKeyDown,
    onCompositionStart: () => {
      composing.current = true
    },
    onCompositionEnd: () => {
      composing.current = false
      flush()
    },
  }
  const focus = () => {
    const el = ref.current
    if (!el) return
    el.focus({ preventScroll: true })
    try {
      el.setSelectionRange(1, 1)
    } catch {}
  }
  /** Her hold ended, or the page moved under her: no composition left open, the field empty, the keyboard down. */
  const release = () => resetKeys(ref.current, composing, SENTINEL)
  return { ref, props, focus, release }
}

interface Gesture {
  id: number
  /** The picture that was on screen when her finger came down: what this gesture is about. */
  seen: string | undefined
  x0: number
  y0: number
  lastX: number
  lastY: number
  mode: 'none' | 'pan' | 'hold' | 'drag' | 'zoom'
  /** Where on the page her finger came down: a tap and a long press land there, even if the picture moved meanwhile. */
  p0?: { x: number; y: number }
  timer: number
  pending: { dx: number; dy: number }
  flushAt: number
  samples: { t: number; x: number; y: number }[]
}

/**
 * Her gestures on the picture → input on the page, as fractions of its viewport. On the phone a tap taps, a pan
 * scrolls (and keeps going a moment after a flick), a long press opens the page's menu or, if she then moves, drags.
 * On the Mac a click clicks, a moved press drags, the trackpad scrolls. A press (a tap, the start of a drag, a long
 * press) is sent as made on the picture she was looking at when her finger came down (`shown`, `sendSeen`).
 */
function useGestures(o: { context: string; panZoom?: (dx: number, dy: number) => void; send: (...e: RemoteEvent[]) => void; sendSeen: (seen: string | undefined, ...e: RemoteEvent[]) => void; shown: () => string | undefined; enabled: boolean; capture: boolean; phone: boolean; img: () => HTMLImageElement | null; edit: () => number[][] | undefined; onTextTap: (p: { x: number; y: number }) => void; onTouch: () => void }) {
  const g = useRef<Gesture | null>(null)
  const lastTap = useRef({ t: 0, x: 0, y: 0 })
  const momentum = useRef(0)
  const context = useRef(o.context)
  const opts = useRef(o)
  opts.current = o
  const cancel = () => {
    window.clearTimeout(g.current?.timer)
    cancelAnimationFrame(momentum.current)
    momentum.current = 0
    g.current = null
    lastTap.current = { t: 0, x: 0, y: 0 }
  }
  // Another document, another hold, or input switched off: a gesture begun before does not finish on what came after.
  if (context.current !== o.context || !o.enabled) {
    if (g.current || momentum.current) cancel()
    context.current = o.context
  }
  useEffect(() => cancel, [])

  const at = (clientX: number, clientY: number) => {
    const el = opts.current.img()
    if (!el || !el.naturalWidth) return undefined
    const r = el.getBoundingClientRect()
    return pointOn({ left: r.left, top: r.top, width: r.width, height: r.height }, { width: el.naturalWidth, height: el.naturalHeight }, clientX, clientY)
  }
  /** Screen pixels → the page's own CSS pixels (the picture is drawn smaller or larger than the page). */
  const scale = () => {
    const el = opts.current.img()
    const r = el?.getBoundingClientRect()
    if (!el || !r || !el.naturalWidth) return 1
    const drawn = Math.min(r.width / el.naturalWidth, r.height / el.naturalHeight) * el.naturalWidth
    const pageW = Number(el.dataset.pagew) || el.naturalWidth
    return drawn ? pageW / drawn : 1
  }
  const flushPan = (force = false, s = g.current) => {
    if (!s || (!s.pending.dx && !s.pending.dy)) return
    if (!force && performance.now() - s.flushAt < 33) return
    const p = at(s.lastX, s.lastY) ?? { x: 0.5, y: 0.5 }
    const k = scale()
    opts.current.send({ t: 'wheel', x: p.x, y: p.y, dx: Math.round(s.pending.dx * k), dy: Math.round(s.pending.dy * k) })
    s.pending = { dx: 0, dy: 0 }
    s.flushAt = performance.now()
  }

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    const { enabled, capture, phone, send, shown, onTouch } = opts.current
    onTouch()
    // Her touch ends a flick that was still coasting, whatever comes of the touch: no wheel goes out after it.
    cancelAnimationFrame(momentum.current)
    momentum.current = 0
    if (!enabled) {
      // Hers while she holds it, though not ready this moment (the page taking its size, a picture on its way): the
      // touch stays on the page, instead of moving the conversation under her finger. Nothing of it is sent.
      if (capture) e.preventDefault()
      return
    }
    // Keeps the keyboard up (the hidden field keeps the focus) and the picture from being selected or dragged.
    e.preventDefault()
    // Never turn a second contact into an unintended click on the remote page.
    if (phone && (e.isPrimary === false || g.current)) {
      if (g.current?.mode === 'drag') send({ t: 'cancel' })
      cancel()
      return
    }
    if (!phone && e.button === 2) {
      const p = at(e.clientX, e.clientY)
      if (p) send({ t: 'context', ...p })
      return
    }
    if (e.button !== 0) return
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}
    const s: Gesture = { id: e.pointerId, seen: shown(), x0: e.clientX, y0: e.clientY, lastX: e.clientX, lastY: e.clientY, mode: 'none', p0: at(e.clientX, e.clientY), timer: 0, pending: { dx: 0, dy: 0 }, flushAt: 0, samples: [{ t: performance.now(), x: e.clientX, y: e.clientY }] }
    g.current = s
    if (phone && !opts.current.panZoom)
      s.timer = window.setTimeout(() => {
        if (g.current === s && s.mode === 'none') {
          s.mode = 'hold'
          void haptic('selection')
        }
      }, 450)
  }
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const s = g.current
    if (!s || s.id !== e.pointerId) return
    const { phone, send, sendSeen } = opts.current
    const moved = Math.hypot(e.clientX - s.x0, e.clientY - s.y0)
    if (s.mode === 'none' && moved > (phone ? 8 : 4)) {
      window.clearTimeout(s.timer)
      if (phone) s.mode = opts.current.panZoom ? 'zoom' : 'pan'
      else {
        s.mode = 'drag'
        const p = s.p0 ?? at(s.x0, s.y0)
        if (p) sendSeen(s.seen, { t: 'down', ...p })
      }
    } else if (s.mode === 'hold' && moved > 8) {
      s.mode = 'drag'
      const p = s.p0 ?? at(s.x0, s.y0)
      if (p) sendSeen(s.seen, { t: 'down', ...p })
    }
    if (s.mode === 'zoom') {
      opts.current.panZoom?.(e.clientX - s.lastX, e.clientY - s.lastY)
    } else if (s.mode === 'pan') {
      s.pending.dx += e.clientX - s.lastX
      s.pending.dy += e.clientY - s.lastY
      s.samples.push({ t: performance.now(), x: e.clientX, y: e.clientY })
      if (s.samples.length > 8) s.samples.shift()
      flushPan()
    } else if (s.mode === 'drag') {
      const p = at(e.clientX, e.clientY)
      if (p) send({ t: 'move', ...p })
    }
    s.lastX = e.clientX
    s.lastY = e.clientY
  }
  const end = (e: RPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const s = g.current
    if (!s || s.id !== e.pointerId) return
    const { send, sendSeen, edit, onTextTap } = opts.current
    window.clearTimeout(s.timer)
    g.current = null
    const p = at(e.clientX, e.clientY)
    if (cancelled) {
      if (s.mode === 'drag') send({ t: 'cancel' })
      return
    }
    if (s.mode === 'zoom') return
    if (s.mode === 'drag') return send({ t: 'up', ...(p ?? at(s.lastX, s.lastY) ?? { x: 0.5, y: 0.5 }) })
    if (s.mode === 'pan') {
      // What was left of the pan goes first (the gesture itself is already over).
      flushPan(true, s)
      // A flick keeps scrolling a moment, slowing down, as on the phone itself.
      const recent = s.samples.filter((x) => performance.now() - x.t < 90)
      if (recent.length < 2) return
      const a = recent[0]!
      const b = recent[recent.length - 1]!
      const dt = Math.max(16, b.t - a.t)
      let vx = (b.x - a.x) / dt
      let vy = (b.y - a.y) / dt
      if (Math.hypot(vx, vy) <= 0.35) return
      const anchor = at(s.lastX, s.lastY) ?? { x: 0.5, y: 0.5 }
      const k = scale()
      const began = context.current
      let last = performance.now()
      let sent = 0
      const step = () => {
        if (context.current !== began || !opts.current.enabled) return
        const now = performance.now()
        if (now - last >= 33) {
          const dt2 = now - last
          last = now
          opts.current.send({ t: 'wheel', ...anchor, dx: Math.round(vx * dt2 * k), dy: Math.round(vy * dt2 * k) })
          vx *= 0.86
          vy *= 0.86
          sent++
        }
        if (Math.hypot(vx, vy) > 0.05 && sent < 24) momentum.current = requestAnimationFrame(step)
      }
      momentum.current = requestAnimationFrame(step)
      return
    }
    // A tap or a long press lands where her finger came down on the page, wherever the picture is when it lifts.
    const here = s.p0 ?? p
    if (!here) return
    if (s.mode === 'hold') return sendSeen(s.seen, { t: 'context', ...here })
    // A tap; two quick ones in one place are a double tap (a word selected, a map zoomed).
    const now = performance.now()
    const double = now - lastTap.current.t < 320 && Math.hypot(e.clientX - lastTap.current.x, e.clientY - lastTap.current.y) < 24
    lastTap.current = double ? { t: 0, x: 0, y: 0 } : { t: now, x: e.clientX, y: e.clientY }
    sendSeen(s.seen, double ? { t: 'tap', ...here, n: 2 } : { t: 'tap', ...here })
    // On a text field the keyboard comes up at once (iOS raises it only inside the tap itself).
    if (onTextField(edit(), here)) onTextTap(here)
  }
  /** The trackpad or the wheel (the Mac): the page scrolls the way it says. */
  const wheel = (e: WheelEvent) => {
    const p = at(e.clientX, e.clientY)
    if (!p) return
    const k = scale() * (e.deltaMode === 1 ? 16 : 1)
    opts.current.send({ t: 'wheel', ...p, dx: Math.round(-e.deltaX * k), dy: Math.round(-e.deltaY * k) })
  }
  return {
    wheel,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (e: RPointerEvent<HTMLDivElement>) => end(e, false),
      onPointerCancel: (e: RPointerEvent<HTMLDivElement>) => end(e, true),
      onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
    },
  }
}

/** Her wheel over a picture she drives belongs to that page, not to the conversation behind it. */
function useWheel(el: RefObject<HTMLElement | null>, on: boolean, act: (e: WheelEvent) => void) {
  const latest = useRef(act)
  latest.current = act
  useEffect(() => {
    const node = el.current
    if (!node || !on) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      latest.current(e)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [el, on])
}

/**
 * While she types into a live picture on the phone, the conversation does not chase its own end: the keyboard takes
 * the foot of the thread, and following the end would carry the page she is typing in out of sight above. The thread
 * stays where the picture is (the keyboard module brings the spot she tapped into the room that is left) and goes
 * back to its end when the keyboard goes down.
 */
function useTypingHolds(typing: boolean) {
  const follow = useContext(FollowContext)
  useEffect(() => {
    if (!typing || !mobileLayout || !follow) return
    follow.letGo()
    return () => follow.toEnd(true)
  }, [typing, follow])
}

/**
 * The thread's room for a page she drives on the phone, as the style that sizes it (styles/live.css `.fill`):
 * measured on the thread itself, and left alone while the keyboard is up or on its way (components/chat/live.ts
 * liveRoom). Measured from the start, on the phone (there is one thread on screen), so the page is told one size
 * when she takes it, not two.
 */
export function useLiveRoom(box: RefObject<HTMLElement | null>, on: boolean): CSSProperties | undefined {
  const [room, setRoom] = useState(() => (mobileLayout ? liveRoom(undefined, document.querySelector('.thread-wrap')?.clientHeight ?? 0, { height: keyboardHeight(), moving: false }) : undefined))
  useLayoutEffect(() => {
    const wrap = mobileLayout ? box.current?.closest('.thread-wrap') : null
    if (!wrap || !on) return
    let until = 0
    let timer = 0
    const measure = () => setRoom((prev) => liveRoom(prev, wrap.clientHeight, { height: keyboardHeight(), moving: Date.now() < until }))
    const off = onKeyboard(({ ms }) => {
      until = Date.now() + ms + 60
      window.clearTimeout(timer)
      timer = window.setTimeout(measure, ms + 80)
    })
    const ro = new ResizeObserver(measure)
    ro.observe(wrap)
    measure()
    return () => {
      off()
      ro.disconnect()
      window.clearTimeout(timer)
    }
  }, [box, on])
  return !on || room === undefined ? undefined : ({ '--live-room': `${room}px` } as CSSProperties)
}

/** Promote the existing handoff, including its site and return button, without replacing the input surface. */
function useExpandedBrowser(box: RefObject<HTMLDivElement | null>, available: boolean, controlId: string | undefined, conversationId: string) {
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!expanded) return
    const panel = box.current?.closest<HTMLElement>('.live-turn, .ask.handoff')
    if (!available || !panel?.showPopover) {
      setExpanded(false)
      return
    }
    const role = panel.getAttribute('role')
    panel.setAttribute('popover', 'manual')
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-modal', 'true')
    panel.setAttribute('data-modal', '')
    const opener = trigger.current
    panel.showPopover()
    const release = holdInertOutside(panel)
    // Tapping a button in iOS WebKit need not focus it. Place VoiceOver and hardware keys inside the dialog.
    opener?.focus({ preventScroll: true })
    const close = () => setExpanded(false)
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && topModal(panel)) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }
    const left = () => { if (unseen()) close() }
    window.addEventListener('keydown', key, true)
    listenSeen(left)
    return () => {
      unlistenSeen(left)
      window.removeEventListener('keydown', key, true)
      release()
      if (panel.isConnected && panel.matches(':popover-open')) panel.hidePopover()
      panel.removeAttribute('popover')
      panel.removeAttribute('data-modal')
      panel.removeAttribute('aria-modal')
      if (role) panel.setAttribute('role', role)
      else panel.removeAttribute('role')
      // WebKit temporarily hides the panel while removing it from the top layer.
      // Let the inline layout return before focusing the control that opened it.
      requestAnimationFrame(() => {
        if (!unseen() && opener?.isConnected && !opener.closest('[inert]') && !panel.matches(':popover-open')) {
          opener.focus({ preventScroll: true })
        }
      })
    }
  }, [box, expanded, available])
  useEffect(() => () => setExpanded(false), [controlId, conversationId])
  return { expanded, trigger, toggle: () => setExpanded(value => !value) }
}

export interface StageHandle {
  /** Drops whatever of hers was still on its way (before the window is given back). */
  cancel: () => void
}

/**
 * What a stage is told by the turn's box it is in (LiveView): that it is one (`turn`: a window of its own, with `act` at
 * the end of its bar), whether the box is on screen, that it waits out of sight (`rest`: made ready, or resting, while
 * the other surface is shown), the height it keeps (`least`), each picture it draws, and whether it has words to say in
 * the place of one.
 */
interface InTurn {
  turn?: boolean
  act?: ReactNode
  onScreen?: boolean
  rest?: boolean
  least?: number
  onPicture?: (img: HTMLImageElement) => void
  onTells?: (tells: boolean) => void
}

/** A page still on its way is said to be only when it takes longer than this: most are there before it could be read. */
const LOADS_MS = 800
/** What is said in the place of a picture is said once it has lasted this long; a window not there yet, after longer. */
const TELLS_MS = 400
const MISSING_MS = 3000

/**
 * The agent's page in the conversation: only seen while Faro drives it (with Faro's pointer over it), hers to use
 * while she holds its window. `controlId` is the hold the view was drawn with; `busy` while the window is being taken
 * or given back.
 */
export function BrowserStage({ conversationId, controlId, busy, handle, turn = false, act, onScreen, rest = false, least, onPicture, onTells }: { conversationId: string; controlId: string | undefined; busy: boolean; handle: RefObject<StageHandle | null> } & InTurn) {
  const phone = mobileLayout
  const box = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const seen = useOnScreen(box, onScreen)
  const held = useStore((s) => !!heldWhy(s.control, conversationId))
  const online = useStore((s) => s.conn === 'online')
  const canExpand = held && online && typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'
  const space = useExpandedBrowser(box, canExpand, controlId, conversationId)
  const focus = useStore((s) => s.focus[conversationId])
  const rewatch = useBrowserWatch(conversationId, seen, held)
  const incoming = useStore((s) => s.frames[conversationId])
  const preview = usePreview(conversationId, incoming?.received, seen)
  // A page that has not drawn yet keeps the last good picture, with words; so does a picture that is late while she
  // only watches. One she drives is never left on screen once it is old.
  const frame = preview.ready || preview.state === 'loading' || (preview.state === 'delayed' && !held) ? incoming : undefined
  const fence = useFence(frame, img, controlId)
  const [note, setNote] = useState<'' | 'drag_unavailable' | 'input_unavailable' | 'long' | 'paste' | 'moved' | 'window'>('')
  const [typing, setTyping] = useState(false)
  useTypingHolds(typing)
  const enabled = held && preview.ready && !busy && seen && !rest
  const input = useRemoteInput({ sessionKey: conversationId, enabled, received: frame?.received, viewId: frame?.viewId, controlId, isCurrent: fence.isCurrent, shown: fence.shown }, setNote)
  handle.current = input
  const keys = useKeys(input.send, () => setNote('long'))
  const ready = enabled && fence.ready
  const [magnified, magnify] = useState(false)
  const offset = useRef<{ x: number; y: number } | undefined>(undefined)
  const zoomed = phone && held && magnified
  const movePicture = (dx: number, dy: number) => {
    const el = img.current
    if (!el) return
    const point = offset.current = zoomOffset(el.clientWidth, el.clientHeight, el.naturalWidth, el.naturalHeight, offset.current, dx, dy)
    el.style.transform = 'translate(' + point.x + 'px,' + point.y + 'px) scale(2)'
  }
  useLayoutEffect(() => { magnify(false) }, [controlId, conversationId, frame?.viewId, space.expanded])
  useLayoutEffect(() => {
    const el = img.current
    if (!el || !zoomed) return
    offset.current = undefined
    movePicture(0, 0)
    return () => { el.style.removeProperty('transform') }
  }, [zoomed, frame?.viewId])
  const gestures = useGestures({
    context: fence.context + (zoomed ? ':zoom' : ''),
    panZoom: zoomed ? movePicture : undefined,
    send: input.send,
    sendSeen: input.sendSeen,
    shown: fence.shown,
    enabled: ready,
    capture: phone && held,
    phone,
    img: () => img.current,
    edit: () => frame?.edit,
    onTextTap: (p) => {
      // The hidden field sits where she tapped, so the conversation scrolls that spot clear of the keyboard (also
      // when the keyboard was already up and only the spot changed).
      if (keys.ref.current) keys.ref.current.style.top = `${Math.round(p.y * 100)}%`
      keys.focus()
      revealFocused()
    },
    onTouch: () => setNote(''),
  })
  useWheel(stage, ready && !phone, gestures.wheel)

  // On the phone the page lays out at this picture's own size while she drives it (said again when the size changes,
  // after a reconnect, and when the picture comes back on screen). The server gives the window its size back when
  // this view stops driving.
  const resize = useRef(fence.resize)
  resize.current = fence.resize
  useEffect(() => {
    if (!phone || !held || !online || !seen) return
    const el = stage.current
    if (!el) return
    let timer = 0
    let last = ''
    const declare = (now = false) => {
      const r = el.getBoundingClientRect()
      const size = viewportSize(r.width, r.height)
      if (!size || `${size.width}:${size.height}` === last) return
      last = `${size.width}:${size.height}`
      // Fenced before anything else: what she touched at the old size is not sent to the new one.
      input.cancel()
      const viewportId = resize.current()
      window.clearTimeout(timer)
      const say = () => api().send({ type: 'browser.viewport', sessionKey: conversationId, width: size.width, height: size.height, viewportId, ...(controlId ? { controlId } : {}) })
      if (now) say()
      else timer = window.setTimeout(say, 250)
    }
    declare(true)
    const ro = new ResizeObserver(() => declare())
    ro.observe(el)
    return () => {
      ro.disconnect()
      window.clearTimeout(timer)
    }
  }, [phone, held, online, seen, conversationId, controlId, input])

  // Given back (from here or from another of her devices): the keyboard goes down and the field is empty, with no
  // composition left open.
  const release = useRef(keys.release)
  release.current = keys.release
  useEffect(() => {
    if (!held) release.current()
  }, [held])

  // The window went to another site while she was typing: what she types next was meant for the one she saw. The
  // keyboard goes down, nothing of hers still on its way is sent, and a line says where the page is now; she taps
  // the page again to go on.
  const at = liveSite(frame?.url, undefined)
  const place = livePlace(frame?.url)
  const was = useRef(place)
  // As of this render: a field that the new page's first picture just switched off may already have lost the focus.
  const wasTyping = useRef(typing)
  wasTyping.current = typing
  useEffect(() => {
    const before = was.current
    if (place !== undefined) was.current = place
    if (!pageMoved(before, place) || !(wasTyping.current || document.activeElement === keys.ref.current)) return
    input.cancel()
    release.current()
    setNote('moved')
    void haptic('warning')
  }, [place, input, keys.ref])

  const field = fieldFor(focus?.editable ? focus.kind : undefined)
  const again = () => {
    preview.restart()
    rewatch(true)
  }
  const paste = () => {
    const deliver = input.defer()
    const read = navigator.clipboard?.readText()
    if (!read) return setNote('paste')
    void read.then(
      (text) => {
        const clean = text.replace(/\n/g, '')
        if (clean.length > PASTE_MAX) return setNote('long')
        if (clean) deliver(...Array.from({ length: Math.ceil(clean.length / 2000) }, (_, i): RemoteEvent => ({ t: 'text', text: clean.slice(i * 2000, i * 2000 + 2000) })))
      },
      () => setNote('paste'),
    )
  }
  // The window pictured is a pop-up of the page she was on (said beside its site, where it never covers the page),
  // or that page asked for one Faro did not open (one line, until the next thing she or Faro does there).
  const popupOf = frame?.popup && 'opener' in frame.popup ? frame.popup.opener : undefined
  const popupRefused = !!frame?.popup && 'refused' in frame.popup ? t('chat.vivoEmergenteNoAbierta') : ''
  // No picture yet, and one is coming: under the turn there is nothing to see until it does (LiveView opens the window
  // with its picture in it), unless it takes so long that it has to be said.
  const opening = !frame && (preview.state === 'opening' || preview.state === 'loading' || preview.state === 'delayed')
  const missing = preview.state === 'unavailable' || preview.state === 'offline'
  const missed = useLasting(!frame && missing, MISSING_MS)
  const tells = useLasting(!frame && !missing && preview.state !== 'opening' && preview.state !== 'loading', TELLS_MS) || missed
  useEffect(() => onTells?.(tells), [tells, onTells])
  const close = useClose(img, frame?.cursor, frame?.url?.split('#')[0], frame?.w, turn && !held)
  // While Faro drives, a page that loads is said only if it takes its time; while she does, at once: her hands wait for it.
  const loads = useLasting(preview.state === 'loading', LOADS_MS) || (held && preview.state === 'loading')
  const status = !frame
    ? ''
    : loads || preview.state === 'delayed'
      ? preview.words
      : !held
        ? popupRefused
        : note === 'moved'
      ? at.site
        ? t('chat.vivoPaginaCambio', { site: visible(siteLabel(at.site)) })
        : t('chat.vivoPaginaCambioSinDireccion')
      : !ready && enabled
        ? t('chat.vivoAjustando')
        : note === 'drag_unavailable'
        ? t('chat.vivoSinArrastre')
        : note === 'input_unavailable'
          ? t('chat.vivoNoLlego')
          : note === 'long'
            ? t('chat.vivoMuyLargo')
            : note === 'paste'
              ? t('chat.vivoNoPudePegar')
              : note === 'window' ? t('chat.vivoVentanaFallo')
              : popupRefused
                ? popupRefused
                : typing && !phone
                  ? t('chat.vivoEscribiendo')
                  : ''
  const keep = (e: { preventDefault: () => void }) => e.preventDefault()
  return (
    // `fill`: on the phone, while she drives it, the stage takes the room the thread has (styles/live.css). Out of
    // sight (`rest`) nothing in it can be reached, by a finger, the keys or a screen reader.
    <div ref={box} className={`live${turn ? ' win' : ''}${phone && held ? ' fill' : ''}${rest ? ' rest' : ''}`} inert={rest} aria-hidden={rest || undefined}>
      {/* Above the page, like a browser's own bar: whose page it is and, while she drives it, the few things she can
          do to it. It stays in view while the thread moves under the keyboard, so «Ocultar teclado» is always there. */}
      <div className={`live-head${turn ? ' win-bar' : ''}${held ? ' stuck' : ''}`}>
        {turn && <WindowMark site={at.site} secure={at.secure} />}
        <p className="live-site" role="note" aria-label={t('chat.vivoSitio')}>
          <SiteName at={at} />
          {popupOf !== undefined && <span className="live-popup">{popupOf ? t('chat.vivoEmergente', { site: visible(siteLabel(popupOf)) }) : t('chat.vivoEmergenteSinSitio')}</span>}
        </p>
        {act}
        {held && (
          <div className="live-tools browser-tools" role="group" aria-label={t('chat.vivoHerramientas')}>
            {!phone && window.faroDesktop?.presentBrowser && (
              <button type="button" className="link" title={t('chat.vivoVentanaAyuda')} disabled={!ready || !controlId || !frame?.viewId}
                onClick={async () => {
                  if (!controlId || !frame?.viewId || !fence.isCurrent()) return
                  setNote('')
                  const opened = await window.faroDesktop?.presentBrowser?.(conversationId, controlId, frame.viewId).catch(() => false)
                  if (!opened) setNote('window')
                }}>{t('chat.vivoAbrirVentana')}</button>
            )}
            {canExpand && <button ref={space.trigger} type="button" className="browser-tool" aria-pressed={space.expanded} onClick={space.toggle}
              title={space.expanded ? t('chat.vivoVolverAlChat') : t('visual.pantallaCompleta')}
              aria-label={space.expanded ? t('chat.vivoVolverAlChat') : t('visual.pantallaCompleta')}>
              <ChatIcon name={space.expanded ? 'collapse' : 'expand'} />
            </button>}
            <button type="button" className="browser-tool" aria-label={t('chat.vivoAtras')} title={t('chat.vivoAtras')} disabled={!ready} onPointerDown={keep} onClick={() => input.send({ t: 'nav', action: 'back' })}>
              <ChatIcon name="back" />
            </button>
            <button type="button" className="browser-tool" aria-label={t('chat.vivoRecargar')} title={t('chat.vivoRecargar')} disabled={!ready} onPointerDown={keep} onClick={() => input.send({ t: 'nav', action: 'reload' })}>
              <ChatIcon name="reload" />
            </button>
            {phone && (
              <>
                <button type="button" className="browser-tool" aria-pressed={zoomed} disabled={!ready && !zoomed}
                  title={t('chat.vivoAmpliar')} aria-label={t('chat.vivoAmpliar')} onPointerDown={keep}
                  onClick={() => magnify(active => !active)}>2×</button>
                <button type="button" className="link" disabled={!ready} onPointerDown={keep} onClick={paste}>
                  {t('chat.vivoPegar')}
                </button>
                <button type="button" className="link" disabled={!ready} aria-pressed={typing} onPointerDown={keep} onClick={() => (typing ? keys.ref.current?.blur() : keys.focus())}>
                  {typing ? t('chat.vivoOcultarTeclado') : t('chat.vivoTeclado')}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div
        ref={stage}
        // On the phone the page takes this box's own size once she drives it; until then the picture keeps its shape.
        className={`live-stage${phone && held ? ' phone' : ''}${ready ? ' driving' : ''}${typing ? ' typing' : ''}`}
        // The turn's box keeps its height (LiveView): a picture lower than the tallest it showed sits in its middle.
        style={least && !(phone && held) ? { minHeight: least } : undefined}
        // Faro's, and followed close (useClose): a touch shows all of the page, and another comes near again.
        onClick={held ? undefined : close.turn}
        {...gestures.handlers}
        onPointerDown={(e) => {
          gestures.handlers.onPointerDown(e)
          // On the Mac, typing goes to the page while the picture has the focus.
          if (ready && !phone) keys.focus()
        }}
      >
        {frame ? (
          <span className="live-pic" style={close.shot === WHOLE ? undefined : { transform: shotTransform(close.shot) }}>
            <img
              ref={img}
              src={`data:${frame.mime};base64,${frame.data}`}
              // One picture gives way to the next whole, never through a blank while it is decoded.
              decoding="sync"
              alt={t('chat.vivoPagina')}
              data-pagew={frame.w ?? ''}
              data-hers={frame.viewportId ? '' : undefined}
              onLoad={(e) => {
                fence.onLoad()
                onPicture?.(e.currentTarget)
              }}
              draggable={false}
            />
            {!held && <Hand at={frame.cursor} k={close.shot.k} />}
          </span>
        ) : (
          <p className="live-stage-wait" role="status">
            {preview.words}
          </p>
        )}
        {/* Hers for as long as she holds the page: switching it off whenever a picture was on its way (every time
            the page drew something new) took the keyboard down in the middle of a word. What she types while a
            picture is on its way is not sent (RemoteInput), as before. */}
        <input {...keys.props} disabled={!held} type={field.type} inputMode={field.inputMode} autoComplete={field.autoComplete} onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} />
      </div>
      {/* A page withheld for her card has its one line where the picture would be: nothing to retry. */}
      {(status || (!frame && preview.state !== 'opening' && preview.state !== 'withheld')) && (
        // Over the foot of the picture when there is one (it loads, it is late), or of the page-shaped box waiting for
        // it: a line that comes and goes does not move the page, nor the conversation under it. In the turn's window,
        // which is shut until there is something to see, it goes under the words in its middle.
        <p className={`live-note${frame || (opening && !turn) ? ' over' : ''}`} role="status">
          {status}
          {(!frame || (!ready && enabled) || preview.state === 'delayed') && (
            <button type="button" className="link" disabled={!preview.online} onClick={again}>
              {t('chat.vivoActualizar')}
            </button>
          )}
        </p>
      )}
    </div>
  )
}

// ── Her hands on the Mac ──────────────────────────────────────────────────────────────────────────────────

const MAC_KEYS = new Set(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

/**
 * One window of the Mac in the conversation: seen at once (with Faro's pointer while it works); hers to use once she
 * takes it. A tap clicks, a long press is the other button, a drag scrolls, the keyboard types.
 */
export function MacStage({ session, view, turn = false, act, rest = false, least, onPicture, onTells }: { session: NativeSession; view: NativeView } & Omit<InTurn, 'onScreen'>) {
  const stage = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const keys = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const gesture = useRef<{ id: number; x: number; y: number; at: number; point?: { x: number; y: number } } | null>(null)
  const [typing, setTyping] = useState(false)
  const [pasted, setPasted] = useState<'' | 'paste' | 'long'>('')
  useTypingHolds(typing)
  const { status, frame, held, elsewhere, drive, busy, online } = view
  const { warning, empty } = macWords(view)
  const phone = mobileLayout
  // Under the turn there is nothing to see until its first picture comes (LiveView), unless there is something to say.
  const missing = !online || status?.available === false
  const missed = useLasting(!frame && missing, MISSING_MS)
  const tells = useLasting(!frame && !missing && (!!warning || view.privateView), TELLS_MS) || missed
  useEffect(() => onTells?.(tells), [tells, onTells])
  const close = useClose(img, view.fresh && !view.error && frame?.holder !== 'person' ? frame?.cursor : undefined, `${frame?.app ?? ''}:${frame?.width ?? 0}:${frame?.height ?? 0}`, frame?.points ?? frame?.width, turn && !held)

  // The box keeps the tallest window it has shown at this width (components/chat/live.ts stageFloor): a window of
  // another shape sits in its middle instead of moving the conversation up and down.
  const [floor, setFloor] = useState<{ width: number; height: number }>()
  const measure = useCallback(() => {
    const box = stage.current
    if (!box) return
    const width = box.clientWidth
    const el = img.current
    if (!el || !el.naturalWidth) {
      // No picture now: a box of another width keeps no height from before.
      setFloor((kept) => (kept && Math.abs(kept.width - width) > 1 ? undefined : kept))
      return
    }
    const now = { width, height: el.offsetHeight }
    setFloor((kept) => stageFloor(kept, now))
    onPicture?.(el)
  }, [onPicture])
  useLayoutEffect(() => {
    if (img.current?.complete) measure()
  }, [frame?.frameId, measure])
  useEffect(() => {
    const box = stage.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [measure])

  // The picture went, the screen locked, the hold changed: what she was typing is not sent later.
  useEffect(() => {
    session.onReset = () => {
      composing.current = false
      if (keys.current) keys.current.value = SENTINEL
      gesture.current = null
    }
    return () => {
      session.onReset = undefined
    }
  }, [session])

  const at = (x: number, y: number) => {
    const el = img.current
    if (!el) return undefined
    const r = el.getBoundingClientRect()
    return pointOn({ left: r.left, top: r.top, width: r.width, height: r.height }, { width: el.naturalWidth, height: el.naturalHeight }, x, y)
  }
  const type = () => {
    const el = keys.current
    if (!el || composing.current) return
    const { text, back } = typedDiff(el.value)
    el.value = SENTINEL
    try {
      el.setSelectionRange(1, 1)
    } catch {}
    const events: NativeEvent[] = []
    if (text) events.push({ t: 'text', text })
    for (let i = 0; i < Math.min(back, 23); i++) events.push({ t: 'key', key: 'Backspace' })
    if (events.length) session.send(...events)
  }
  const onKeyDown = (e: RKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.key === 'Unidentified' || ['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return
    if (!MAC_KEYS.has(e.key) && !e.metaKey && !e.ctrlKey) return
    // Clipboard shortcuts stay here: a paste reaches the Mac as the text it puts in the hidden field.
    if ((e.metaKey || e.ctrlKey) && ['v', 'c', 'x'].includes(e.key.toLowerCase())) return
    e.preventDefault()
    session.send({ t: 'key', key: [e.metaKey && 'Meta', e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.key].filter(Boolean).join('+') })
  }
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    setPasted('')
    const point = at(e.clientX, e.clientY)
    if (!drive || !point) {
      // Hers while she holds it, though her input waits this moment (a picture on its way): the touch stays on the
      // window, instead of moving the conversation under her finger. Nothing of it is sent.
      if (held && phone) e.preventDefault()
      return
    }
    e.preventDefault()
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: Date.now(), point }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}
  }
  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    const first = gesture.current
    gesture.current = null
    if (!first || first.id !== e.pointerId || !drive) return
    if (Math.hypot(e.clientX - first.x, e.clientY - first.y) > 12) {
      if (e.pointerType === 'touch') session.send({ t: 'scroll', dx: first.x - e.clientX, dy: first.y - e.clientY, ...(first.point ?? at(first.x, first.y)) })
      return
    }
    // Where her finger came down on the window, wherever the picture is when it lifts.
    const point = first.point ?? at(e.clientX, e.clientY)
    if (point) session.send({ t: 'click', ...point, button: e.button === 2 || Date.now() - first.at > 650 ? 'right' : 'left' })
    if (e.pointerType !== 'touch') keys.current?.focus({ preventScroll: true })
  }
  useWheel(stage, drive, (e) => session.send({ t: 'scroll', dx: e.deltaX * (e.deltaMode === 1 ? 16 : 1), dy: e.deltaY * (e.deltaMode === 1 ? 16 : 1), ...at(e.clientX, e.clientY) }))
  const keep = (e: { preventDefault: () => void }) => e.preventDefault()
  // «Pegar» on the phone: what she copied goes to the window as typed text, only under the hold she pressed it in
  // (NativeSession.defer). On the Mac itself, ⌘V in the window does it.
  const paste = () => {
    setPasted('')
    const deliver = session.defer()
    const read = navigator.clipboard?.readText()
    if (!read) return setPasted('paste')
    void read.then(
      (text) => {
        const clean = text.replace(/\r?\n/g, '')
        if (clean.length > PASTE_MAX) return setPasted('long')
        if (clean) deliver(...Array.from({ length: Math.ceil(clean.length / 2000) }, (_, i): NativeEvent => ({ t: 'text', text: clean.slice(i * 2000, i * 2000 + 2000) })))
      },
      () => setPasted('paste'),
    )
  }
  const says = warning || (pasted === 'paste' ? t('chat.vivoNoPudePegar') : pasted === 'long' ? t('chat.vivoMuyLargo') : '') || (elsewhere ? t('chat.macEnOtro') : '')
  // The app's name is the Mac's own; a window's title can be a page's words, so it is not shown.
  const app = frame?.app ?? status?.app
  const tallest = Math.max(floor?.height ?? 0, least ?? 0)
  return (
    <div className={`live${turn ? ' win' : ''}${rest ? ' rest' : ''}`} inert={rest} aria-hidden={rest || undefined}>
      <div className={`live-head${turn ? ' win-bar' : ''}${held ? ' stuck' : ''}`}>
        {turn && <WindowMark app />}
        <p className="live-site" role="note">
          {app ? <strong>{visible(app)}</strong> : t('chat.enTuMac')}
        </p>
        {act}
        {/* Under the turn, while Faro has it, there is nothing here for her hands. */}
        {(held || !turn) && (
          <div className="live-tools" role="group" aria-label={t('chat.vivoHerramientas')}>
            <button type="button" className="link" disabled={!drive} onPointerDown={keep} onClick={() => session.send({ t: 'key', key: 'Enter' })}>
              {t('chat.macIntro')}
            </button>
            <button type="button" className="link" disabled={!drive} onPointerDown={keep} onClick={() => session.send({ t: 'key', key: 'Tab' })}>
              {t('chat.macSiguiente')}
            </button>
            {phone && (
              <button type="button" className="link" disabled={!drive} onPointerDown={keep} onClick={paste}>
                {t('chat.vivoPegar')}
              </button>
            )}
            <button type="button" className="link" disabled={!drive} aria-pressed={typing} onPointerDown={keep} onClick={() => (typing ? keys.current?.blur() : keys.current?.focus({ preventScroll: true }))}>
              {typing ? t('chat.vivoOcultarTeclado') : t('chat.vivoTeclado')}
            </button>
          </div>
        )}
      </div>
      {(held || !turn) && (
        <p className="live-note" role="status">
          {drive ? t('chat.macTecladoListo') : held ? t('chat.macTecladoEspera') : t('chat.macTecladoControl')}
        </p>
      )}
      <div
        ref={stage}
        className={`live-stage mac${drive ? ' driving' : ''}${held ? ' held' : ''}${typing ? ' typing' : ''}`}
        // The last picture, kept while the next could not be made (components/chat/live.ts passingFailure).
        data-stale={frame && view.error ? '' : undefined}
        style={tallest ? { minHeight: tallest } : undefined}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          gesture.current = null
        }}
        onContextMenu={keep}
        onClick={held ? undefined : close.turn}
      >
        {frame ? (
          <span className="live-pic" style={close.shot === WHOLE ? undefined : { transform: shotTransform(close.shot) }}>
            <img ref={img} src={computerSrc(frame)} decoding="sync" alt={t('chat.vivoVentana')} draggable={false} onLoad={measure} />
            {view.fresh && !view.error && frame.holder !== 'person' && <Hand at={frame.cursor} k={close.shot.k} />}
          </span>
        ) : (
          <p className="live-stage-wait" role="status">
            {empty}
          </p>
        )}
        <input
          ref={keys}
          className="live-keys"
          defaultValue={SENTINEL}
          aria-label={t('chat.vivoEscribeAqui')}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          data-1p-ignore=""
          data-lpignore="true"
          tabIndex={-1}
          disabled={!drive}
          onInput={type}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={() => {
            composing.current = false
            type()
          }}
          onFocus={() => setTyping(true)}
          onBlur={() => {
            setTyping(false)
            composing.current = false
            if (keys.current) keys.current.value = SENTINEL
          }}
        />
      </div>
      {((says && frame) || (!frame && warning)) && (
        // Over the foot of the picture when there is one: a line that comes and goes does not move the window.
        <p className={`live-note${frame ? ' over' : ''}`} role="status">
          {frame ? says : ''}
          {warning && (
            <button type="button" className="link" disabled={!online || busy} onClick={session.refresh}>
              {t('chat.vivoActualizar')}
            </button>
          )}
        </p>
      )}
    </div>
  )
}

/** The Mac may be taken from this view now: it is there, unlocked, and nothing else is under way. */
export const canTakeMac = (v: NativeView) => v.online && !v.busy && !!v.status?.available && !v.status.locked

// ── Under the turn that is running ────────────────────────────────────────────────────────────────────────

/**
 * The one thing to do with the live window: «Tomar el control», at the end of its bar, while Faro works; «Devolver el
 * control» while she holds it, under the picture, with the words that say Faro is waiting.
 */
function LiveActs({ held, busy, canTake, onTake, onReturn }: { held: boolean; busy: boolean; canTake: boolean; onTake: () => void; onReturn: () => void }) {
  // Both act on the Mac: only on a link that is confirmed (api/link.ts). From a screen still coming back from the
  // cache, the hold «Devolver el control» would give back may already be gone.
  const live = useLink() === 'live'
  if (!held)
    return (
      <button type="button" className="live-take" aria-busy={busy} disabled={busy || !canTake || !live} onClick={onTake}>
        {t('chat.tomarElControl')}
      </button>
    )
  return (
    <div className="live-acts" aria-busy={busy}>
      <button type="button" className="btn primary" disabled={busy || !live} onClick={onReturn}>
        {t('chat.devolverElControl')}
      </button>
      <span className="live-acts-say" role="status">
        {t('chat.tienesElControl')}
      </span>
    </div>
  )
}

/** One surface in the turn's box (LiveView): its stage and, while it is the one in sight, what can be done to it. */
interface Body {
  conversationId: string
  /** The box is on screen and the app in front. */
  seen: boolean
  /** In sight; else made ready (or resting) out of sight, with nothing to press. */
  shown: boolean
  least?: number
  onPicture: (surface: LiveSurface, img: HTMLImageElement) => void
  onTells: (surface: LiveSurface, tells: boolean) => void
}

function BrowserLive({ conversationId, seen, shown, least, onPicture, onTells }: Body) {
  // The hold as this view shows it: «Devolver el control» answers for this one, never for a newer one.
  const controlId = useStore((s) => s.control[conversationId]?.controlId)
  const held = useStore((s) => !!heldWhy(s.control, conversationId))
  const reachable = useStore((s) => s.conn === 'online' && s.browser.connected)
  // A page Faro itself refused is not hers to take either: her hands could not open it in this window.
  const refused = useStore((s) => refusedPage(s.browserStreams[conversationId]))
  const stage = useRef<StageHandle | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Taking the window or giving it back goes only on a confirmed link (api/link.ts), as LiveActs draws it.
  const live = useLink() === 'live'
  const act = async (work: () => Promise<unknown>, failed: string) => {
    if (busy || !live) return
    // Nothing of hers still on its way reaches the page after she says she is done.
    stage.current?.cancel()
    setBusy(true)
    setError('')
    try {
      await work()
      void haptic('success')
    } catch (e) {
      void haptic('warning')
      setError(ownSentence(e) ?? failed)
    } finally {
      setBusy(false)
    }
  }
  const pictured = useCallback((img: HTMLImageElement) => onPicture('browser', img), [onPicture])
  const tells = useCallback((said: boolean) => onTells('browser', said), [onTells])
  const acts = shown && (held || !refused) && (
    <LiveActs
      held={held}
      busy={busy}
      canTake={reachable}
      onTake={() => void act(() => takeBrowser(api().post, conversationId), t('chat.noPudeTomarla'))}
      onReturn={() => void act(() => returnBrowser(api().post, conversationId, controlId), t('chat.noPudeDevolverla'))}
    />
  )
  return (
    <>
      <BrowserStage conversationId={conversationId} controlId={controlId} busy={busy} handle={stage} turn act={!held && acts} onScreen={seen} rest={!shown} least={least} onPicture={pictured} onTells={tells} />
      {held && acts}
      {shown && error && (
        <p className="ask-error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

function MacLive({ conversationId, seen, shown, least, onPicture, onTells }: Body) {
  const { session, view } = useMacSession(conversationId, seen, true)
  // Only on a confirmed link (api/link.ts), as LiveActs draws it. A refusal is said beside the picture, in the Mac's
  // own sentence (NativeSession.action).
  const live = useLink() === 'live'
  const act = (name: 'take' | 'return') => {
    if (!live) return
    void session.action(name).then((ok) => void haptic(ok ? 'success' : 'warning'))
  }
  const pictured = useCallback((img: HTMLImageElement) => onPicture('computer', img), [onPicture])
  const tells = useCallback((said: boolean) => onTells('computer', said), [onTells])
  const acts = shown && <LiveActs held={view.held} busy={view.busy} canTake={canTakeMac(view)} onTake={() => act('take')} onReturn={() => act('return')} />
  return (
    <>
      <MacStage session={session} view={view} turn act={!view.held && acts} rest={!shown} least={least} onPicture={pictured} onTells={tells} />
      {view.held && acts}
    </>
  )
}

/** A box opened again this soon after the last one of its conversation went is that same box, not a new one. */
const LIVE_KEPT_MS = 1500

/**
 * The turn's box of each conversation, while one is on screen and for a moment after it went. One that opens again at
 * once (a mark moved the turn's line down the thread, a new turn took over, Faro went back to its browser) opens at
 * the size the last one had and without its entrance; and the newest box of a conversation is its only one: an older
 * one, still in the line above a mark, gives way to it at once. Only sizes and order here, never a picture.
 */
const boxes = new Map<string, { owner: number; floor?: TurnFloor; left?: number }>()
const boxWatchers = new Set<() => void>()
let boxCount = 0
const watchBoxes = (fn: () => void) => {
  boxWatchers.add(fn)
  return () => void boxWatchers.delete(fn)
}

/** What the box shows (components/chat/live.ts liveStages), moved on when a picture is drawn and when a wait ends. */
function useLiveStages(wanted: LiveSurface, drawn: Partial<Record<LiveSurface, true>>): LiveStages {
  const [stages, setStages] = useState<LiveStages>(() => ({ shown: wanted, since: Date.now() }))
  const at = useRef(stages)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const step = () => {
      const now = Date.now()
      const next = liveStages(at.current, { wanted, drawn: (surface) => !!drawn[surface], now })
      if (next !== at.current) setStages((at.current = next))
      const wait = liveStagesWait(next, now)
      if (wait !== undefined) timer = setTimeout(step, wait + 16)
    }
    step()
    return () => clearTimeout(timer)
  }, [wanted, drawn])
  return stages
}

/** How long the box takes to open (styles/live.css `.live-fold`): it is cut to its growing height only meanwhile. */
const OPENS_MS = 560

/**
 * What Faro is doing in its browser or in an app of the Mac, under the line of the turn that is running (WorkLine
 * decides when: components/chat/live.ts turnLive). One box for the turn, opened once, when its first picture is ready to
 * be seen in it: Faro going from one surface to the other changes what is in it (the one it went to is made ready out of
 * sight and shown once its picture is drawn), never the box, its entrance or its height. `away`: it is folding away.
 * `into`: its place once Faro has shown how it left it (chat/Window.tsx). It is taken there as it is, with what it is
 * showing: drawn in a box of its own, which is what changes place.
 * Memoised: the answer being written redraws the line sixty times a second, never this.
 */
export const LiveView = memo(function LiveView({ conversationId, surface, away = false, into }: { conversationId: string; surface: LiveSurface; away?: boolean; into?: HTMLElement | null }) {
  const [host] = useState(() => Object.assign(document.createElement('div'), { className: 'live-host' }))
  const home = useRef<HTMLDivElement>(null)
  // First of all that measures it: it is in the page by then.
  useLayoutEffect(() => void (into ?? home.current)?.appendChild(host), [into, host])
  // The picture just appeared: the phone's keyboard, still up from the message she sent, would cover half of it.
  useEffect(() => {
    const field = document.activeElement
    if (field instanceof HTMLTextAreaElement && lowersKeyboard({ touch: mobileLayout, inComposer: !!field.closest('.composer'), draft: field.value })) field.blur()
  }, [])
  const box = useRef<HTMLElement>(null)
  const fold = useRef<HTMLDivElement>(null)
  const seen = useOnScreen(fold)
  const [mine] = useState(() => {
    const before = boxes.get(conversationId)
    const kept = !!before && !windowTaken(conversationId) && (before.left === undefined || Date.now() - before.left < LIVE_KEPT_MS)
    return { owner: ++boxCount, kept, floor: kept ? before!.floor : undefined }
  })
  const newest = useSyncExternalStore(watchBoxes, () => boxes.get(conversationId)?.owner ?? 0)
  const [drawn, setDrawn] = useState<Partial<Record<LiveSurface, true>>>({})
  const stages = useLiveStages(surface, drawn)
  // Shut until there is something in it to see, or to say. Then it stays open, whatever comes.
  const [tells, setTells] = useState<Partial<Record<LiveSurface, boolean>>>({})
  const [open, setOpen] = useState(mine.kept)
  if (!open && (drawn[stages.shown] || tells[stages.shown])) setOpen(true)
  const opens = !useLasting(open, mine.kept ? 0 : OPENS_MS)
  const there = useRef(open)
  there.current = open && !away
  const onTells = useCallback((surface: LiveSurface, said: boolean) => setTells((was) => (!!was[surface] === said ? was : { ...was, [surface]: said })), [])
  const [floor, setFloor] = useState(mine.floor)
  const held = useStore((s) => !!heldWhy(s.control, conversationId))
  // On the phone, the page she drives takes the room the thread has (styles/live.css), not the turn's kept height.
  const fill = mobileLayout && held && stages.shown === 'browser'
  const room = useLiveRoom(box, fill)

  useLayoutEffect(() => {
    // A box that went too long ago to be kept leaves nothing behind (else one entry per conversation, for good).
    const now = Date.now()
    for (const [key, entry] of boxes) if (entry.left !== undefined && now - entry.left >= LIVE_KEPT_MS) boxes.delete(key)
    boxes.set(conversationId, { owner: mine.owner, floor: boxes.get(conversationId)?.floor })
    for (const fn of [...boxWatchers]) fn()
    const section = box.current
    return () => {
      const entry = boxes.get(conversationId)
      if (entry?.owner === mine.owner) boxes.set(conversationId, { ...entry, left: Date.now() })
      // If what takes its place is Faro's picture of how it left it, that one begins where this was.
      if (there.current) windowGone(conversationId, section?.querySelector(':scope > .live:not(.rest)'))
    }
  }, [conversationId, mine])
  useEffect(() => {
    const entry = boxes.get(conversationId)
    if (entry?.owner === mine.owner) entry.floor = floor
  }, [conversationId, mine, floor])

  const measure = useCallback(() => {
    const section = box.current
    const stage = section?.querySelector<HTMLElement>(':scope > .live:not(.rest) > .live-stage')
    // Not while the page she drives fills the thread's room or the whole screen: those sizes are not the turn's.
    if (!section || !stage || section.classList.contains('fill') || section.hasAttribute('data-modal')) return
    const img = stage.querySelector<HTMLImageElement>(':scope > .live-pic > img')
    // …nor is that of a page still laid out for her phone, a moment after she gave it back.
    if (img?.hasAttribute('data-hers')) return
    const picture = img?.naturalWidth ? img.offsetHeight : 0
    const top = Math.round(stage.getBoundingClientRect().top - section.getBoundingClientRect().top)
    setFloor((kept) => turnFloor(kept, { width: stage.clientWidth, top, picture }))
  }, [])
  // After every drawing of the box (the other surface came into sight, the kept height changed), before it is seen.
  useLayoutEffect(measure)
  useEffect(() => {
    const section = box.current
    if (!section || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(section)
    return () => ro.disconnect()
  }, [measure])
  const onPicture = useCallback((surface: LiveSurface, img: HTMLImageElement) => {
    watching(img.src)
    const done = () => {
      // Decoded once its surface had left the box: back later, that surface waits for a picture of its own again.
      if (!img.isConnected) return
      setDrawn((d) => (d[surface] ? d : { ...d, [surface]: true }))
      measure()
    }
    // Decoded before it can be shown: the surface comes into sight with its picture, never with an empty frame.
    if (typeof img.decode === 'function') img.decode().then(done, done)
    else done()
  }, [measure])
  // A surface that left the box is drawn again from nothing if it comes back.
  const present = (s: LiveSurface) => stages.shown === s || stages.other?.surface === s
  useEffect(() => {
    setDrawn((d) => {
      const kept = (Object.keys(d) as LiveSurface[]).filter(present)
      return kept.length === Object.keys(d).length ? d : Object.fromEntries(kept.map((s) => [s, true]))
    })
  }, [stages])

  if (newest > mine.owner) return null
  const least = floor && !fill ? floor.reach - floor.top : undefined
  const body = (s: LiveSurface) => ({ conversationId, seen, shown: stages.shown === s, least: stages.shown === s ? least : undefined, onPicture, onTells })
  return (
    <div ref={home} className="live-home">
      {createPortal(
        <div ref={fold} className={`live-fold${away ? ' away' : open ? '' : ' shut'}`} data-opens={opens ? '' : undefined} data-in-sight={open && !away ? '' : undefined}>
          <section ref={box} className={`live-turn${fill ? ' fill' : ''}`} style={room} inert={!open} aria-label={t('chat.vivoEnVivo')}>
            {present('browser') && <BrowserLive {...body('browser')} />}
            {present('computer') && <MacLive {...body('computer')} />}
          </section>
        </div>,
        host,
      )}
    </div>
  )
})
