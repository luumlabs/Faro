import { forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { sendsOnKey } from '../components/chat/composer-keys.ts'
import { adoptOlderDraft, clearDraft, readDraft, readDraftEntry, selectDraft, writeDraft, type DraftSelection } from '../api/drafts.ts'
import { neverArrived, ownWords, timedOut } from '../api/failed.ts'
import { haptic, mobileLayout, platform } from '../api/platform.ts'
import { Recorder, stopSpeaking, transcribe } from '../api/voice.ts'
import { chatDictation, pairedDictation } from './dictation-stream.ts'
import { ACCEPT, FILE_LIMIT, FILE_MAX_BYTES, IMAGE_LIMIT, pickAttachments, type DocKind, type Refusal } from '../components/chat/attach.ts'
import { addPointed, type Pointed } from '../components/chat/refs.ts'
import { composerFace, editedDictation, withDictation, type VoicePhase } from '../components/chat/turn.ts'
import { DictationControl, DictationStatus, useDictationMeter } from '../components/DictationStatus.tsx'
import { useDictationButton } from '../components/useDictationButton.ts'
import { guardOf, privateDictation } from '../components/private-input.ts'
import { dictate, joinTakes, KeptTake, MAX_TAKE_SECONDS, parkTake, takesBase, unparkTake, type Take } from '../components/take.ts'
import { t } from '../i18n/index.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import { ViewActiveContext } from '../art/sky-motion.ts'
import { DocChip, PictureWay } from './Media.tsx'
import { chooser } from './chooser.ts'
import { fileBase64, lighten } from './light-picture.ts'
import { FieldChips } from './RefChips.tsx'
import { providerKeyIn } from '../../../shared/provider-key.ts'
import { isVaultSecretText } from '../../../shared/vault-chat.ts'
import { codeConsent, codeInChat } from '../../../shared/code-given.ts'
import { api, getState, useStore } from '../api/store.ts'
import { sendAhead, takesAhead, type Ahead, type AheadState } from '../api/ahead.ts'
import { codePlace, codeReply } from '../api/codes.ts'
import { useLink } from '../api/link.ts'
import { AwayActions } from '../ui/Away.tsx'
import { ThinkChip, ThinkSheetHost } from './ThinkWith.tsx'

/** The browser itself keeps the field as tall as its words (chat.css). */
const GROWS = typeof CSS !== 'undefined' && !!CSS.supports?.('field-sizing', 'content')

/** Whether the thread already has the words kept under this key: on their way, or saying they did not go and offering to try again (store.ts). */
function inTheThread(requestId: unknown): boolean {
  if (typeof requestId !== 'string') return false
  return Object.values(getState().messages ?? {}).some((list) => list?.some((m) => m.requestId === requestId))
}

/*
 * Writing to Faro: a field that floats over the paper and grows with what she writes.
 *
 *  - On the Mac, ↩ sends and ⇧↩ makes a new line; on the iPhone the return key makes a new line and the button sends.
 *  - «+» attaches pictures (up to six) and documents (up to five: PDF, Word, Excel, text…), also pasted or dropped:
 *    small thumbnails and calm chips until they are sent. A picture is in the field the moment she picks it, with
 *    the lamp's light going round it while it is made lighter and crosses to the Mac ahead of her words
 *    (chat/light-picture.ts, api/ahead.ts); once there it takes its colours, and her message only has to name it.
 *  - With nothing written, the round button is the microphone: hold it to talk and let go, or tap it, talk, and tap
 *    again. What she said waits in the draft until she sends it. If the microphone cannot start, one sentence says so.
 *  - While Faro works, «Detener» stands beside it; what she sends meanwhile waits its turn (the thread shows it).
 *  - What she points to (cards she picked, words she selected: chat/Tray.tsx) waits in it as chips, and leaves with
 *    her words; a message of chips alone is a message. They are not kept in her draft: they go with the conversation.
 *  - Her half-written words wait for her in this conversation (api/drafts.ts) — never when they look like a password
 *    or a key: those are not kept, not shown as a bubble, and go straight to the Cofre.
 *  - While a page or an app waits for a verification code (api/codes.ts), a code written here goes straight there:
 *    the line above the field says where, and it is not kept as a draft either.
 */

export interface Picked {
  /** Which thumbnail it is, from the moment she picks it. */
  key: string
  /** The field as it was when she picked it (`fieldEpoch`): it never leaves ahead for the chat that came after. */
  epoch: number
  /** The kind of what leaves (a phone's photo is made lighter here: chat/light-picture.ts). */
  mime: string
  /** base64, as the server takes it. */
  data: string
  /** A small copy as a data URL, for the thumbnail and her bubble; '' when this device cannot draw the picture. */
  preview: string
  bytes: number
}

/** A document on its way out: its name and size for the chip, its bytes for the server. */
export interface PickedDoc {
  name: string
  kind: DocKind
  /** base64, as the server takes it. */
  data: string
  size: number
}

/** One in the field: there with its name from the moment she picks it, and without its bytes until they are read. */
type Paper = Omit<PickedDoc, 'data'> & { key: string; data?: string }

export interface Outgoing {
  text: string
  /** `ahead`: the picture left for the Mac before her words (api/ahead.ts); the message names it if it got there. */
  images: { mime: string; data: string; preview?: string; ahead?: Ahead }[]
  files: PickedDoc[]
  /** What she points to with it (components/chat/refs.ts). */
  refs?: Pointed[]
  /** A code, for the page or app that waited for it when she sent it (api/codes.ts): that wait's id. */
  codeWait?: string
  /** Her reply to a specific visible code lookup offer, never a general instruction. */
  codeLookupWait?: string
}

export interface ComposerHandle {
  /** Puts words in the field (a suggestion) and the caret after them. */
  fill: (text: string) => void
  /** Words to start from, before whatever she had written: nothing of hers is lost. The caret goes to the end. */
  quote: (text: string) => void
  focus: () => void
  submitIfUnchanged: (expected: string) => boolean
  restoreIfEmpty: (value: string) => void
  /** Nothing of hers in the field (no words, nothing attached or pointed to): words that did not go can come back. */
  free: () => boolean
  /** What she points to, as chips in the field (added to those already there), and the caret after her words. */
  point: (pointed: Pointed[]) => void
  /** One calm sentence over the field (something could not be done). */
  say: (sentence: string) => void
}

const REFUSED: Record<Refusal, Parameters<typeof t>[0]> = {
  type: 'chat.tipoNoAdmitido',
  program: 'chat.programaOComprimido',
  size: 'chat.imagenGrande',
  docSize: 'chat.archivoGrande',
  total: 'chat.adjuntosGrandes',
  count: 'chat.maxImagenes',
  docCount: 'chat.maxArchivos',
}
/** What each refusal's sentence needs to name its limit. */
const refusalVars = (why: Refusal) => (why === 'count' ? { n: IMAGE_LIMIT } : why === 'docCount' ? { n: FILE_LIMIT } : why === 'docSize' ? { mb: FILE_MAX_BYTES / 1_000_000 } : undefined)

const releaseAttachmentPress = (event: { currentTarget: HTMLInputElement }) => event.currentTarget.removeAttribute('data-pressed')

/** Every picture and document she picks has its own name on this screen. */
let pickedN = 0

const noRide = () => () => {}
/** How a picture that left ahead is doing, as it changes. */
function useRide(ride: Ahead | undefined): AheadState | undefined {
  const now = () => ride?.state()
  return useSyncExternalStore(ride ? ride.subscribe : noRide, now, now)
}

/**
 * One picture in the field. On its way to the Mac it waits in ink with the lamp's light going round it; there, it
 * takes its colours (chat.css `.attached-pic`). One that goes inside her message is simply shown.
 */
function PictureTile({ picture, ride, onRemove }: { picture: Picked; ride: Ahead | undefined; onRemove: () => void }) {
  const way = useRide(ride)
  return (
    <li className="attached-pic" data-way={way} aria-busy={way === 'going' ? true : undefined}>
      {picture.preview ? <img src={picture.preview} alt="" draggable={false} /> : <span className="attached-none"><ChatIcon name="image" size={18} /></span>}
      {way === 'going' && <PictureWay round={21} />}
      <button type="button" aria-label={t('chat.quitarImagen')} onClick={onRemove}>
        <ChatIcon name="close" size={11} />
      </button>
    </li>
  )
}
const retryAudioMs = 120_000
/**
 * How long a take that could not reach the Mac waits for the link (in memory only), and how long one finished as she
 * left the app waits for her return: ten minutes covers a tunnel or the phone's reconnection after a long absence,
 * and bounds how long her voice stays in the page.
 */
const linkWaitMs = 10 * 60_000
/** A take that found no way to the Mac while the link looked up is tried once more by itself, this much later. */
const linkRetryMs = 4_000
/** The least a take may run to be worth starting after one that waits (the two are written down as one). */
const leastRoomSeconds = 2

export const Composer = forwardRef<
  ComposerHandle,
  {
    viewKey?: string
    /** Where an older version kept this view's draft (the trunk's, for «Faro»): it is taken in once (api/drafts.ts). */
    olderDraft?: string
    conversationId: string | undefined
    /** An incognito page: what she is writing on it is never kept on this device. */
    incognito: boolean
    agentName: string
    running: boolean
    /** She stopped the turn it is at: the button stays pressed until that turn is over. */
    stopping: boolean
    /** A question in this conversation takes only its buttons: nothing can be written until it is answered. */
    locked: boolean
    /** The chat is still on screen, even when its base needs to reconnect. */
    selected?: boolean
    /** The cached conversation can accept a local draft while actions wait for the base to confirm its state. */
    reconnecting?: boolean
    /** Sends. True when the field may stay empty (sent, or kept by a bubble that says it did not go). */
    saveCodes?: () => Promise<boolean>
    onSend: (payload: Outgoing, spoken: boolean) => Promise<boolean>
    onStop: () => void
    onVoiceStart?: () => void
    /** Over the field: the tray of what she picked or selected (chat/Tray.tsx). */
    tray?: ReactNode
  }
>(function Composer({ conversationId, viewKey = conversationId, olderDraft, incognito, agentName, running, stopping, locked, selected = true, reconnecting = false, saveCodes, onSend, onStop, onVoiceStart, tray }, ref) {
  const viewActive = useContext(ViewActiveContext)
  const [text, setText] = useState('')
  const [images, setImages] = useState<Picked[]>([])
  // Pictures she has just picked, still being made lighter: each has its place in the field already.
  const [arriving, setArriving] = useState<{ key: string; bytes: number }[]>([])
  // The pictures of the field that left for the Mac ahead of her words (api/ahead.ts), by their key. Never kept in
  // the state.
  const aheads = useRef(new Map<string, Ahead>())
  const [rides, setRides] = useState(0)
  // The field since it was last emptied for another chat. What she attaches belongs to one: a picture or a file read
  // late lands only there, and a picture never leaves ahead for the chat that came after. (A route that changes
  // under the same field keeps what she attached, and what is still being read lands in it.)
  const fieldEpoch = useRef(0)
  // Only a picture in the field has one. Taken out, left behind with its chat (an incognito page's least of all), or
  // not taken back after a send that did not go: it stops, and nothing of it waits on the Mac. (One handed to her
  // message is the message's: `send` takes it from here first.)
  useEffect(() => {
    for (const [key, ride] of aheads.current) {
      if (images.some((img) => img.key === key)) continue
      ride.drop()
      aheads.current.delete(key)
    }
  }, [images, rides])
  // And so when the field itself goes away. (`alive`: a message that comes back after that has no field to come back to.)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    const left = aheads.current
    return () => {
      alive.current = false
      for (const ride of left.values()) ride.drop()
      left.clear()
    }
  }, [])
  // How many times a message has taken what was in the field. What this drawing of the field can send or let leave
  // ahead is what it shows: once a message has taken it, a tap or an effect still holding this drawing finds nothing.
  const takes = useRef(0)
  const fieldTake = takes.current
  // «Enviar» pressed while something she attached was still being read: her words leave the moment it is ready, and the
  // button stays pressed meanwhile so she knows it took her tap. Not if it could not be read, or she takes it out: her
  // words do not leave without what she meant to send with them.
  const [sendsWhenRead, setSendsWhenRead] = useState(false)
  const [docs, setDocs] = useState<Paper[]>([])
  const papers = useRef(docs)
  papers.current = docs
  const reading = arriving.length > 0 || docs.some((d) => d.data === undefined)
  const [pointed, setPointed] = useState<Pointed[]>([])
  const [voice, setVoice] = useState<VoicePhase>('idle')
  const [editDuringUpload, setEditDuringUpload] = useState(false)
  const [note, setNote] = useState('')
  const [sentPulse, setSentPulse] = useState(false)
  // A dictation whose upload failed keeps its audio, in memory only, for a retry; the failure line it belongs to is
  // `retryNote` (while another line is shown, or she leaves the chat, it is let go).
  const kept = useRef(new KeptTake())
  const [retryNote, setRetryNote] = useState<string | null>(null)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const retryUntil = useRef(0)
  // The kept take could not reach the Mac and is written down by itself: once the link is seen down and back up
  // ('back'), or as soon as it is up and she is here ('up').
  const waitsForLink = useRef<false | 'back' | 'up'>(false)
  // The line the kept take is offered with: it leaves with the take.
  const retryLine = useRef<string | null>(null)
  // A take that found no way to the Mac while the link looked up is tried once more by itself (waitForLink): the
  // clock of that try, and whether this take has had it.
  const linkRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const linkTried = useRef(false)
  /** Lets the kept take go, and its line with it. `again`: only to try it again by itself (the try it had stays spent). */
  const dropVoiceRetry = useCallback((again = false) => {
    clearTimeout(retryTimer.current)
    retryTimer.current = undefined
    clearTimeout(linkRetry.current)
    linkRetry.current = undefined
    if (!again) linkTried.current = false
    retryUntil.current = 0
    waitsForLink.current = false
    kept.current.drop()
    // Left on screen, the line would promise a recording that is no longer there.
    const line = retryLine.current
    retryLine.current = null
    if (line !== null) setNote((current) => (current === line ? '' : current))
    setRetryNote(null)
  }, [])
  const offerVoiceRetry = useCallback((why: string, until = Date.now() + retryAudioMs, forLink: false | 'back' | 'up' = false) => {
    clearTimeout(retryTimer.current)
    retryUntil.current = until
    waitsForLink.current = forLink
    retryLine.current = why
    setNote(why)
    setRetryNote(why)
    retryTimer.current = setTimeout(() => {
      // Its time is up: the line says so in the take's place, whatever line was up by then.
      retryLine.current = null
      setNote(t('chat.dictadoReintentoVencido'))
      dropVoiceRetry()
    }, Math.max(0, until - Date.now()))
  }, [dropVoiceRetry])
  const sentTimer = useRef<number | undefined>(undefined)
  const field = useRef<HTMLTextAreaElement>(null)
  const surface = useRef<HTMLFormElement>(null)
  const attachFromEditor = useRef<HTMLTextAreaElement | null>(null)
  const attachmentScope = useRef(0)
  const pickerScope = useRef<number | null>(null)
  // The system's chooser behind the + (chat/chooser.ts): a tap while the menu she closed still lets go waits for it.
  const [systemChooser] = useState(chooser)
  const pickerInput = useRef<HTMLInputElement | null>(null)
  useLayoutEffect(() => () => {
    attachmentScope.current++
    pickerScope.current = null
    attachFromEditor.current = null
    systemChooser.forget()
  }, [conversationId, viewKey, incognito, locked, systemChooser])
  useEffect(() => {
    // Only a touch closes the iPhone's menu from the page; a desktop's chooser is modal and no click gets past it.
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') systemChooser.touch(e.target === pickerInput.current, performance.now())
    }
    // Before the +'s own click: the menu takes the touch that closes it whole, so a click of that touch says none was there.
    const click = () => systemChooser.clicked()
    const away = () => { if (document.hidden) systemChooser.forget() }
    document.addEventListener('pointerdown', down, { capture: true, passive: true })
    document.addEventListener('click', click, true)
    document.addEventListener('visibilitychange', away)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('click', click, true)
      document.removeEventListener('visibilitychange', away)
    }
  }, [systemChooser])
  // The tap that waited for the menu to let go: the chooser opens now, unless the + went away, went grey or was covered.
  const openWaiting = (input: HTMLInputElement) => {
    if (input.isConnected === false || input.disabled || input.closest('[inert]') || document.hidden) return false
    try {
      input.showPicker()
    } catch {
      // Too long after her touch for the system: the + is as it was, and her next tap opens it.
      return false
    }
    pickerScope.current = attachmentScope.current
    return true
  }
  const afterFilePicker = useCallback((input: HTMLInputElement) => {
    const editor = attachFromEditor.current
    attachFromEditor.current = null
    pickerScope.current = null
    if (editor && field.current === editor && !editor.disabled && !editor.closest('[inert]') && !document.hidden &&
      (document.activeElement === input || document.activeElement === document.body)) editor.focus({ preventScroll: true })
  }, [])
  const filePicker = useCallback((input: HTMLInputElement | null) => {
    if (!input) return
    pickerInput.current = input
    // A tap that waited opens the chooser again: the field she was writing in waits for that one to close.
    const cancel = () => { if (!systemChooser.answered('cancel', performance.now())) afterFilePicker(input) }
    input.addEventListener('cancel', cancel)
    return () => {
      input.removeEventListener('cancel', cancel)
      if (pickerInput.current === input) pickerInput.current = null
      systemChooser.forget()
      attachFromEditor.current = null
      pickerScope.current = null
    }
  }, [afterFilePicker, systemChooser])
  const dictationMeter = useDictationMeter(() => setVoice('recording'))
  const microphone = useRef<HTMLButtonElement>(null)
  const recorder = useRef<Recorder | null>(null)
  const liveVoice = useRef<ReturnType<typeof chatDictation>>(undefined)
  const [voicePreview, setVoicePreview] = useState('')
  const closeLiveVoice = useCallback(() => {
    liveVoice.current?.cancel()
    liveVoice.current = undefined
    setVoicePreview('')
  }, [])
  // The take that is ending: its last samples are waited for (finishVoice).
  const ending = useRef<Recorder | null>(null)
  // The take on its way to the Mac to be written down (writeDown), until its words are in the field or it failed.
  const writing = useRef<Take | null>(null)
  // Until when that take may be kept, when it had waited before (0: it has not): trying again by itself, or being
  // set aside meanwhile, does not begin its time anew.
  const writingUntil = useRef(0)
  // The base this field was drawn for (components/take.ts): what it sets aside is for that base only.
  const audioBase = useStore(() => takesBase())
  const parkingBase = useRef(audioBase)
  const voiceRequest = useRef(0)
  const sendTranscript = useRef<{ request: number; words: string } | null>(null)
  const voiceUpload = useRef<AbortController | null>(null)
  const nativeBackground = useRef(false)
  const voiceSuspension = useRef<{ until: number; timer: ReturnType<typeof setTimeout>; wake?: () => void } | null>(null)
  const clearVoiceSuspension = useCallback(() => {
    const suspended = voiceSuspension.current
    voiceSuspension.current = null
    if (!suspended) return
    clearTimeout(suspended.timer)
    suspended.wake?.()
  }, [])
  const returnToField = useRef(false)
  const dictateSelection = useRef<{ request: number; start: number; end: number; focus: boolean } | null>(null)
  const spoken = useRef<[number, number][]>([])
  const draftText = useRef(text)
  draftText.current = text
  const conversation = useRef(conversationId)
  conversation.current = conversationId
  const draftView = useRef(viewKey)
  draftView.current = viewKey
  const previousView = useRef<string | undefined>(undefined)
  const hidden = useRef(incognito)
  hidden.current = incognito

  const selectionToRestore = useRef<{ view: string; range: DraftSelection } | undefined>(undefined)
  // On iOS, entering an unfocused editor with a tap also moves the caret. The first tap after
  // returning to a selection resumes editing it. Later taps and deliberate drags work normally.
  const mobileSelection = useRef<{ view: string; range: DraftSelection } | undefined>(undefined)
  const touchStart = useRef<{ x: number; y: number; at: number } | undefined>(undefined)

  // Each conversation keeps what she was writing in it.
  useLayoutEffect(() => {
    if (!conversationId && previousView.current === viewKey) return
    const sameView = previousView.current === viewKey
    previousView.current = conversationId ? viewKey : undefined
    // A route can change underneath the same editor while a send is in flight.
    // Keep its selection and attachments; the real recipient still controls draft privacy.
    if (sameView && !incognito && !locked) return
    mobileSelection.current = undefined
    touchStart.current = undefined
    const entry = conversationId ? readDraftEntry(viewKey, incognito, conversationId) : undefined
    // Words held for the link, or that did not go, wait in the draft too (views/Faro.tsx), in case the app is closed
    // meanwhile; while their bubble is there they are not offered again: sent twice, Faro would get them twice.
    const draft = entry && !inTheThread(entry.unsent) ? entry : undefined
    const restored = draft?.t ?? ''
    selectionToRestore.current = viewKey && draft?.selection && !locked ? { view: viewKey, range: draft.selection } : undefined
    spoken.current = []
    setText(restored)
    // Another field from here on: what she had attached is the chat's she is leaving (fieldEpoch).
    fieldEpoch.current++
    setSendsWhenRead(false)
    setImages([])
    setArriving([])
    setDocs([])
    setPointed([])
    setNote('')
  }, [conversationId, viewKey, incognito, locked])

  useLayoutEffect(() => {
    const restore = selectionToRestore.current
    const el = field.current
    if (!restore || restore.view !== viewKey || !el || el.value !== text || !text) return
    const draft = readDraftEntry(viewKey, incognito, conversationId)
    if (draft?.t !== text) return
    el.setSelectionRange(restore.range.start, restore.range.end, restore.range.direction)
    if (mobileLayout && document.activeElement !== el && restore.range.start !== restore.range.end) mobileSelection.current = restore
    selectionToRestore.current = undefined
  }, [text, viewKey, conversationId, incognito])

  useEffect(() => {
    if (olderDraft && viewKey && conversationId && !incognito && !locked &&
        adoptOlderDraft(olderDraft, viewKey, conversationId)) {
      setText(readDraft(viewKey, false, conversationId))
    }
  }, [olderDraft, viewKey, conversationId, incognito, locked])

  useLayoutEffect(() => {
    parkingBase.current = audioBase
    return () => {
      voiceRequest.current++
      clearVoiceSuspension()
      const local = liveVoice.current?.localOnly
      closeLiveVoice()
      // The field goes away (another chat, a question that takes it, a full-screen wait)
      // with something she said not written down yet: a take that waited for the link, one on its way to the Mac, one
      // still recording. It is set aside for this chat (components/take.ts parkTake), in memory only and never past
      // its time, and written down when the field is hers again (below). Never an incognito chat's: its audio goes
      // with its field. What the Mac refused, and she was offered to try again by hand, is let go.
      const waited = waitsForLink.current && retryUntil.current > Date.now() ? kept.current.takeOut(conversationId) : null
      // (One that waited keeps the time it had left, also when it was on its way again; the others get the time a
      // take may wait for the link.)
      const until = waited ? retryUntil.current : (writing.current && writingUntil.current) || Date.now() + linkWaitMs
      const earlier = waited ?? writing.current
      // (An incognito chat's take is not even put together.)
      if (incognito) recorder.current?.cancel()
      const said = incognito ? null : recorder.current?.stop() ?? null
      const left = earlier && said ? joinTakes(earlier, said) ?? said : earlier ?? said
      if (left && local) left.manualRetry = true
      if (left && viewKey && !incognito) parkTake(viewKey, left, until, Date.now(), parkingBase.current)
      writing.current = null
      writingUntil.current = 0
      ending.current = null
      voiceUpload.current?.abort()
      voiceUpload.current = null
      recorder.current = null
      setVoice('idle')
      // The audio no longer waits here: set aside for this chat, or let go.
      dropVoiceRetry()
      clearTimeout(sentTimer.current)
      setSentPulse(false)
    }
  }, [conversationId, viewKey, incognito, locked, dropVoiceRetry, clearVoiceSuspension, closeLiveVoice, audioBase])

  // What she said here before the field went away is hers again: it waits as a take the link let down does, and is
  // written down by itself as soon as the link is up (writeWaiting). After the draft's effect above: its line stays.
  useLayoutEffect(() => {
    if (!viewKey || !conversationId || incognito || locked) return
    const back = unparkTake(viewKey)
    if (!back) return
    kept.current.keep(back.take, conversationId)
    if (back.take.manualRetry) offerVoiceRetry(t('chat.dictadoParcial'), back.until)
    else offerVoiceRetry(t('chat.dictadoAlReconectar'), back.until, 'up')
  }, [conversationId, viewKey, incognito, locked, offerVoiceRetry])

  // The audio waits only as long as the line that offers the retry is on screen; one that waits for the link, until
  // the link returns (it is written down by itself then).
  useEffect(() => {
    if (waitsForLink.current) return
    if (retryNote === null || note === retryNote) return
    dropVoiceRetry()
  }, [note, retryNote, dropVoiceRetry])

  // The field is as tall as its words, up to its limit (then it scrolls), also when the window gets narrower or wider.
  useLayoutEffect(() => {
    const el = field.current
    if (!el || GROWS) return
    const measure = () => {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [text])

  useLayoutEffect(() => {
    if (voice !== 'idle' || !dictateSelection.current) return
    const { request, start, end, focus } = dictateSelection.current
    dictateSelection.current = null
    const el = field.current
    if (!el || voiceRequest.current !== request) return
    el.setSelectionRange(start, end)
    if (!focus) return
    // The browser can still apply the voice view's visibility until this commit has painted.
    requestAnimationFrame(() => {
      if (voiceRequest.current !== request || field.current !== el || document.hidden) return
      const active = document.activeElement
      if (!active || active === document.body || active === microphone.current) el.focus({ preventScroll: true })
    })
  }, [text, voice])

  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    let selected: { before: string; range: [number, number] } | undefined
    const remember = () => {
      selected = el.selectionEnd > el.selectionStart ? { before: el.value, range: [el.selectionStart, el.selectionEnd] } : undefined
    }
    const applied = () => {
      if (selected) {
        spoken.current = editedDictation(selected.before, el.value, spoken.current, selected.range)
        draftText.current = el.value
        selected = undefined
      }
    }
    // WKWebView exposes the selection to beforeinput, paste and cut. After input, React only sees the new value.
    for (const e of ['beforeinput', 'paste', 'cut']) el.addEventListener(e, remember)
    el.addEventListener('input', applied)
    return () => {
      for (const e of ['beforeinput', 'paste', 'cut']) el.removeEventListener(e, remember)
      el.removeEventListener('input', applied)
    }
  }, [viewKey])

  /** Clears the line over the field, unless it tells of a take that waits for the link: that one stays until then. */
  const clearNote = () => { if (!waitsForLink.current) setNote('') }

  const change = (value: string) => {
    mobileSelection.current = undefined
    spoken.current = editedDictation(draftText.current, value, spoken.current)
    draftText.current = value
    setText(value)
    clearNote()
    // (A password or a key is never kept: writeDraft drops it by itself. Nor is a code something waits for.)
    if (conversationId && getState().codes[conversationId] && codeInChat(value)) clearDraft(viewKey)
    else writeDraft(viewKey, incognito, value, conversationId)
  }

  const add = (list: FileList | File[] | null | undefined) => {
    const offered = [...(list ?? [])]
    if (!offered.length || !conversationId || locked) return
    const epoch = fieldEpoch.current
    const picked = pickAttachments(offered, {
      images: images.length + arriving.length,
      docs: docs.length,
      bytes: images.reduce((n, i) => n + i.bytes, 0) + arriving.reduce((n, a) => n + a.bytes, 0) + docs.reduce((n, d) => n + d.size, 0),
    })
    setNote(picked.refused ? t(REFUSED[picked.refused], refusalVars(picked.refused)) : '')
    // Each picture has its place in the field from this moment, with the light going round it. It is made lighter
    // here (chat/light-picture.ts), one after another, and lands as soon as it is ready; a late one never lands in
    // another chat.
    const places = picked.images.map(({ file }) => ({ key: `p${++pickedN}`, bytes: file.size }))
    if (places.length) setArriving((now) => [...now, ...places])
    picked.images.forEach(({ file, mime }, i) => {
      const { key } = places[i]!
      const landed = () => setArriving((now) => now.filter((a) => a.key !== key))
      void lighten(file, mime).then(
        (light) => {
          if (epoch === fieldEpoch.current) setImages((prev) => (prev.length >= IMAGE_LIMIT ? prev : [...prev, { key, epoch, ...light }]))
          landed()
        },
        () => {
          if (epoch === fieldEpoch.current) {
            setNote(t('chat.noPudeLeerElArchivo'))
            setSendsWhenRead(false)
          }
          landed()
        },
      )
    })
    // So does each document, with its name: from iCloud it may take a while. One that cannot be read leaves by itself.
    for (const { file, kind } of picked.docs) {
      const key = `d${++pickedN}`
      setDocs((now) => [...now, { key, name: file.name, kind, size: file.size }].slice(0, FILE_LIMIT))
      fileBase64(file).then(
        (data) => setDocs((now) => now.map((d) => (d.key === key ? { ...d, data } : d))),
        () => {
          // Taken out meanwhile, or left behind with its chat: nothing to say of it.
          if (!papers.current.some((d) => d.key === key)) return
          leaveOut(key)
          setNote(t('chat.noPudeLeerElArchivo'))
        },
      )
    }
  }
  const leaveOut = (key: string) => {
    setDocs((now) => now.filter((d) => d.key !== key))
    setSendsWhenRead(false)
  }
  // She took it out: it stops crossing, and nothing of it waits on the Mac (the effect on what the field holds).
  const takeOut = (key: string) => setImages((now) => now.filter((img) => img.key !== key))

  const secret = isVaultSecretText(text)
  // A page or an app waits for a code and this can be nothing but one: where it will go («ok 15» stays her words).
  const waiting = useStore((s) => (conversationId ? s.codes?.[conversationId] : undefined))
  // Messages queued during a burst while Faro is still working on the current turn.
  const queuedCount = useStore((s) =>
    conversationId && running
      ? (s.messages?.[conversationId] ?? []).filter((m) => m.role === 'user' && m.queued && !m.failed && !m.pending).length
      : 0,
  )
  const online = useStore((s) => s.conn === 'online')
  const away = useLink() === 'away'
  const codeTo = waiting && codeInChat(text) ? codePlace(waiting) : undefined
  // A draft or dictation begun before a question arrived cannot answer it, nor can a replacement question take it.
  const offered = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!selected || !waiting?.canLookOnce) offered.current = undefined
    else if (!text.trim() && voice === 'idle') offered.current = waiting.id
  }, [selected, waiting, text, voice])
  const lookup = selected && waiting && !images.length && !docs.length && !arriving.length && !pointed.length && codeReply(waiting, offered.current, text) ? waiting : undefined
  const hasContent = !!text.trim() || images.length > 0 || arriving.length > 0 || docs.length > 0 || pointed.length > 0
  const draftLocked = !conversationId || locked
  // The link is not confirmed (api/link.ts), or on the phone there is none.
  const unlinked = reconnecting || (platform === 'mobile' && !online)
  // What reaches the Mac the moment it is pressed (a take to write down again, the task she picks) waits for the link.
  const disabled = draftLocked || unlinked
  // Her message goes while the link comes back: it waits for it (store.ts heldToSend), its bubble saying «Enviando…».
  // Not a password, a provider's key or a code: those leave only on a link that is up, and wait here in the field.
  const sendOff = draftLocked || ((secret || !!codeTo || !!lookup) && unlinked)
  // Whether a take can reach the Mac now. Without the link she can still dictate: the take waits for it (finishVoice).
  const linked = !reconnecting && online
  const noLink = useRef(!linked)
  noLink.current = !linked
  // A picture that is ready leaves for the Mac at once, ahead of her words (api/ahead.ts): by the time she sends, her
  // message only has to name it. With no way to the Mac it waits here and goes inside her message, as it always did;
  // if the way comes back while it is still in the field, it leaves then. Never one of the chat she has just left:
  // as she changes chat this runs once more with the pictures that were in the field before it was emptied.
  useEffect(() => {
    if (!linked || !conversationId || locked || fieldTake !== takes.current) return
    const way = api()
    if (!takesAhead(way)) return
    let left = false
    for (const img of images) {
      if (img.epoch !== fieldEpoch.current || aheads.current.has(img.key)) continue
      const ride = sendAhead(way, conversationId, { mime: img.mime, data: img.data })
      if (!ride) continue
      aheads.current.set(img.key, ride)
      left = true
    }
    if (left) setRides((n) => n + 1)
  }, [images, linked, conversationId, locked])
  // The chat on screen, also while the iPhone reconnects to the Mac.
  const micActive = selected && (viewActive || reconnecting)
  const face = composerFace({ running, hasContent, voice, phone: mobileLayout })

  const offerCodes = useStore(s => s.host === 'app' && s.settings?.autonomy === 'ask' && s.settings?.useCodes === false)
  const [savingCodes, setSavingCodes] = useState(false)
  // A permanent preference is an explicit action on her screen, never inferred from a quoted instruction.
  const wantsCodes = saveCodes && offerCodes && !incognito && !locked && !unlinked && !secret && text.length < 300 &&
    /\b(siempre|always)\b/i.test(text) && codeConsent(text) === 'allow'
  const allowCodes = async () => {
    if (savingCodes || !wantsCodes || !saveCodes) return
    setSavingCodes(true)
    try {
      const saved = await saveCodes()
      setNote(t(saved ? 'chat.codigosGuardados' : 'chat.codigosSinCambio'))
    } catch {
      setNote(t('chat.codigosSinCambio'))
    } finally {
      setSavingCodes(false)
    }
  }
  const send = async () => {
    // Her message took this field already, and it has not been drawn again yet: nothing here is hers to send twice.
    if (fieldTake !== takes.current) return
    const before = draftText.current
    const value = before.trim()
    if (sendOff || voice !== 'idle' || (!value && !images.length && !arriving.length && !docs.length && !pointed.length)) return
    // A secret or a code leaves only on a link that is up (never held): checked on the words as they are now.
    if (unlinked && (isVaultSecretText(value) || !!lookup || (!!waiting && !!codeInChat(value)))) return
    if (lookup && !codeReply(waiting, lookup.id, value)) return
    // What is still being read goes with her words: they leave the moment it is ready (below), never without it.
    if (reading) {
      setSendsWhenRead(true)
      return
    }
    takes.current++
    const shots = images
    // The pictures that left ahead go with the message now: it names the ones that got there, and waits for one
    // still crossing (api/store.ts). They are the message's from here on, not the field's.
    const gone = shots.map((shot) => aheads.current.get(shot.key))
    for (const shot of shots) aheads.current.delete(shot.key)
    const files = docs
    const refs = pointed
    const dictation = spoken.current
    draftText.current = ''
    spoken.current = []
    setText('')
    setImages([])
    setDocs([])
    setPointed([])
    clearNote()
    setSentPulse(true)
    clearTimeout(sentTimer.current)
    sentTimer.current = window.setTimeout(() => setSentPulse(false), 540)
    clearDraft(viewKey)
    field.current?.focus({ preventScroll: true })
    let ok = false
    try {
      // A code goes to the wait the line above the field named, and to no other that took its place meanwhile.
      ok = await onSend({ text: value, images: shots.map(({ mime, data, preview }, i) => ({ mime, data, preview, ...(gone[i] ? { ahead: gone[i] } : {}) })), files: files.map(({ name, kind, data = '', size }) => ({ name, kind, data, size })), ...(refs.length ? { refs } : {}), ...(codeTo && waiting ? { codeWait: waiting.id } : {}), ...(lookup ? { codeLookupWait: lookup.id } : {}) }, dictation.length > 0 && !secret && !codeTo)
    } catch {
      ok = false
    }
    // It could not even be handed over: her words go back where they were — unless she is somewhere else by now,
    // has started writing again, or they are a secret (those never return to a field).
    if (!ok && draftView.current === viewKey && conversation.current === conversationId && !isVaultSecretText(value) && !codeTo) {
      if (!draftText.current) {
        spoken.current = dictation
        draftText.current = before
        setText(before)
        writeDraft(viewKey, incognito, before, conversationId)
      }
      // Back in the field with how each one is doing: one the Mac still has is not sent again. (If she has picked
      // others meanwhile these do not come back, and what they left on the Mac is let go of: the effect above.)
      // With the field gone her words wait in its draft, and there is nowhere for the pictures to come back to.
      if (alive.current) {
        shots.forEach((shot, i) => {
          if (gone[i]) aheads.current.set(shot.key, gone[i]!)
        })
        setRides((n) => n + 1)
        setImages((now) => (now.length ? now : shots))
        setDocs((now) => (now.length ? now : files))
        setPointed((now) => (now.length ? now : refs))
        return
      }
    }
    // They went with her message, it did not go and waits in its bubble with its pictures whole, or it came back to
    // a field that is gone: nothing of them is left waiting on the Mac (one the Mac took with the message is already
    // the conversation's: api/ahead.ts spent).
    for (const ride of gone) ride?.drop()
  }

  // The tap that was kept is served once everything is ready and there is somewhere to send: while the field has no
  // conversation under it yet (it is still being read) it goes on waiting, the button still pressed.
  const sendNow = useRef(send)
  sendNow.current = send
  // Only the explicit arrow while recording asks to send. Stop, release, a
  // delayed retry or a return from another app always leave an editable draft.
  useEffect(() => {
    const pending = sendTranscript.current
    if (!pending || voice !== 'idle') return
    sendTranscript.current = null
    if (pending.request !== voiceRequest.current || pending.words !== text || draftText.current !== text ||
        !selected || !viewActive || document.hidden || nativeBackground.current || disabled || waiting ||
        images.length || docs.length || pointed.length || arriving.length || guardOf(text) ||
        surface.current?.closest('[inert]')) return
    void sendNow.current()
  }, [voice, text, selected, viewActive, disabled, waiting, images, docs, pointed, arriving])
  useEffect(() => {
    if (reading || !sendsWhenRead || !conversationId) return
    setSendsWhenRead(false)
    void sendNow.current()
  }, [reading, sendsWhenRead, conversationId])

  useImperativeHandle(
    ref,
    () => ({
      fill: (value) => {
        spoken.current = []
        setText(value)
        writeDraft(draftView.current, hidden.current, value, conversation.current)
        requestAnimationFrame(() => {
          const el = field.current
          if (!el) return
          el.focus()
          el.setSelectionRange(value.length, value.length)
        })
      },
      quote: (value) => {
        const el = field.current
        const next = el?.value.trim() ? `${value}${el.value}` : value
        spoken.current = editedDictation(draftText.current, next, spoken.current)
        setText(next)
        writeDraft(draftView.current, hidden.current, next, conversation.current)
        requestAnimationFrame(() => {
          const now = field.current
          if (!now) return
          now.focus()
          now.setSelectionRange(next.length, next.length)
        })
      },
      focus: () => field.current?.focus(),
      point: (more) => {
        setPointed((now) => addPointed(now, more))
        clearNote()
        requestAnimationFrame(() => {
          const el = field.current
          if (!el) return
          el.focus()
          el.setSelectionRange(el.value.length, el.value.length)
        })
      },
      submitIfUnchanged: (expected) => {
        if (disabled || voice !== 'idle' || draftText.current.trim() !== expected || images.length || arriving.length || docs.length || pointed.length || codeTo || secret) return false
        void send()
        return true
      },
      restoreIfEmpty: (value) => {
        if (draftText.current || voice !== 'idle' || images.length || arriving.length || docs.length || pointed.length || locked) return
        change(value)
      },
      free: () => voice === 'idle' && !recorder.current && !voiceUpload.current && !draftText.current && !images.length && !arriving.length && !docs.length && !pointed.length,
      say: setNote,
    }),
  )

  // ── The voice ──

  const cancelVoice = useCallback(() => {
    voiceRequest.current++
    clearVoiceSuspension()
    closeLiveVoice()
    voiceUpload.current?.abort()
    voiceUpload.current = null
    // She took it back: nothing of it is left to be set aside.
    writing.current = null
    writingUntil.current = 0
    ending.current = null
    recorder.current?.cancel()
    recorder.current = null
    setVoice('idle')
  }, [clearVoiceSuspension, closeLiveVoice])

  // Taking the microphone in another Faro window is explicit cancellation. Never
  // finish and auto-send the old take, nor park it to resume in this conversation.
  useLayoutEffect(() => window.faroDesktop?.onVoiceTaken?.(() => {
    if (recorder.current || voiceUpload.current) cancelVoice()
  }), [cancelVoice])

  const cancelFromControl = useCallback(() => {
    // The microphone becomes focusable again after an in-flight transcription is cancelled.
    flushSync(cancelVoice)
    microphone.current?.focus({ preventScroll: true })
  }, [cancelVoice])

  const leaveVoice = useCallback(() => {
    cancelVoice()
    if (kept.current.held) setNote('')
    dropVoiceRetry()
  }, [cancelVoice, dropVoiceRetry])

  const expireVoice = useCallback(() => {
    cancelVoice()
    dropVoiceRetry()
    setNote(t('chat.dictadoReintentoVencido'))
  }, [cancelVoice, dropVoiceRetry])

  // For handlers that outlive a render: the latest finishVoice, the check of a take that waits for the link
  // (writeWaiting, below), and the phase she sees.
  const finishing = useRef<() => Promise<void>>(async () => {})
  const writeWaiting = useRef(() => {})
  const phase = useRef(voice)
  phase.current = voice
  /**
   * She left the window, the app or this screen: a take that records ends as if she had pressed stop; one still
   * opening is let go; one that is ending is not waited for any longer (what has arrived is the take).
   */
  const endOnLeave = useCallback(() => {
    const r = recorder.current
    if (!r) return
    if (ending.current === r) r.stop()
    else if (phase.current === 'recording') void finishing.current()
    else cancelVoice()
  }, [cancelVoice])

  const dictating = voice !== 'idle'
  useLayoutEffect(() => {
    // Another place of the app, or a sheet over this one, with the chat still hers underneath: what she was saying
    // is not thrown away. A take that records ends and is written down in her draft, one on its way to the Mac goes
    // on, one that waits goes on waiting; none of them moves the focus to a field she is not looking at.
    const covered = () => {
      returnToField.current = false
      endOnLeave()
    }
    if (!micActive) { covered(); return }
    const form = surface.current
    if (!form || (!dictating && retryNote === null)) return
    if (form.closest('[inert]')) { covered(); return }
    // The HTTP upload can finish independently of the socket. A take still recording goes on through a reconnection:
    // if it ends without the link, it waits for it.
    if (reconnecting && voiceUpload.current) setEditDuringUpload(true)
    if (typeof MutationObserver === 'undefined') return
    // A settings or conversation sheet makes the mounted composer inert without changing its chat.
    const observer = new MutationObserver(() => { if (form.closest('[inert]')) covered() })
    for (let ancestor: HTMLElement | null = form; ancestor; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, { attributeFilter: ['inert'] })
    }
    return () => observer.disconnect()
  }, [micActive, reconnecting, dictating, retryNote, endOnLeave])

  useEffect(() => {
    const suspend = () => {
      // Stop desktop previews immediately. Keep the take for retry if the local worker was interrupted.
      liveVoice.current?.cancel()
      setVoicePreview('')
      endOnLeave()
      // (A take that was ending as she left is on its way to the Mac a moment later: finishVoice.)
      if (platform !== 'mobile' || (!voiceUpload.current && !ending.current)) return
      // The recording has stopped. Keep the same HTTP attempt in memory and never focus the editor on return.
      returnToField.current = false
      setEditDuringUpload(true)
      if (!voiceSuspension.current) {
        const until = Date.now() + linkWaitMs
        voiceSuspension.current = { until, timer: setTimeout(expireVoice, linkWaitMs) }
      }
    }
    const wake = () => {
      if (nativeBackground.current || document.hidden) return
      const suspended = voiceSuspension.current
      if (!suspended) { writeWaiting.current(); return }
      if (Date.now() >= suspended.until) { expireVoice(); return }
      const resume = suspended.wake
      suspended.wake = undefined
      resume?.()
    }
    const visibility = () => { if (document.hidden) suspend(); else wake() }
    const scene = (event: Event) => {
      const foreground = (event as CustomEvent<{ foreground?: boolean }>).detail?.foreground
      if (foreground === undefined) return
      nativeBackground.current = !foreground
      if (foreground) wake(); else suspend()
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', leaveVoice)
    window.addEventListener('faro:scene', scene)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', leaveVoice)
      window.removeEventListener('faro:scene', scene)
    }
  }, [leaveVoice, expireVoice, endOnLeave])
  useEffect(() => {
    // Native permission prompts may blur the window while the mic is opening. A recording take ends, written down.
    if (voice !== 'recording') return
    window.addEventListener('blur', endOnLeave)
    return () => window.removeEventListener('blur', endOnLeave)
  }, [voice, endOnLeave])

  const startVoice = async () => {
    if (!micActive || recorder.current || voiceUpload.current || draftLocked || surface.current?.closest('[inert]')) return
    // After a take that waits for the link, this one has the room the two have together (they are written down as
    // one: withWaiting), less a second: its last block of samples may run a little over.
    const follows = !!waitsForLink.current && kept.current.heldIn(conversationId)
    const room = follows ? MAX_TAKE_SECONDS - kept.current.seconds - 1 : undefined
    if (room !== undefined && room < leastRoomSeconds) {
      // No room after the one that waits: its line says what is kept, and nothing more is recorded until it is written.
      waitForLink(retryUntil.current, waitsForLink.current || 'up')
      return
    }
    voiceRequest.current++
    returnToField.current = !mobileLayout || document.activeElement === field.current
    onVoiceStart?.()
    stopSpeaking()
    if (waitsForLink.current && kept.current.heldIn(conversationId)) {
      // A take that waits for the link stays, with its time begun again: this one will follow it (withWaiting).
      offerVoiceRetry(t('chat.dictadoAlReconectar'), Date.now() + linkWaitMs, waitsForLink.current)
    } else {
      setNote('')
      // A new take replaces the one she was offered to try again.
      dropVoiceRetry()
    }
    // A parked take and a new one must be decoded together, not just the last part.
    const engine = getState().settings?.dictationEngine
    liveVoice.current = undefined
    if (!follows && !noLink.current && (!engine || engine === 'auto' || engine === 'parakeet')) {
      const client = api()
      const host = window.faroDesktop ?? pairedDictation((body, signal) =>
        client.request('POST', '/api/voice/preview', body, {}, 'json', signal))
      liveVoice.current = chatDictation(host, setVoicePreview)
    }
    const r = new Recorder(conversationId, liveVoice.current?.encode)
    recorder.current = r
    dictationMeter.reset()
    setVoice('opening')
    void haptic('medium')
    try {
      await r.start(
        (level, duration) => { if (recorder.current === r) dictationMeter.sample(level, duration) },
        // A full take becomes an editable draft, just like one stopped by hand.
        () => recorder.current === r && void finishVoice(),
        () => {
          if (recorder.current !== r) return
          // The take was ending already: its last samples are not waited for, what has arrived is the take.
          if (ending.current === r) { r.stop(); return }
          // The system took the microphone as she left the app: written down as if she had pressed stop.
          if (document.hidden || nativeBackground.current) { void finishing.current(); return }
          const partial = r.stop()
          const local = liveVoice.current?.localOnly
          closeLiveVoice()
          recorder.current = null
          setVoice('idle')
          // An earlier take that waits for the link goes on waiting as it did, with what this one added to it.
          const waited = kept.current.heldIn(conversationId) ? waitsForLink.current : false
          if (!partial) {
            if (waited) waitForLink(retryUntil.current, noLink.current ? 'up' : waited)
            else setNote(t('chat.microfonoInterrumpido'))
            return
          }
          if (local) partial.manualRetry = true
          kept.current.keep(withWaiting(partial), conversationId)
          // Without the link what was recorded waits for it; with it, she is offered to have it written down.
          if (!local && (noLink.current || waited)) waitForLink(undefined, noLink.current ? 'up' : waited || 'up')
          else offerVoiceRetry(t('chat.dictadoParcial'))
        },
        room,
      )
    } catch (e) {
      r.cancel()
      if (recorder.current !== r) return
      closeLiveVoice()
      recorder.current = null
      setVoice('idle')
      setNote(t(e instanceof DOMException && e.name === 'NotAllowedError' ? 'chat.sinMicrofono' : 'chat.microfonoInterrumpido'))
    }
  }

  /**
   * The take waits for the link, in memory only, and is written down by itself: as soon as the link is up and she is
   * here ('up': the link was down, or the Mac did not answer while she was out of the app); or, when the link looked
   * up and the request still found no way ('back': a tunnel, a network that was changing), once more a moment later,
   * and after that only when the link is seen down and back, or at her touch.
   */
  const waitForLink = (until = Date.now() + linkWaitMs, mode: 'back' | 'up' = noLink.current ? 'up' : 'back') => {
    offerVoiceRetry(t('chat.dictadoAlReconectar'), until, mode)
    clearTimeout(linkRetry.current)
    linkRetry.current = undefined
    if (mode !== 'back' || linkTried.current) return
    linkTried.current = true
    linkRetry.current = setTimeout(() => {
      linkRetry.current = undefined
      if (!waitsForLink.current) return
      waitsForLink.current = 'up'
      writeWaiting.current()
    }, linkRetryMs)
  }

  /**
   * `take` after an earlier one that still waits for the link: said one after the other, they are written down as one,
   * in the order she said them. Too long together to be sent as one, the newer takes the earlier one's place.
   */
  const withWaiting = (take: Take): Take => {
    if (!waitsForLink.current) return take
    const earlier = kept.current.takeOut(conversation.current)
    dropVoiceRetry()
    return (earlier && joinTakes(earlier, take)) || take
  }

  /**
   * Ends the take and has it written down. `linger`: a hold was let go, and her last word may still be in the air
   * (useDictationButton): it listens that much longer first.
   */
  const finishVoice = async (linger = 0, sendAfter = false) => {
    const r = recorder.current
    if (!r || ending.current === r) return
    ending.current = r
    // The last samples are still on their way from the audio thread: a moment, and the take is whole. Not as she
    // leaves the app, where the page may be stopped before that moment passes: what has arrived is the take.
    const heard = document.hidden || nativeBackground.current ? r.stop() : await r.end(linger)
    if (ending.current === r) ending.current = null
    // Let go meanwhile (Esc, another chat, the page closing): that already dealt with it.
    if (recorder.current !== r) return
    recorder.current = null
    if (!heard) {
      closeLiveVoice()
      clearVoiceSuspension()
      setVoice('idle')
      setNote(t('chat.noTeOi'))
      return
    }
    const take = withWaiting(heard)
    if (noLink.current && !liveVoice.current?.localOnly) {
      closeLiveVoice()
      clearVoiceSuspension()
      setVoice('idle')
      kept.current.keep(take, conversation.current)
      waitForLink()
      return
    }
    await writeDown(take, false, 0, sendAfter)
  }
  finishing.current = finishVoice

  /**
   * Writes a take down: the first time, or again after a failure (a failed upload keeps its audio for that).
   * `beside`: by itself, not at her touch (the link returned, the field is hers again): her draft stays in front and
   * hers to edit meanwhile, and the field is not focused when the words arrive.
   */
  const writeDown = async (take: Take, beside = false, until = 0, sendAfter = false) => {
    const where = conversationId
    const request = ++voiceRequest.current
    const here = () => conversation.current === where && voiceRequest.current === request
    const upload = new AbortController()
    voiceUpload.current = upload
    writing.current = take
    writingUntil.current = until
    // (She left the app as the take ended: the draft is not covered when she returns.)
    setEditDuringUpload(beside || !!voiceSuspension.current)
    setVoice('transcribing')
    try {
      const stream = liveVoice.current
      const done = await dictate(kept.current, take, where, async (audio, id) => {
        if (stream) {
          const local = await stream.finish().catch(error => {
            if (stream.localOnly) take.manualRetry = true
            throw error
          })
          if (!here() || upload.signal.aborted) return ''
          if (local !== null) return local
        }
        return transcribe(audio, id, upload.signal, take.manualRetry)
      }, here)
      if ('gone' in done || !here()) return
      const suspended = voiceSuspension.current
      if (suspended && (nativeBackground.current || document.hidden)) {
        await new Promise<void>((resolve) => { suspended.wake = resolve })
      }
      if (!here()) return
      if (suspended && Date.now() >= suspended.until) { expireVoice(); return }
      if ('failed' in done) {
        // It found no way to the Mac (the network failed, not the Mac): the take waits for the link like one finished
        // without it. One that ran out of its time, or that the Mac refused, is offered for a retry by hand.
        // (Never past the time it had left, when it had waited before: another try does not begin that anew.)
        const within = (limit: number) => (until ? Math.min(until, limit) : limit)
        if (!take.manualRetry && neverArrived(done.failed)) { waitForLink(within(suspended?.until ?? Date.now() + linkWaitMs), suspended || noLink.current ? 'up' : 'back'); return }
        const why = timedOut(done.failed) ? t('chat.dictadoTardo') : ownWords(done.failed, 'chat.noPudeEscribirLoQueDijiste')
        offerVoiceRetry(why, within(suspended?.until ?? Date.now() + retryAudioMs))
        return
      }
      linkTried.current = false
      const said = done.said.replace(/\s+/g, ' ').trim()
      const next = withDictation(draftText.current, said)
      if (!next) setNote(t('chat.noTeEntendi'))
      else if (privateDictation(said) || privateDictation(next)) setNote(t('chat.dictadoPrivado'))
      else {
        const direct = sendAfter && !suspended && !draftText.current && !guardOf(said) && !guardOf(next)
        if (direct) sendTranscript.current = { request, words: next }
        const editor = field.current
        dictateSelection.current = editor && document.activeElement === editor && !editor.hasAttribute('inert')
          ? { request, start: editor.selectionStart, end: editor.selectionEnd, focus: false }
          : { request, start: next.length, end: next.length, focus: !direct && !beside && returnToField.current }
        change(next)
        spoken.current.push([next.length - said.length, next.length])
      }
    } catch (e) {
      if (here()) setNote(ownWords(e, 'chat.noPudeEscribirLoQueDijiste'))
    } finally {
      if (voiceUpload.current === upload) voiceUpload.current = null
      if (writing.current === take) {
        writing.current = null
        writingUntil.current = 0
      }
      if (here()) {
        closeLiveVoice()
        clearVoiceSuspension()
        setVoice('idle')
      }
    }
  }

  /** Has the kept take written down again. `auto`: by itself (the link returned, the field is hers again), not at her touch. */
  const retryVoice = (auto = false) => {
    if (phase.current !== 'idle' || recorder.current || voiceUpload.current || disabled) return
    if (Date.now() >= retryUntil.current) {
      dropVoiceRetry()
      setNote(t('chat.dictadoReintentoVencido'))
      return
    }
    const again = kept.current.takeOut(conversationId)
    // (Its time goes with it: what it had left is what it has if this try fails too.)
    const until = retryUntil.current
    dropVoiceRetry(auto)
    setNote('')
    if (again) void writeDown(again, auto, until)
  }

  const discardVoice = () => {
    dropVoiceRetry()
    setNote('')
  }

  // The take that waited for the link is written down by itself once the link is back and she is here to see it.
  writeWaiting.current = () => {
    if (waitsForLink.current === 'up' && linked && !document.hidden && !nativeBackground.current) retryVoice(true)
  }
  useEffect(() => {
    if (!linked) {
      // Seen down: its return is what the take waits for, and a take may be tried by itself again after it.
      linkTried.current = false
      if (waitsForLink.current) {
        waitsForLink.current = 'up'
        clearTimeout(linkRetry.current)
        linkRetry.current = undefined
      }
    }
    writeWaiting.current()
  })

  useEffect(() => {
    if (voice === 'idle') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Esc is this field's only while the field is hers: with another place of the app or a sheet in front it is
      // theirs (it closes them), and what goes on underneath, a take being written down, goes on.
      if (!micActive || surface.current?.closest('[inert]')) return
      e.preventDefault()
      e.stopPropagation()
      cancelFromControl()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [voice, cancelFromControl, micActive])

  const mic = useDictationButton(voice, {
    start: startVoice,
    finish: finishVoice,
    cancel: cancelVoice,
    wake: () => recorder.current?.resume(),
  }, JSON.stringify([conversationId, viewKey, incognito, locked, micActive]))

  const dictationRetry = t(retryNote === t('chat.dictadoParcial') || retryNote === t('chat.dictadoAlReconectar') ? 'chat.transcribirLoGrabado' : 'chat.reintentarDictado')
  const placeholder = locked ? t('choiceCard.respuestaPrivada') : running ? t('chat.anadeAlgo') : mobileLayout ? t('chat.mensajeCorto') : t('chat.escribeleA', { name: agentName })
  const uploadBesideDraft = voice === 'transcribing' && (reconnecting || editDuringUpload)
  const coversDraft = face.voiceBar && !uploadBesideDraft
  // A take that is kept stays in sight with its way to try again, also when another line has taken its line's place
  // (the microphone did not open, the next take heard nothing, a file was refused): out of sight it would only run
  // out of its time.
  const keptLine = retryNote !== null && voice === 'idle' && note !== retryNote ? retryNote : null
  const retryWays = (
    <span className="composer-retry">
      <button type="button" className="dictation-retry-word" onClick={() => retryVoice()} disabled={disabled}>
        {dictationRetry}
      </button>
      <button type="button" className="round small dictation-cancel" aria-label={t('chat.descartarDictado')} title={t('chat.descartarDictado')} onClick={discardVoice}>
        <ChatIcon name="close" size={15} />
      </button>
    </span>
  )
  let editorNotice = note
  if (!editorNotice) {
    if (codeTo) editorNotice = t('chat.codigoIraA', { place: codeTo })
    else if (lookup) editorNotice = t('chat.codigoRespuesta', { place: codePlace(lookup) })
    else if (secret && !locked) editorNotice = t(providerKeyIn(text) ? 'chat.pareceUnaLlave' : 'chat.pareceUnaClave')
    else if (uploadBesideDraft) editorNotice = t('chat.escribiendoLoQueDijiste')
  }

  return (
    <div className="composer-wrap">
      <div className="composer-in">
        {tray}
        {wantsCodes && (
          <div className="topic-destination code-permission">
            <span>{t('chat.lecturaCodigos')}</span>
            <button type="button" disabled={savingCodes} onClick={() => void allowCodes()}>{t('chat.enTodos')}</button>
          </div>
        )}
        {/* The live region is always in the page; only its text comes and goes (a region that appears with its text is not announced). */}
        <div role="status" aria-live="polite">
          {editorNotice && (
            <p className="composer-note">
              {editorNotice}
              {note !== '' && note === retryNote && voice === 'idle' && retryWays}
            </p>
          )}
          {keptLine !== null && (
            <p className="composer-note">
              {keptLine}
              {retryWays}
            </p>
          )}
        </div>
        {/* Her base out of reach (api/link.ts `away`): said here, with the ways out. Outside the live region: App.tsx
            says it once to a screen reader. */}
        {away && (
          <p className="composer-note composer-away">
            {t('ui.sinConexion')}
            <AwayActions className="composer-retry" word="dictation-retry-word" />
          </p>
        )}
        {queuedCount > 0 && (
          <p className="composer-queue" role="status" aria-live="polite">
            <span className="composer-queue-dot" aria-hidden="true" />
            <span>{t('chat.enColaUnoOMas', { n: queuedCount })}</span>
          </p>
        )}
        {/* The sheet of the model and its effort: beside the form, never inside it (chat/ThinkWith.tsx). */}
        <ThinkSheetHost say={setNote} />
        <form
          {...mic.region}
          ref={surface}
          className={`composer${coversDraft ? ' talking' : ''}${sentPulse ? ' sent' : ''}${queuedCount > 0 ? ' has-queue' : ''}`}
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
          onDragOver={(e) => {
            if ([...e.dataTransfer.types].includes('Files')) e.preventDefault()
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return
            e.preventDefault()
            e.stopPropagation()
            add(e.dataTransfer.files)
          }}
        >
          {(images.length > 0 || arriving.length > 0 || docs.length > 0 || pointed.length > 0) && (
            <ul className="attached" aria-label={t('chat.adjuntos')}>
              {images.map((img) => (
                <PictureTile key={img.key} picture={img} ride={aheads.current.get(img.key)} onRemove={() => takeOut(img.key)} />
              ))}
              {/* Just picked: its place is taken while it is made lighter, with the light already going round it. */}
              {arriving.filter((a) => !images.some((img) => img.key === a.key)).map((a) => (
                <li key={a.key} className="attached-pic" data-way="reading" aria-busy="true">
                  <span className="attached-none" />
                  <PictureWay round={21} />
                </li>
              ))}
              {docs.map((doc) => (
                <li key={doc.key} className="attached-doc" aria-busy={doc.data === undefined || undefined}>
                  <DocChip doc={doc} />
                  <button type="button" aria-label={t('chat.quitarArchivo', { name: doc.name })} onClick={() => leaveOut(doc.key)}>
                    <ChatIcon name="close" size={11} />
                  </button>
                </li>
              ))}
              <FieldChips refs={pointed.map((p) => p.shown)} onRemove={(i) => setPointed(pointed.filter((_, k) => k !== i))} />
            </ul>
          )}
          {!face.voiceBar ? (
            <label className="round composer-attach" title={t('chat.adjuntar')}>
              <ChatIcon name="plus" size={22} />
              <input
                key={JSON.stringify([conversationId, viewKey, incognito, locked])}
                ref={filePicker}
                type="file"
                tabIndex={0}
                aria-label={t('chat.adjuntar')}
                accept={ACCEPT}
                multiple
                disabled={draftLocked || voice === 'opening' || (images.length >= IMAGE_LIMIT && docs.length >= FILE_LIMIT)}
                onPointerDown={(event) => {
                  if (event.isPrimary !== false && event.button === 0) event.currentTarget.setAttribute('data-pressed', '')
                  // Back on the + from its own menu, the field she was writing in is still the one to return to.
                  if (document.activeElement === event.currentTarget) return
                  attachFromEditor.current = document.activeElement === field.current ? field.current : null
                }}
                onPointerUp={releaseAttachmentPress}
                onPointerCancel={releaseAttachmentPress}
                onPointerLeave={releaseAttachmentPress}
                onBlur={releaseAttachmentPress}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') attachFromEditor.current = null
                }}
                onClick={(event) => {
                  const input = event.currentTarget
                  if (input.disabled || event.defaultPrevented) return
                  // The menu she closed beside it is still letting go: the system would drop this one, so it waits.
                  if (systemChooser.ask(() => openWaiting(input), performance.now())) pickerScope.current = attachmentScope.current
                  else event.preventDefault()
                }}
                onChange={(event) => {
                  systemChooser.answered('change', performance.now())
                  const input = event.currentTarget
                  // The picker can return during a reconnect to the same chat that opened it.
                  const selected = !input.disabled || pickerScope.current === attachmentScope.current
                    ? Array.from(input.files ?? []) : []
                  input.value = ''
                  afterFilePicker(input)
                  add(selected)
                }}
              />
            </label>
          ) : (
            <button type="button" className="round dictation-cancel" aria-label={t('chat.cancelar')} title={t('chat.cancelar')} onClick={cancelFromControl}>
              <ChatIcon name="close" size={17} />
            </button>
          )}
          <div className="composer-entry">
            <textarea
              ref={field}
              rows={1}
              value={text}
              disabled={draftLocked}
              readOnly={coversDraft}
              inert={coversDraft || undefined}
              aria-hidden={coversDraft || undefined}
              tabIndex={coversDraft ? -1 : undefined}
              maxLength={100_000}
              placeholder={placeholder}
              aria-label={t('chat.mensajePara', { name: agentName })}
              enterKeyHint={mobileLayout ? 'enter' : 'send'}
              autoCapitalize="sentences"
              onChange={(e) => change(e.target.value)}
              onPointerDown={(e) => {
                if (!mobileSelection.current) return
                if (e.isPrimary && (e.pointerType === 'touch' || e.pointerType === 'pen')) {
                  touchStart.current = { x: e.clientX, y: e.clientY, at: performance.now() }
                } else mobileSelection.current = undefined
              }}
              onPointerUp={(e) => {
                const start = touchStart.current
                if (start && (performance.now() - start.at > 550 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10)) mobileSelection.current = undefined
                touchStart.current = undefined
              }}
              onPointerCancel={() => { mobileSelection.current = undefined; touchStart.current = undefined }}
              onContextMenu={() => { mobileSelection.current = undefined }}
              onClick={(e) => {
                const restore = mobileSelection.current
                mobileSelection.current = undefined
                const el = e.currentTarget
                if (!restore || restore.view !== viewKey || locked || el.value !== readDraft(viewKey, incognito, conversationId)) return
                el.focus({ preventScroll: true })
                el.setSelectionRange(restore.range.start, restore.range.end, restore.range.direction)
              }}
              onSelect={(e) => {
                if (locked || selectionToRestore.current || mobileSelection.current) return
                const el = e.currentTarget
                selectDraft(viewKey, incognito, conversationId, el.value, { start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection })
              }}
              onKeyDown={(e) => {
                // On the phone the return key writes a new line and the button sends; Cmd or Ctrl+Return sends there too.
                if (!sendsOnKey({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.nativeEvent.isComposing }, mobileLayout)) return
                e.preventDefault()
                void send()
              }}
              onPaste={(e) => {
                // A picture or a file copied somewhere else; plain words are pasted as words.
                const pasted = [...e.clipboardData.files]
                if (!pasted.length) return
                e.preventDefault()
                add(pasted)
              }}
            />
            <DictationStatus partial={voicePreview} phase={coversDraft ? voice : 'idle'} meter={dictationMeter.meter} clock={dictationMeter.clock} className="voice" />
          </div>
          <div className="composer-go">
            {face.think && <ThinkChip key="think" compact={mobileLayout} />}
            {face.stop && (
              <button type="button" className="round halt" aria-label={t('chat.detener')} title={t('chat.detener')} aria-busy={stopping || undefined} onClick={onStop} disabled={reconnecting}>
                <ChatIcon name="stop" size={18} />
              </button>
            )}
            <DictationControl
              key="microphone"
              ref={microphone}
              phase={voice}
              className="round"
              beginLabel={t('chat.hablar')}
              beginHint={t('chat.hablarComo')}
              disabled={draftLocked && voice === 'idle'}
              {...mic.button}
            />
            {voice === 'recording' && !hasContent && !disabled && !waiting && !waitsForLink.current && (
              <button type="button" className="round send send-recording" aria-label={t('chat.enviarDictado')} title={t('chat.enviarDictado')} onClick={() => void finishVoice(0, true)}>
                <ChatIcon name="send" size={22} />
              </button>
            )}
            {face.go === 'send' && (
              <button key="send" type="submit" className="round send" aria-label={t('chat.enviar')} title={t('chat.enviar')} aria-busy={sendsWhenRead || undefined} disabled={sendOff || voice === 'opening'}>
                <ChatIcon name="send" size={22} />
              </button>
            )}
            {hasContent && face.voiceBar && <span className="round-gap" aria-hidden="true" />}
          </div>
        </form>
      </div>
    </div>
  )
})
