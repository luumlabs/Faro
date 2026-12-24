import { Children, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useReducer, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { PanelEvent, Spot } from '../../../shared/companion-panel.ts'
import { asksHer } from '../../../shared/companion-words.ts'
import { decideApproval, needsCard, needsStrong, yesWords } from '../api/approvals.ts'
import { vaultReviewRequired } from '../api/ask-policy.ts'
import { answerAsk, pendingNow, type Ask } from '../api/asks.ts'
import { FaroClient } from '../api/client.ts'
import { resolveConnection } from '../api/platform.ts'
import { api, attachClient, detachClient, loadMessages, needsLoad, setState, useStore, type Approval } from '../api/store.ts'
import { holdSpeaking, onSpeaking, Recorder, resumeSpeaking, speak, stopSpeaking } from '../api/voice.ts'
import { ActionArt } from '../art/ActionArt.tsx'
import { ControlArt } from '../art/ControlArt.tsx'
import type { ControlName } from '../art/controls.ts'
import { VoiceCoast } from '../art/VoiceCoast.tsx'
import { useConnectorNames, useSteady } from '../chat/hooks.ts'
import { Prose } from '../chat/Prose.tsx'
import { WorkPhrase } from '../chat/WorkPhrase.tsx'
import { cardRows, KEYS_ARM_MS, outsideSource } from '../components/approval-model.ts'
import { asking, fieldLabel, humanValue, mayI, visible } from '../components/approval-words.ts'
import { letter } from '../components/permission-model.ts'
import { actionKind } from '../components/chat/action-art.ts'
import { returnMac } from '../components/chat/live.ts'
import { pendingHandoff } from '../components/chat/steps.ts'
import type { ChatMessage } from '../components/chat/turn.ts'
import type { LineNow } from '../components/chat/work.ts'
import { askedSince, CLOSED, glassOf, NOTE_MS, READ_MS, readsFor, staysFor, THINKS_MS, told, type Glass, type Mic, type Panel, type Say } from '../components/companion.ts'
import { guardOf, quickTurn } from '../components/quick.ts'
import { ScreenMic } from '../components/screen-mic.ts'
import { ScreenVoice } from '../components/screen-voice.ts'
import { bound, inARow } from '../fmt.ts'
import { followServerLanguage, LANG_KEY, t, type Key } from '../i18n/index.ts'
import '../styles/companion.css'

const host = window.faroDesktop!
const command = host.companion!
const page = document.documentElement

/** Where its lantern and its tower are on the sheet, which is the Mac app's (desktop/src/companion-place.ts). */
const LAMP = { x: 220, y: 26 }
const HEAD: Spot = { x: 138, y: 6, w: 164, h: 72 }
/** Where the glass hangs from (styles/companion.css). */
const TOP = 86
/** What it says before it goes, when Faro stays at work. */
const GOODBYE_MS = 1700
const GOES_MS = 260
/** It gets dim this long before it goes by itself. */
const DIMS_MS = 4000
const SILENT_MS = 3000
/** What she left half written is there when she opens it again, for a while. */
const DRAFT_MS = 10 * 60_000

const SAYS: Record<Exclude<Say, 'refused' | 'failed'>, Key> = {
  lost: 'companion.lost', deaf: 'companion.deaf', idle: 'companion.idle', stopped: 'companion.stopped', occupied: 'companion.occupied',
  away: 'companion.away', kept: 'companion.kept', paused: 'companion.paused', needs: 'companion.needs', blind: 'companion.blind',
  denied: 'companion.denied', none: 'companion.noMic', micLost: 'companion.micLost', hint: 'companion.hint', goodbye: 'companion.goodbye',
}
const PANES: Partial<Record<Say, 'accessibility' | 'screen' | 'microphone'>> = { needs: 'accessibility', blind: 'screen', denied: 'microphone' }

/** Whether `ms` have gone by since `what` last changed. */
function useLater(ms: number | undefined, what: unknown): boolean {
  // Another moment each time either changes: an earlier one that had gone by says nothing of this one.
  const moment = useMemo(() => ({}), [ms, what])
  const [past, setPast] = useState<object>()
  useEffect(() => {
    if (ms === undefined) return
    const timer = setTimeout(() => setPast(moment), ms)
    return () => clearTimeout(timer)
  }, [ms, moment])
  return past === moment
}

/** What goes on in the chat the panel is on, from what came after `floor`. */
function useTurn(chat: string, floor: number) {
  const messages = useStore(s => s.messages[chat]) as ChatMessage[] | undefined
  const running = useStore(s => chat in s.running)
  const draft = useStore(s => s.drafts[chat])
  const error = useStore(s => s.errors[chat])
  // What it asks her for stands until she says something else. Leave for a step waits then for that to be answered, unless
  // it has asked again after it: what she wanted before is no longer what she wants.
  const said = messages?.findLast(m => m.role === 'user' && !m.hidden && !m.verificationReply)?.createdAt ?? ''
  const approval = useStore(s => s.approvals.findLast(askedSince(chat, said)))
  const ask = useStore(s => s.asks.filter(pendingNow).findLast(askedSince(chat, said)))
  const [from, setFrom] = useState('')
  if (approval && said > from) setFrom(said)
  const before = useStore(s => s.approvals.findLast(askedSince(chat, from)))
  const hand = useStore(s => {
    const h = pendingHandoff(s, chat)
    return h && `${h.where} ${h.reason ?? ''}`
  })
  const names = useConnectorNames()
  // Nothing has come for a while: it says that it is still at it.
  const long = useLater(running ? 20_000 : undefined, draft?.at)
  return useMemo(() => {
    const mine = messages?.filter(m => m.role === 'user' && m.seq > floor && m.steering !== 'incorporated' && !m.queued)
    const latest = mine?.at(-1)
    const turn = latest && quickTurn({
      conversationId: chat, messages: messages!, after: latest.seq - 1, requestId: latest.requestId ?? undefined, running, draft, error,
      approvals: approval && [approval.tool], asks: ask && 1, handoff: hand !== undefined, long, names,
    })
    const need: Extract<Glass['kind'], 'permission' | 'question' | 'handoff'> | undefined = approval ? 'permission' : ask ? 'question' : hand !== undefined ? 'handoff' : undefined
    return {
      turn, need, approval, before, ask, running, latest,
      hand: hand === undefined ? undefined : { mac: hand.startsWith('mac'), reason: hand.slice(hand.indexOf(' ') + 1) },
      /** What she asked for herself: a guide goes on by itself after it. */
      asked: mine?.findLast(m => !m.hidden)?.requestId,
    }
  }, [chat, floor, messages, running, draft, error, approval, before, ask, hand, long, names])
}

/**
 * The panel over whatever she has in front (⌃Space). The Mac app keeps its page drawn and hidden, and says when it is on
 * screen; from then on it hears her, shows under the lighthouse the one thing that matters now, and speaks. Nothing of the
 * conversation lives here: it is a chat like any other, seen from its last request on.
 */
export function Companion() {
  const [p, tell] = useReducer(told, CLOSED)
  const [mic, setMic] = useState<Mic>('off')
  const [speaking, setSpeaking] = useState(false)
  const [over, setOver] = useState(false)
  const [light, setLight] = useState<{ at: Spot; passing: boolean }>()
  const [writing, setWriting] = useState(false)
  const [filled, setFilled] = useState(false)
  /** She has some of the answer selected, to copy it. */
  const [choosing, setChoosing] = useState(false)
  const [going, setGoing] = useState<'goodbye' | 'gone'>()
  /** Where what it shows begins, and an answer that ended while it was closed: that one is not said out loud. */
  const [floor, setFloor] = useState<{ seq: number; ended?: string }>()
  const field = useRef<HTMLTextAreaElement>(null)
  const level = useRef(0)
  const chat = useRef('')
  const [spoken] = useState(() => new Set<string>())
  const [ears] = useState(() => new ScreenMic({
    recorder: encode => new Recorder(undefined, encode, true),
    listen: key => void command('listen', key).catch(() => {}),
    pcm: sound => command('pcm', sound),
    mute: () => void command('mute'),
    state: setMic,
    level: n => { level.current = n },
  }))
  const [voice] = useState(() => new ScreenVoice({
    speak: words => speak(words, 'panel', chat.current, true),
    hold: holdSpeaking, resume: resumeSpeaking, stop: stopSpeaking,
    listen: over => ears.hold(over),
    speaking: setSpeaking,
    telling: on => void command('telling', on),
  }))

  // ── Its line with the base, and its chat ──

  const line = useRef(0)
  const closed = useRef(Infinity)
  const online = useStore(s => s.ready && s.conn === 'online' ? s.connectionEpoch : null)
  const settings = useStore(s => s.settings)
  const messages = useStore(s => s.messages[p.chat]) as ChatMessage[] | undefined
  const { turn, need, approval, before, ask, hand, running, latest, asked } = useTurn(p.chat, floor?.seq ?? Infinity)
  /** A base that stopped is back with other keys, and refuses the ones it gave before (`refused`). */
  const connect = (refused?: string) => {
    const mine = ++line.current
    resolveConnection().then(c => {
      if (!c || c.token === refused || mine !== line.current) return
      const client = new FaroClient(c)
      attachClient(client, () => connect(c.token))
      client.on(e => {
        if (e.type !== 'companion.light' || mine !== line.current) return
        setLight(e.at && { at: e.at, passing: e.passing === true })
        void command('light', e.at)
      })
    }).catch(() => {})
  }
  useLayoutEffect(() => { chat.current = p.chat }, [p.chat])
  // Another language draws the whole page again: once it is out of sight, and not in the middle of what she says.
  const tongue = useRef<{ lang: unknown; locale?: unknown }>(undefined)
  useEffect(() => { if (settings?.lang) tongue.current = { lang: settings.lang, locale: settings.locale } }, [settings?.lang, settings?.locale])
  // A chat is born with her first words: it is asked for again once they are in.
  useEffect(() => {
    if (p.chat && online !== null && needsLoad(p.chat)) void loadMessages(p.chat).catch(() => {})
  }, [p.chat, p.arrived, online])
  // A base that starts again has no light on anything.
  useEffect(() => {
    setLight(undefined)
    void command('light', undefined)
  }, [online])
  // What was there when she opened it stays in the chat, unless it goes on or ended while the panel was closed.
  useLayoutEffect(() => {
    if (floor || !messages) return
    const last = messages.at(-1), hers = messages.findLast(m => m.role === 'user' && !m.hidden)
    const now = hers && p.said ? hers.requestId === p.said.id : p.running
    const ended = !now && !!last && Date.parse(last.createdAt) > closed.current
    setFloor(hers && (now || ended) ? { seq: hers.seq - 1, ...(ended && { ended: messages.findLast(m => m.role === 'user')!.id }) } : { seq: last?.seq ?? 0 })
  }, [floor, messages, p.running, p.said])

  // ── Opening and closing ──

  const leaving = useRef<ReturnType<typeof setTimeout>[]>([])
  const enter = (write: boolean) => {
    leaving.current.forEach(clearTimeout)
    setGoing(undefined)
    setOver(false)
    setLight(undefined)
    setFloor(undefined)
    delete page.dataset.away
    connect()
    if (Date.now() - closed.current > DRAFT_MS) field.current!.value = ''
    setFilled(!!field.current!.value.trim())
    setWriting(write)
    if (!write) ears.open()
  }
  const leave = () => {
    ears.close()
    voice.quiet()
    closed.current = Date.now()
    const stays = running && !p.away, first = stays ? GOODBYE_MS : 0
    setGoing(stays ? 'goodbye' : 'gone')
    leaving.current = [
      setTimeout(() => setGoing('gone'), first),
      setTimeout(() => {
        page.dataset.away = ''
        line.current++
        detachClient()
        void command('gone')
        followServerLanguage(tongue.current)
      }, first + GOES_MS),
    ]
  }

  // ── Her keyboard ──

  const micOn = mic === 'on' || mic === 'opening' || mic === 'lost'
  /** The microphone was open before she wrote: it comes back when she folds that. */
  const heard = useRef(false)
  const write = () => {
    heard.current ||= micOn
    ears.close()
    setWriting(true)
    field.current!.focus()
  }
  const fold = () => {
    setWriting(false)
    void command('typing', false)
    if (heard.current) ears.open()
    heard.current = false
  }
  const send = () => {
    const box = field.current!, words = box.value.trim()
    if (!words) return
    box.value = ''
    setFilled(false)
    setWriting(false)
    // She has gone over to writing: what she gets is written too.
    heard.current = false
    void command('say', words)
  }
  const talk = () => {
    if (writing) {
      heard.current = true
      fold()
      void command('fold')
    } else if (mic === 'denied') void command('settings', 'microphone')
    else if (micOn) ears.close()
    else ears.open()
  }

  const typed = useEffectEvent((e: KeyboardEvent) => {
    if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.repeat && e.key.toLowerCase() === 'd') {
      e.preventDefault()
      talk()
      // A letter over what she had selected is the beginning of something she writes.
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !(document.activeElement instanceof HTMLButtonElement)) field.current!.focus()
  })

  // ── What the Mac app tells it ──

  const hear = useEffectEvent((e: PanelEvent) => {
    tell(e)
    if ('open' in e) return e.open ? enter(!!e.write) : leave()
    if ('over' in e) return setOver(e.over)
    if ('write' in e) return write()
    if ('fold' in e) return writing ? fold() : undefined
    if ('hearing' in e) return e.hearing ? voice.hush() : voice.goOn()
    if ('lost' in e || 'stopping' in e) return voice.quiet()
    if ('deaf' in e) {
      voice.goOn()
      return ears.close()
    }
    const box = field.current!
    if ('said' in e) {
      voice.quiet()
      if (e.spoken) spoken.add(e.id)
      // Said again: the ones that came back are no longer needed.
      if (p.back !== undefined && box.value === p.back) {
        box.value = ''
        setFilled(false)
      }
    } else if (('refused' in e || 'away' in e) && e.text && !box.value.trim()) {
      box.value = e.text
      setFilled(true)
    }
  })
  useEffect(() => {
    page.dataset.away = ''
    document.title = t('companion.title')
    const off = [host.onCompanion!(e => hear(e)), onSpeaking(key => voice.sounds(!!key)), host.onVoiceTaken!(() => ears.close())]
    void command('ready').then(({ open, write }) => { if (open) hear({ open, write }) })
    const ends = new AbortController(), until = { signal: ends.signal }, stay = (e: Event) => e.preventDefault()
    navigator.mediaDevices.addEventListener('devicechange', () => ears.changed(), until)
    window.addEventListener('keydown', e => typed(e), until)
    // The field is where her keyboard is even before she writes: the first letter, with its accent, is already in it.
    // Only what she selects to copy takes it from there, for as long as she is at it.
    const some = () => document.activeElement !== field.current && !!getSelection()?.toString()
    const settle = () => {
      if (document.activeElement === field.current) return
      getSelection()?.removeAllRanges()
      field.current?.focus()
    }
    document.addEventListener('selectionchange', () => setChoosing(some()), until)
    window.addEventListener('pointerup', () => { if (!some()) settle() }, until)
    window.addEventListener('blur', settle, until)
    // Changed in another window while this one was out of sight: the next time she calls it, it already speaks it.
    window.addEventListener('storage', e => { if (e.key === LANG_KEY && 'away' in page.dataset) followServerLanguage({ lang: e.newValue }) }, until)
    window.addEventListener('drop', stay, until)
    window.addEventListener('dragover', stay, until)
    return () => {
      for (const end of off) end()
      ends.abort()
      ears.close()
      stopSpeaking()
    }
  }, [ears, voice])

  useEffect(() => { void command('choosing', choosing) }, [choosing])

  // ── The one thing it shows ──

  const id = p.said?.id
  const read = useLater(READ_MS, id), thought = useLater(THINKS_MS, id), silent = useLater(SILENT_MS, `${p.open} ${p.hearing} ${id}`)
  const noted = useLater(NOTE_MS, p.note)
  const [covered, setCovered] = useState<{ note?: Panel['note']; answer?: string }>({})
  if (covered.note !== p.note) setCovered({ note: p.note, answer: turn?.answers.at(-1) })
  /** The words of hers whose answer she has had time to read: what it had asked leave for before them is back. */
  const [answered, setAnswered] = useState<string>()
  const now = glassOf(p, {
    turn, need, mic, paused: settings?.paused === true,
    waits: !!before && (!turn?.answers.length || answered === latest?.id),
    since: thought ? THINKS_MS : read ? READ_MS : 0, silent: silent && !p.hearing && !writing, noted, covered: covered.answer,
  })
  const glass: Glass | undefined = p.open ? now : going === 'goodbye' ? { kind: 'say', say: 'goodbye' } : undefined
  const card = glass?.kind === 'permission' ? approval ?? before : undefined

  // A yes or a no is to what the glass asks her, if it was there to be read before she began to say it.
  const asking = glass?.kind === 'eyes' ? glass.kind : card?.id
  const [front, setFront] = useState<string>()
  if (!p.hearing && front !== asking) setFront(asking)
  const legible = useLater(KEYS_ARM_MS, front)
  useEffect(() => {
    if (!p.hearing) void command('asks', !legible ? undefined : card ? { approval: card.id, words: [card.title, yesWords(card)] } : front === 'eyes' ? front : undefined)
  }, [p.hearing, legible, front])

  // ── Its voice ──

  const aloud = p.open && mic !== 'off' && !!asked && spoken.has(asked) && latest?.id !== floor?.ended
  const request = approval ?? card
  // One that comes back is said again.
  const part = !latest || !turn ? '' : request ? `leave ${request.id} ${answered}` : ask ? `ask ${ask.id}` : hand ? `hand ${latest.id}`
    : turn.failed ? `failed ${latest.id}` : `${latest.id} ${Math.max(1, turn.answers.length)}`
  const out = request ? askedAloud(request.title)
    : ask ? ask.question : hand ? hand.reason || t('companion.handoff') : turn?.failed ?? turn?.answers.at(-1) ?? ''
  const unfinished = !!turn?.writing && !need
  useEffect(() => {
    if (part) voice.write(part, guardOf(out) ? '' : out, { writing: unfinished, over: !running && !unfinished, aloud })
  }, [voice, part, out, unfinished, running, aloud])

  // ── It goes by itself ──

  const works = running || !!turn?.working
  const pointing = !!light && !light.passing
  const busy = !p.open || over || writing || choosing || works || speaking || p.hearing || !!p.partial
  const stays = busy ? undefined : staysFor(glass, pointing)
  const shown = glass?.kind === 'answer' || glass?.kind === 'hers' ? glass.text : glass?.kind === 'say' ? glass.say : ''
  const stir = `${glass?.kind} ${shown} ${mic} ${pointing} ${id}`
  const dims = useLater(stays && stays - DIMS_MS, stir), goes = useLater(stays, stir)
  useEffect(() => { if (goes) void command('close', false) }, [goes])
  const enough = useLater(before && !busy && !pointing && glass?.kind === 'answer' ? readsFor(glass.text) : undefined, stir)
  useEffect(() => { if (enough) setAnswered(latest?.id) }, [enough])

  // ── What it is drawn with ──

  const aim = useRef<() => { x: number; y: number } | undefined>(undefined)
  useLayoutEffect(() => {
    aim.current = light ? () => ({ x: light.at.x + light.at.w / 2 - window.screenX - LAMP.x, y: light.at.y + light.at.h / 2 - window.screenY - LAMP.y }) : undefined
  }, [light])
  const last = useRef<Glass>(undefined)
  if (glass) last.current = glass
  const sees = p.eyes === 'open' || p.eyes === 'away'
  const hold = useHand(() => writing ? field.current?.focus() : void command('write'))
  const fielded = p.open && (writing || filled)
  const here = p.open || going === 'goodbye'

  return (
    <main className="os" aria-label={t('companion.title')} data-open={here || undefined} data-over={over || undefined}
      data-dim={dims || undefined} onPointerDown={hold}>
      <header className="os-head">
        <VoiceCoast lit={here && (micOn || works || speaking || !!light)} working={works} speaking={speaking} level={level} aim={aim} />
        <div className="os-side">
          <Control art={micOn ? 'mic' : 'micOff'} label={t(micOn ? 'companion.muteTitle' : 'companion.talkTitle')} on={micOn} onClick={talk} />
          <Control art={sees ? 'eye' : 'eyeShut'} label={t(sees ? 'companion.seesTitle' : 'companion.blindTitle')} on={sees}
            onClick={() => p.eyes === 'denied' ? void command('settings', 'screen') : void command('look', !sees)} />
        </div>
        <div className="os-side" data-end="">
          {works || speaking
            ? <Control art="stop" label={t('companion.stopTitle')} onClick={() => void command('stop')} />
            : <Control art="pencil" label={t('companion.writeTitle')} onClick={() => void command('write')} />}
          <Control art="close" label={t('companion.closeTitle')} onClick={() => void command('close', true)} />
        </div>
      </header>
      <Sheet empty={!glass && !fielded}>
        {last.current && (glass || !fielded) && <div className="os-shown" aria-live={last.current.kind === 'hers' || turn?.writing ? 'off' : 'polite'}>
          <Shown key={last.current.kind === 'say' ? last.current.say : last.current.kind} glass={last.current} chat={p.chat}
            approval={approval ?? before} ask={ask} hand={hand} more={!!turn?.more} />
        </div>}
        <form className="os-form" data-open={fielded || undefined} data-fit={fielded ? 'whole' : undefined} onSubmit={e => { e.preventDefault(); send() }}>
          <textarea ref={field} rows={1} autoFocus maxLength={8000} spellCheck={false} aria-label={t('companion.field')}
            placeholder={t(works ? 'companion.steer' : 'companion.field')}
            onPointerDown={() => { if (!writing) void command('write') }}
            onInput={e => {
              const some = !!e.currentTarget.value.trim()
              setFilled(some)
              void command('typing', some)
              if (!writing) void command('write')
            }}
            onKeyDown={e => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              send()
            }} />
          <Control art="send" label={t('companion.send')} disabled={!filled} submit />
        </form>
      </Sheet>
    </main>
  )
}

/** What it asks leave for, out loud: whole, for she may not be looking. */
const askedAloud = (title: string) => {
  const asked = mayI(title)
  return asksHer(asked) ? asked : t('companion.aloud', { what: title })
}
/** A yes said out loud is enough for it, and so is a click. The rest is given in Faro's window, with her finger. */
const byWord = (a: Approval) => !needsStrong(a, 'approve') && !needsCard(a)

/** She takes the panel by the hand to put it somewhere else. A press that goes nowhere is `onPress`. */
function useHand(onPress: () => void) {
  const press = useEffectEvent(onPress)
  return useCallback((e: PointerEvent<HTMLElement>) => {
    if (e.button || !(e.target instanceof Element) || e.target.closest('button, textarea, a, .selectable')) return
    const from = { x: e.screenX, y: e.screenY }, ends = new AbortController(), { signal } = ends
    let held = false
    const end = (u: globalThis.PointerEvent) => {
      ends.abort()
      if (held) void command('drop')
      else if (u.type === 'pointerup') press()
    }
    e.preventDefault()
    window.addEventListener('pointermove', m => {
      if (held || Math.hypot(m.screenX - from.x, m.screenY - from.y) < 4) return
      held = true
      void command('grab')
    }, { signal })
    window.addEventListener('pointerup', end, { signal })
    window.addEventListener('pointercancel', end, { signal })
  }, [])
}

/** A control of the panel: a drawing, whose words are its name. A click on it does not take the caret from what she writes. */
function Control({ art, label, on, disabled, submit, onClick }: {
  art: ControlName; label: string; on?: boolean; disabled?: boolean; submit?: boolean; onClick?: () => void
}) {
  return <button type={submit ? 'submit' : 'button'} className="os-control" aria-label={label} title={label} aria-pressed={on} disabled={disabled}
    onMouseDown={e => e.preventDefault()} onClick={onClick}><ControlArt name={art} /></button>
}

/**
 * The glass under the lighthouse, as big as what it holds, gliding from one size to the next. It also tells the Mac app
 * what is drawn: the pointer goes through the rest.
 */
function Sheet({ empty, children }: { empty: boolean; children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [was, setWas] = useState(true)
  const measure = useEffectEvent(() => {
    const box = inner.current!
    if (empty) return setWas(true)
    // A paragraph is as wide as its room, though its lines break before: what counts is how wide the words are, when
    // nothing beside them takes it whole.
    let spare = Infinity
    if (!box.querySelector('[data-fit="whole"]')) for (const words of box.querySelectorAll<HTMLElement>('[data-fit]')) {
      const room = words.getBoundingClientRect(), range = document.createRange()
      const centred = words.dataset.fit === 'centred', lines = words.querySelectorAll('p, li, pre, table, h1, h2, h3, h4, .work-title:not(.out)')
      for (const line of lines.length ? lines : [words]) {
        range.selectNodeContents(line)
        const at = range.getBoundingClientRect()
        spare = Math.min(spare, Math.floor(centred ? room.width - at.width : room.right - at.right))
      }
    }
    const w = box.offsetWidth - (spare === Infinity ? 0 : Math.max(0, spare)), h = box.offsetHeight
    if (w !== size.w || h !== size.h) setSize({ w, h })
    // The first time it is there it does not come from the size it had before.
    else if (was) setWas(false)
  })
  useLayoutEffect(() => measure())
  useEffect(() => {
    const box = inner.current!, grows = new ResizeObserver(() => measure()), changes = new MutationObserver(() => measure())
    grows.observe(box)
    // Words that take the place of others on as many lines leave the box as it was, and not how wide they are.
    changes.observe(box, { childList: true, subtree: true })
    return () => {
      grows.disconnect()
      changes.disconnect()
    }
  }, [])
  useEffect(() => {
    void command('shapes', empty ? [HEAD] : [HEAD, { x: Math.round(LAMP.x - size.w / 2), y: TOP, w: size.w, h: size.h }])
  }, [empty, size])
  return <section className="os-glass" data-empty={empty || undefined} data-new={was || undefined} style={{ width: size.w, height: size.h }}>
    <div className="os-in" ref={inner}>{children}</div>
  </section>
}

function Shown({ glass, chat, approval, ask, hand, more }: {
  glass: Glass; chat: string; approval?: Approval; ask?: Ask
  hand?: { mac: boolean; reason: string }; more: boolean
}) {
  // A click meant for something else does not answer what has just come up under it.
  const armed = useLater(KEYS_ARM_MS, glass.kind === 'question' ? ask?.id : approval?.id)
  const [busy, setBusy] = useState(false)
  const agent = useStore(s => s.agents.find(a => a.role === 'main')?.id)
  const messages = useStore(s => s.messages[chat])
  const inFaro = () => host.openMain!({ agentId: agent, conversationId: chat })
  const run = (what: () => Promise<unknown>) => () => {
    setBusy(true)
    // What cannot be done here is still there in Faro's window, with its reason.
    what().catch(inFaro).finally(() => setBusy(false))
  }
  const see = <Word main onClick={inFaro}>{t('companion.open')}</Word>
  switch (glass.kind) {
    case 'hers': return <Hers text={glass.text} said={glass.said} />
    case 'work': return <Work line={glass.line} />
    case 'answer': return <Answer text={glass.text} writing={glass.writing}>{more && <Word onClick={inFaro}>{t('companion.open')}</Word>}</Answer>
    case 'eyes': return <Says text={t('companion.seeAsk', { to: glass.to })}>
      <Word main onClick={() => void command('look', true)}>{t('companion.yes')}</Word>
      <Word onClick={() => void command('look', false)}>{t('companion.no')}</Word>
    </Says>
    case 'permission': {
      if (!approval) return null
      // What needs her finger is read, and answered, in Faro's window.
      if (!byWord(approval)) return <Says text={visible(mayI(approval.title))}>{see}</Says>
      const rows = cardRows(approval.details), { body } = rows, about = [...rows.lead, ...rows.run]
      const outside = outsideSource(approval.tainted, messages), at = rows.at.map(([, value]) => visible(value.trim())).join(' · ')
      return <Says text={visible(asking(approval, rows, false))} at={at} detail={about.length || body || outside ? <>
        {about.map(([key, value]) => <p key={key}><span>{fieldLabel(key)}</span> {visible(humanValue(key, value))}</p>)}
        {body && <p>{visible(letter(body[1]))}</p>}
        {outside && <p><span>{t('approvalCard.estaConversacionIncluyeTexto', { outside: t(`approvalCard.${outside}`) })}</span></p>}
      </> : undefined}>
        <Word main disabled={!armed || busy} onClick={run(() => decideApproval(approval, 'approve'))}>{yesWords(approval)}</Word>
        <Word disabled={!armed || busy} onClick={run(() => decideApproval(approval, 'deny'))}>{t('companion.no')}</Word>
        {rows.technical.length > 0 && <Word onClick={inFaro}>{t('companion.open')}</Word>}
      </Says>
    }
    case 'question':
      if (!ask) return null
      return <Says text={visible(ask.question)}>
        {vaultReviewRequired(ask) ? see : ask.options.map(o =>
          <Word key={o.id} main={o.recommended} disabled={!armed || busy} onClick={run(() => answerAsk(ask.id, { option: o.id }))}>{visible(o.label)}</Word>)}
      </Says>
    case 'handoff':
      return <Says text={visible(hand?.reason || t('companion.handoff'))}>
        {hand?.mac ? <Word main disabled={!armed || busy} onClick={run(() => returnMac(api(), chat))}>{t('chat.listoSigue')}</Word> : see}
      </Says>
    case 'say': {
      const { say } = glass, pane = PANES[say]
      const text = say === 'refused' || say === 'failed' ? glass.text ?? '' : glass.text ?? t(SAYS[say])
      if (say === 'hint') return <button type="button" className="os-say os-hint" data-fit="centred" onMouseDown={e => e.preventDefault()} onClick={() => void command('write')}>{text}</button>
      return <Says text={text}>
        {pane && <Word main onClick={() => void command('settings', pane)}>{t('companion.allow')}</Word>}
        {say === 'paused' && <Word main disabled={busy} onClick={run(async () => {
          const paused = await host.setPaused!(false)
          setState(s => ({ settings: { ...s.settings, paused } }))
        })}>{t('companion.resume')}</Word>}
      </Says>
    }
  }
}

function Word({ main, disabled, onClick, children }: { main?: boolean; disabled?: boolean; onClick: () => void; children: string }) {
  return <button type="button" className="os-word" data-main={main || undefined} disabled={disabled} onMouseDown={e => e.preventDefault()} onClick={onClick}>{children}</button>
}

/** A sentence of Faro's, with where it is (`at`), what it is about and what she can answer. */
function Says({ text, at, detail, children }: { text: string; at?: string; detail?: ReactNode; children?: ReactNode }) {
  return <div className="os-says">
    <p className="os-say" data-fit={detail ? 'whole' : 'centred'} dir="auto">{bound(text)}</p>
    {at && <p className="os-at" data-fit="centred" dir="auto">{inARow(at)}</p>}
    {detail && <div className="os-detail selectable" dir="auto">{detail}</div>}
    {Children.toArray(children).length > 0 && <div className="os-words" data-fit="centred">{children}</div>}
  </div>
}

/** Her words as she says them, the last lines of them, and then as they were understood (`said`). */
function Hers({ text, said }: { text: string; said?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => { setLong(box.current!.scrollHeight > box.current!.clientHeight + 2) }, [text])
  const words = text.split(/\s+/)
  // What scrolled out of sight a while ago is not drawn over and over again.
  const from = Math.max(0, Math.floor((words.length - 90) / 40) * 40)
  return <div className="os-hers" ref={box} data-long={long || undefined} data-said={said || undefined}>
    <p data-fit={said ? 'start' : 'whole'} dir="auto">{words.slice(from).map((word, i) => <span key={`${from + i} ${word}`}>{word} </span>)}</p>
  </div>
}

function Work({ line }: { line: LineNow }) {
  const { text, row, read } = useSteady(line, 700)
  const art = actionKind(row && { name: row.step.name, icon: row.view.icon })
  return <div className="os-work">
    {/* For a thought there is a lighthouse drawn already: the one above. */}
    {art !== 'think' && <ActionArt key={art} kind={art} />}
    <span data-fit="start"><WorkPhrase text={text} wave read={read} /></span>
  </div>
}

function Answer({ text, writing, children }: { text: string; writing: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), follows = useRef(true)
  useLayoutEffect(() => { if (writing && follows.current) box.current!.scrollTop = box.current!.scrollHeight }, [text, writing])
  return <>
    <div className="os-answer selectable" ref={box} onScroll={({ currentTarget: b }) => { follows.current = b.scrollHeight - b.scrollTop - b.clientHeight < 18 }}>
      <div className="os-text" data-fit={writing ? 'whole' : 'start'}><Prose text={text} writing={writing} className="os-prose" /></div>
    </div>
    {children && <div className="os-words" data-fit="centred">{children}</div>}
  </>
}
