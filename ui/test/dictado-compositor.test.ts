import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { act, createContext, createElement, createRef, Profiler, type ElementType } from 'react'
import { FakeElement, FakeEvent, installDom, type EventInit } from './support/dom.ts'
import { withFields, typeInto } from './support/fields.ts'
import { load } from './support/render.ts'
import { frames } from './support/window.ts'
import { VoiceWav } from '../src/api/voice-pcm.ts'
import { joinTakes, MAX_TAKE_SECONDS } from '../src/components/take.ts'

test('motion reduction disables the visibility transitions that made the first WebKit frame untouchable', () => {
  const css = readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8')
  const still = css.match(/:root\[data-still\] \*,[^{]+\{([^}]+)\}/)?.[1]
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,[^{]+\{([^}]+)\}/)?.[1]
  for (const rule of [still, reduced]) assert.match(rule ?? '', /transition: none !important;/)
})

for (const mobile of [false, true]) test(`the ${mobile ? 'iOS/iPadOS' : 'Mac'} composer edits dictation before an explicit send, cancels capture and rejects late transcripts`, async t => {
  const dom = installDom()
  withFields(dom)
  Object.assign(FakeElement.prototype, {
    setSelectionRange(start: number, end: number) { Object.assign(this, { selectionStart: start, selectionEnd: end }) },
  })
  let voiceTaken: (() => void) | undefined
  const onVoiceTaken = (cb: () => void) => {
    voiceTaken = cb
    return () => { voiceTaken = undefined }
  }
  Object.assign(dom.window, { setTimeout, clearTimeout, ...(!mobile ? { faroDesktop: { onVoiceTaken } } : {}) })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }, frames)
  const saved = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) } })
  Object.assign(globalThis, { location: new URL('http://localhost/') })
  const { createRoot } = await import('react-dom/client')
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  const ref = createRef<{ fill(text: string): void }>()
  const sent: { text: string; spoken: boolean }[] = []
  const viewActive = createContext(true)
  // Most cases exercise WAV dictation on a base that predates live previews.
  const previewOps: string[] = []
  let paired = false
  /** The step of a live preview that the network cuts. */
  let cut = ''
  const request = async (method: string, path: string, body: { op: string }) => {
    assert.equal(method, 'POST')
    assert.equal(path, '/api/voice/preview')
    if (!paired) throw Object.assign(new Error('Unsupported preview'), { status: 404 })
    previewOps.push(body.op)
    if (body.op === cut) throw new TypeError('Load failed')
    if (body.op === 'start') return { ready: true }
    if (body.op === 'pcm') return { partial: 'frase en curso' }
    if (body.op === 'finish') return { text: 'la frase terminada' }
    return {}
  }
  const voice = { request, settings: undefined as { dictationEngine: string } | undefined, onDevice: undefined as true | undefined, opened: 0, cancelled: 0, uploads: 0, woken: 0, signal: undefined as AbortSignal | undefined,
    where: undefined as string | undefined, hasAudio: true, autoFrame: false, open: () => Promise.resolve(),
    take: undefined as { audio: string; seconds: number } | undefined, sent: '',
    // What the last take was asked: how long it may run (after one that waits) and how long its end lingered; and a
    // promise that holds a take's last samples back (none: they are in at once).
    room: undefined as number | undefined, lingered: undefined as number | undefined, lastSamples: undefined as Promise<void> | undefined,
    transcript: () => Promise.resolve('mapas de papel'), frame: (_level: number, _duration: number) => {}, interrupt: () => {} }
  Object.assign(globalThis, { __testFaroVoice: voice, __testFaroViewActive: viewActive })
  const { Composer } = await load<{ Composer: ElementType }>('src/chat/Composer.tsx', {
    'art/sky-motion.ts': 'export const ViewActiveContext = globalThis.__testFaroViewActive',
    'api/platform.ts': `export const mobileLayout = ${mobile}, platform = '${mobile ? 'mobile' : 'web'}', haptic = async () => {}, openExternal = async () => {}`,
    'api/store.ts': "export const getState = () => ({ codes: {}, conn: 'online', settings: globalThis.__testFaroVoice.settings }), useStore = fn => fn(getState()), api = () => globalThis.__testFaroVoice",
    'api/voice.ts': `
      const voice = globalThis.__testFaroVoice
      export class Recorder {
        constructor(id, encode) { this.wav = encode?.(16_000) }
        async start(onFrame, _onFull, onInterrupted, room) {
          voice.opened++; voice.frame = onFrame; voice.interrupt = onInterrupted; voice.room = room
          await voice.open()
          if (this.over) return
          this.listening = true
          this.wav?.append(new Float32Array(8250).fill(.12))
          this.wav?.preview.start(() => {})
          if (voice.autoFrame) onFrame(0, 0.04)
        }
        resume() { voice.woken++ }
        // What has arrived, once: nothing while the microphone still opens, nor after the take was handed over.
        stop() {
          if (!this.over) this.wav?.finish()
          const heard = !this.over && this.listening && voice.hasAudio ? voice.take ?? {audio:'AAEC',seconds:2} : null
          this.over = true
          this.settle?.(heard)
          return heard
        }
        // The take's last samples are in when the test says so (at once, unless it holds them back); a stop or a
        // cancel meanwhile ends the wait with what it leaves, as the real one does.
        end(linger = 0) {
          voice.lingered = linger
          if (!voice.lastSamples || this.over || !this.listening) return Promise.resolve(this.stop())
          return new Promise(resolve => { this.settle = resolve; voice.lastSamples.then(() => { if (!this.over) this.stop() }) })
        }
        cancel() { voice.cancelled++; this.over = true; this.settle?.(null) }
      }
      export const stopSpeaking = () => {}
      export const transcribe = async (audio, where, signal, onDevice) => { voice.onDevice = onDevice; voice.uploads++; voice.sent = audio; voice.where = where; voice.signal = signal; return voice.transcript() }
    `,
  })
  let commits = 0
  const show = (conversationId: string, selected = true, reconnecting = false, incognito = false, locked = false) => act(async () => root.render(createElement(viewActive.Provider, { value: selected && !reconnecting }, createElement(Profiler, { id: 'composer', onRender: () => { commits++ } }, createElement(Composer, {
    ref, conversationId: `${mobile ? 'ios' : 'mac'}-${conversationId}`, incognito, agentName: 'Faro', running: false, locked, selected, reconnecting,
    onSend: async ({ text }: { text: string }, spoken: boolean) => { sent.push({ text, spoken }); return true }, onStop() {},
  })))))
  const mic = () => host.querySelector('button[aria-pressed]')!
  const input = () => host.querySelector('textarea') as FakeElement & { value?: string; defaultValue?: string; selectionStart?: number; selectionEnd?: number }
  const written = () => input().value ?? input().defaultValue ?? ''
  const fire = (el: FakeElement, type: string, init: EventInit = {}) => act(async () => { el.dispatchEvent(new FakeEvent(type, { bubbles: true, ...init })) })
  const press = (type: string, at: number) => fire(mic(), type, { pointerId: 1, timeStamp: at })
  const click = (detail: number) => fire(mic(), 'click', { detail })
  const tap = async (at: number) => { await press('pointerdown', at); await press('pointerup', at + 35); await click(1) }
  const escape = () => act(async () => { dom.window.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })) })
  const note = () => host.querySelector('.composer-note')?.textContent ?? ''
  /** Every line over the field. */
  const notes = () => [...host.querySelectorAll('.composer-note')].map(line => line.textContent ?? '').join(' | ')
  const retry = () => host.querySelector('button.dictation-retry-word')
  const unheard = /No te oí|didn’t hear you/
  // What Faro thinks with: its button stands in the bubble, before the microphone; the host of its sheet beside
  // the form and never inside it, where the form's own gestures and its submit would hear the sheet's.
  const thinks = () => !!host.querySelector('form .composer-go .think-chip')
  try {
    await show('chat-a')
    assert.equal(thinks(), true, 'at rest it is there')
    assert.equal(host.querySelector('.composer-go')!.children[0]!.className, mobile ? 'think-chip compact' : 'think-chip', 'first in the bubble’s buttons')
    assert.ok(host.querySelector('.composer-in .think-host'), 'the sheet has its place')
    assert.equal(host.querySelector('form .think-host'), null, 'and it is not inside the form')
    await act(async () => ref.current!.fill('Quiero'))
    assert.equal(thinks(), !mobile, 'with words to send, on the iPhone it gives its place to «Enviar»')
    const editor = input()
    editor.focus()
    const announcement = host.querySelector('.dictation-announcement')!
    const microphone = mic()
    const attachment = host.querySelector('.composer-attach')
    const sendButton = host.querySelector('.send')
    const status = () => host.querySelector('.dictation-status')
    const timer = () => status()?.querySelector('.dictation-time')
    await tap(100)
    assert.equal(mic(), microphone)
    assert.equal(mic().getAttribute('data-dictation-phase'), 'opening')
    assert.match(mic().getAttribute('aria-label') ?? '', /^(Cancelar dictado|Cancel dictation)$/)
    assert.equal(input(), editor)
    assert.equal(input().hasAttribute('aria-hidden'), false)
    assert.equal(input().hasAttribute('readonly'), false)
    assert.equal(written(), 'Quiero')
    assert.equal(host.querySelector('.composer-attach'), attachment)
    assert.equal(host.querySelector('.send'), sendButton)
    assert.equal(sendButton?.hasAttribute('disabled'), true)
    assert.equal(status(), null, 'waiting for permission or input does not replace the draft with a voice status')
    assert.equal(announcement.textContent, '')
    assert.equal(thinks(), !mobile, 'opening the microphone moves nothing')
    await act(async () => voice.frame(0, 1.24))
    assert.equal(status()?.getAttribute('data-phase'), 'recording', 'silent audio still counts as captured audio')
    assert.equal(thinks(), false, 'the voice is the whole field: nothing else stands in it')
    assert.equal(host.querySelector('.dictation-announcement'), announcement)
    assert.match(announcement.textContent, /^(Grabando|Recording)$/)
    assert.equal(timer()?.textContent, '0:01')
    assert.equal(status()?.textContent, '0:01', 'before the first words the chat shows the meter and clock without a recording banner')
    assert.ok(status()?.querySelector('.dictation-wave'))
    assert.equal(status()?.getAttribute('aria-hidden'), 'true', 'the time does not announce every second')
    const commitsBeforeSamples = commits
    await act(async () => voice.frame(0.2, 2.08))
    assert.equal(timer()?.textContent, '0:02')
    assert.match(announcement.textContent, /^(Grabando|Recording)$/)
    assert.equal(commits, commitsBeforeSamples, 'counting a new second must not render the composer again')
    voice.autoFrame = true
    await tap(230)
    assert.equal(voice.opened, 1)
    assert.equal(voice.uploads, 1)
    assert.equal(written(), 'Quiero mapas de papel')
    assert.equal(input(), editor)
    assert.equal(dom.document.activeElement, editor)
    assert.equal(input().selectionStart, written().length)
    assert.equal(input().selectionEnd, written().length)
    assert.deepEqual(sent, [])
    await act(async () => typeInto(input(), 'Quiero mapas de papel azul'))
    if (mobile) {
      await fire(input(), 'keydown', { key: 'Enter' })
      assert.deepEqual(sent, [], 'the mobile return key keeps editing the draft')
      await fire(host.querySelector('form')!, 'submit')
    } else await fire(input(), 'keydown', { key: 'Enter' })
    assert.deepEqual(sent, [{ text: 'Quiero mapas de papel azul', spoken: true }])

    // A brush the system takes back discards its take; a hold it takes back ends it, written down as a release would.
    const cancellations = voice.cancelled
    await press('pointerdown', 1000); await press('pointercancel', 1100); await click(1)
    assert.equal(voice.opened, 1 + 1)
    assert.equal(voice.cancelled, cancellations + 1, 'an early brush discards its take')
    assert.equal(voice.uploads, 1)
    await press('pointerdown', 1200); await press('pointercancel', 1710); await click(1)
    assert.equal(voice.opened, 1 + 2)
    assert.equal(voice.cancelled, cancellations + 1, 'a hold the system takes back is not thrown away')
    assert.equal(voice.uploads, 2, 'it ends and is written down')
    assert.equal(voice.lingered, 180, 'after listening a moment longer, as when a hold is let go')
    assert.equal(mic().getAttribute('data-dictation-phase'), 'idle')
    assert.equal(written(), 'mapas de papel')
    await act(async () => ref.current!.fill(''))
    let open!: () => void
    voice.open = () => new Promise<void>(resolve => { open = resolve })
    await tap(2000)
    assert.equal(voice.uploads, 2)
    assert.equal(voice.cancelled, cancellations + 1, 'a short tap does not cancel the opening microphone')
    await tap(2300)
    assert.equal(voice.cancelled, cancellations + 1, 'a second tap soon after, while the microphone opens, is not a cancel')
    assert.equal(mic().getAttribute('data-dictation-phase'), 'opening')
    await act(async () => open())
    await tap(2900)
    assert.equal(voice.uploads, 3)
    assert.equal(voice.lingered, 0, 'a tap that stops the take does not linger')
    assert.equal(written(), 'mapas de papel')
    Object.assign(input(), { selectionStart: 0, selectionEnd: 'mapas de papel'.length, value: 'mapas de papel' })
    await fire(input(), 'beforeinput')
    await act(async () => typeInto(input(), 'mapas de cobre'))
    await fire(input(), 'keydown', { key: 'Enter', metaKey: mobile })
    assert.deepEqual(sent.at(-1), { text: 'mapas de cobre', spoken: false })

    // A hold is push-to-talk: letting go ends the take, whatever it heard. The microphone is never left open behind
    // a release: not one that came while it still opened, nor one that heard nothing (she is told).
    await press('pointerdown', 3000); await press('pointerup', 3700); await click(1)
    assert.equal(mic().getAttribute('data-dictation-phase'), 'idle', 'a hold let go while the microphone opens does not leave it on')
    assert.match(note(), unheard)
    assert.equal(voice.cancelled, cancellations + 1)
    assert.equal(voice.uploads, 3)
    await act(async () => open())
    assert.equal(mic().getAttribute('data-dictation-phase'), 'idle', 'the microphone that opens after the release stays closed')
    voice.open = () => Promise.resolve()
    const woken = voice.woken
    voice.hasAudio = false
    await press('pointerdown', 3800); await press('pointerup', 4500); await click(1)
    assert.equal(mic().getAttribute('data-dictation-phase'), 'idle', 'a hold that heard nothing ends too')
    assert.match(note(), unheard)
    assert.ok(voice.woken > woken, 'a release lets the audio engine resume')
    assert.equal(voice.uploads, 3)
    voice.hasAudio = true
    await press('pointerdown', 4520); await press('pointerup', 4980); await click(1)
    assert.equal(voice.uploads, 4, 'a hold let go is written down')
    assert.equal(voice.lingered, 180, 'after listening a moment longer: the release often comes with the last word in the air')
    assert.equal(written(), 'mapas de papel')
    await act(async () => ref.current!.fill(''))

    // The end of a take waits for its last samples. Meanwhile a second press does not end it twice, and leaving the
    // window does not wait any longer: what has arrived is the take.
    let lastSamples!: () => void
    voice.lastSamples = new Promise<void>(resolve => { lastSamples = resolve })
    await click(0); await click(0)
    assert.equal(mic().getAttribute('data-dictation-phase'), 'recording', 'still listening for the last samples')
    assert.equal(voice.uploads, 4)
    await click(0)
    assert.equal(voice.uploads, 4, 'a press while the take ends does not end it again')
    await act(async () => lastSamples())
    assert.equal(voice.uploads, 5, 'the take is written down once its last samples are in')
    assert.equal(written(), 'mapas de papel')
    voice.lastSamples = new Promise<void>(() => {})
    await click(0); await click(0)
    assert.equal(voice.uploads, 5)
    await act(async () => dom.window.dispatchEvent(new FakeEvent('blur')))
    assert.equal(voice.uploads, 6, 'leaving the window ends the wait with what has arrived')
    assert.equal(written(), 'mapas de papel mapas de papel')
    await click(0); await click(0)
    await escape()
    assert.equal(voice.uploads, 6, 'Esc while the take ends takes it back')
    assert.equal(mic().getAttribute('data-dictation-phase'), 'idle')
    voice.lastSamples = undefined
    await act(async () => ref.current!.fill(''))

    // She changes chats while a take is on its way to the Mac. Its answer is not written in the chat she went to, nor
    // the late one in the chat she returns to: what she said waits for its chat, and is written down there again.
    let release!: (s: string) => void
    const releases: ((s: string) => void)[] = []
    voice.transcript = () => new Promise<string>(r => { releases.push(r) })
    await click(0); await click(0)
    const leftSignal = voice.signal
    const uploadsBeforeSwitch = voice.uploads
    await show('chat-b')
    assert.equal(leftSignal?.aborted, true, 'the request of the chat she left is given up')
    assert.equal(retry(), null, 'the other chat is not offered what she said elsewhere')
    assert.equal(note(), '')
    await act(async () => releases[0]!('respuesta ya cancelada'))
    assert.equal(written(), '', 'a late answer is not written in another chat')
    assert.equal(voice.uploads, uploadsBeforeSwitch, 'and that chat does not send it either')
    await show('chat-a')
    assert.equal(voice.uploads, uploadsBeforeSwitch + 1, 'back in its chat, what she said is sent again by itself')
    assert.equal(voice.where, `${mobile ? 'ios' : 'mac'}-chat-a`)
    assert.equal(input().hasAttribute('inert'), false, 'beside her draft, which stays hers meanwhile')
    assert.equal(written(), '', 'the first request is not used, however late it answers')
    await act(async () => releases[1]!('dicho antes de cambiar'))
    assert.equal(written(), 'dicho antes de cambiar')
    assert.equal(retry(), null)
    assert.equal(sent.length, 2)
    await act(async () => ref.current!.fill(''))
    voice.transcript = () => Promise.resolve('…')
    await click(0); await click(0)
    assert.equal(written(), '')
    assert.equal(sent.length, 2)
    voice.transcript = () => Promise.resolve('Mi contraseña es secreto123')
    await act(async () => ref.current!.fill('Borrador anterior'))
    await click(0); await click(0)
    assert.equal(written(), 'Borrador anterior')
    assert.equal(sent.length, 2)

    await click(0)
    const cancel = host.querySelector('form')!.querySelector('button')!
    cancel.focus()
    await fire(cancel, 'click', { detail: 0 })
    assert.equal(dom.document.activeElement, mic())
    await click(0)
    await act(async () => dom.window.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' })))
    assert.equal(dom.document.activeElement, mic())
    assert.equal(written(), 'Borrador anterior')

    voice.hasAudio = false
    await press('pointerdown', 5000); await press('pointerup', 5700)
    const send = host.querySelector('button[type="submit"]')!
    const retargeted = new FakeEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    await act(async () => send.dispatchEvent(retargeted))
    assert.ok(retargeted.defaultPrevented, 'a compatibility click cannot submit the draft after an empty take')
    assert.equal(written(), 'Borrador anterior')
    voice.hasAudio = true

    if (mobile) {
      // In the app the touch itself opens the microphone; a tap leaves the take on and a hold finishes it on release.
      const touch = (type: string, at: number, clientX = 0) => fire(mic(), type, { pointerId: 7, pointerType: 'touch', timeStamp: at, clientX })
      const opened = voice.opened
      const uploads = voice.uploads
      const dropped = voice.cancelled
      await touch('pointerdown', 6000)
      assert.equal(voice.opened, opened + 1, 'the touch opens the microphone before any release')
      await touch('pointerup', 6040)
      await click(1)
      assert.equal(mic().getAttribute('data-dictation-phase'), 'recording', 'a tap leaves the take on')
      await touch('pointerdown', 6200)
      await touch('pointerup', 6240)
      assert.equal(voice.uploads, uploads + 1, 'the captured release stops even when WebKit omits click')
      await click(1)
      assert.equal(voice.opened, opened + 1, 'a compatibility click cannot reopen the input')
      await touch('pointerdown', 6500)
      await touch('pointercancel', 6530)
      await click(1)
      assert.equal(voice.opened, opened + 2)
      assert.equal(voice.cancelled, dropped + 1, 'a brush the system takes back discards its take')
      await touch('pointerdown', 6600)
      await touch('lostpointercapture', 6670)
      await touch('pointerup', 6690)
      await click(1)
      assert.equal(voice.opened, opened + 3, 'losing capture cannot start dictation on a later release')
      assert.equal(voice.cancelled, dropped + 2)
      await touch('pointerdown', 7000)
      assert.equal(voice.opened, opened + 4, 'a hold starts while the finger is still down')
      await fire(mic(), 'pointerdown', { pointerId: 8, pointerType: 'touch', isPrimary: false })
      await fire(input(), 'pointerdown', { pointerId: 1, pointerType: 'mouse', isPrimary: true })
      await touch('pointerup', 7600)
      await click(1)
      assert.equal(voice.uploads, uploads + 2, 'a second finger or a mouse cannot take the held dictation from the original pointer')
      await touch('pointerdown', 7700)
      await touch('pointermove', 8220, 160)
      assert.equal(mic().getAttribute('data-dictation-phase'), 'recording', 'a hold keeps its take wherever the finger drifts')
      await touch('pointerup', 8350, 160)
      await click(1)
      assert.equal(voice.opened, opened + 5)
      assert.equal(voice.uploads, uploads + 3, 'and its release ends it, written down')
      assert.equal(mic().getAttribute('data-dictation-phase'), 'idle')
      await touch('pointerdown', 8500)
      await touch('pointermove', 8560, 160)
      await touch('pointerup', 8580, 160)
      await click(1)
      assert.equal(voice.opened, opened + 6)
      assert.equal(voice.cancelled, dropped + 3, 'sliding off at once discards the take without uploading')
      assert.equal(voice.uploads, uploads + 3)
      // The chat changes under a hold: the gesture is over, and what she was saying waits for its chat.
      await touch('pointerdown', 8700)
      await show('chat-b')
      await touch('pointerup', 8750)
      assert.equal(voice.opened, opened + 7, 'changing conversation invalidates the pending gesture')
      assert.equal(voice.uploads, uploads + 3, 'nothing of it is sent from the other chat')
      await show('chat-a')
      assert.equal(voice.uploads, uploads + 4, 'back in its chat, what she was saying is written down')

      await touch('pointerdown', 9000)
      await act(async () => dom.window.dispatchEvent(new FakeEvent('blur')))
      assert.equal(voice.uploads, uploads + 5, 'losing window focus finishes the held take and writes it down')
      await touch('pointerdown', 9400)
      await touch('pointerup', 9440)
      await click(1)
      assert.equal(voice.opened, opened + 9, 'returning to the window can start again even without a pointerup from the previous hold')
      await escape()
    }

    // Leaving the surface cancels the take without moving focus from another control.
    await click(0)
    const outside = dom.document.createElement('button')
    dom.document.body.appendChild(outside)
    outside.focus()
    await act(async () => dom.window.dispatchEvent(new FakeEvent('pagehide')))
    assert.equal(dom.document.activeElement, outside)
    assert.equal(sent.length, 2)

    voice.transcript = () => Promise.resolve('fragmento conservado')
    await click(0)
    await act(async () => voice.interrupt())
    const fragment = host.querySelector('button.dictation-retry-word')!
    assert.match(fragment.textContent, /^(Transcribir lo grabado|Transcribe recording)$/)
    assert.equal(written(), 'Borrador anterior')
    await fire(fragment, 'click', { detail: 0 })
    assert.equal(written(), 'Borrador anterior fragmento conservado')
    assert.equal(sent.length, 2)

    // Another place of the app in front, the chat still there underneath: what she was saying is not thrown away.
    const uploadsBeforeLeaving = voice.uploads
    const cancellationsBeforeLeaving = voice.cancelled
    await click(0)
    outside.focus()
    await show('chat-a', false)
    assert.equal(voice.cancelled, cancellationsBeforeLeaving, 'a take is not let go because she looked elsewhere')
    assert.equal(voice.uploads, uploadsBeforeLeaving + 1, 'it ends as if she had pressed stop, and is written down')
    assert.equal(dom.document.activeElement, outside, 'without moving the focus to a field she is not looking at')
    await show('chat-a')
    assert.equal(host.querySelector('.dictation-status'), null)
    assert.equal(written(), 'Borrador anterior fragmento conservado fragmento conservado')
    // A take that waits for her «Transcribir lo grabado» stays too, with its line.
    await click(0)
    await act(async () => voice.interrupt())
    assert.ok(retry())
    await show('chat-a', false)
    await show('chat-a')
    assert.ok(retry(), 'what she was offered to transcribe is still there when she is back')
    await fire(retry()!, 'click', { detail: 0 })
    assert.equal(voice.uploads, uploadsBeforeLeaving + 2)
    assert.equal(written(), 'Borrador anterior fragmento conservado fragmento conservado fragmento conservado')
    // One whose microphone still opens is let go.
    voice.autoFrame = false
    await click(0)
    assert.equal(mic().getAttribute('data-dictation-phase'), 'opening')
    await show('chat-a', false)
    assert.equal(voice.cancelled, cancellationsBeforeLeaving + 1, 'a microphone that had not opened is closed')
    assert.equal(voice.uploads, uploadsBeforeLeaving + 2)
    await show('chat-a')
    voice.autoFrame = true

    await click(0)
    await act(async () => dom.window.dispatchEvent(new FakeEvent('blur')))
    assert.equal(host.querySelector('.dictation-status'), null, 'an active microphone stops when the window loses focus')
    assert.equal(voice.uploads, uploadsBeforeLeaving + 3, 'and what it heard is written down, as if she had pressed stop')
    assert.equal(written(), `Borrador anterior${' fragmento conservado'.repeat(4)}`)

    voice.autoFrame = false
    await click(0)
    await act(async () => dom.window.dispatchEvent(new FakeEvent('blur')))
    assert.equal(mic().getAttribute('data-dictation-phase'), 'opening', 'a native permission prompt may temporarily take focus')
    assert.equal(status(), null)
    await click(0)
    assert.equal(voice.uploads, uploadsBeforeLeaving + 3)

    if (mobile) {
      voice.autoFrame = true
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      await click(0); await click(0)
      await show('chat-a', true, true)
      assert.equal(input().hasAttribute('inert'), false)
      assert.equal(input().hasAttribute('aria-hidden'), false)
      await act(async () => typeInto(input(), 'Borrador ampliado durante el corte'))
      await show('chat-a')
      assert.equal(input().hasAttribute('inert'), false, 'coming online does not hide the draft while HTTP is pending')
      await act(async () => typeInto(input(), 'Borrador ampliado después del corte'))
      input().focus()
      Object.assign(input(), { selectionStart: 2, selectionEnd: 5 })
      await act(async () => release('transcripción en tránsito'))
      assert.equal(written(), 'Borrador ampliado después del corte transcripción en tránsito', 'the valid response appends to the latest draft')
      assert.deepEqual([input().selectionStart, input().selectionEnd], [2, 5])

      let reject!: (error: Error) => void
      voice.transcript = () => new Promise<string>((_resolve, refusal) => { reject = refusal })
      await click(0); await click(0)
      const opensBeforeRetry = voice.opened
      const uploadsBeforeRetry = voice.uploads
      await show('chat-a', true, true)
      await act(async () => reject(new Error('red de prueba')))
      assert.equal(retry()?.hasAttribute('disabled'), true, 'a failed upload has to wait for the base')
      await show('chat-a')
      assert.equal(retry()?.hasAttribute('disabled'), false)
      voice.transcript = () => Promise.resolve('dictado recuperado')
      await fire(retry()!, 'click', { detail: 0 })
      assert.equal(voice.opened, opensBeforeRetry, 'retry does not request the microphone again')
      assert.equal(voice.uploads, uploadsBeforeRetry + 1)
      assert.match(written(), /dictado recuperado$/)

      // The link no longer stops a take: it goes on through a reconnection, waits for the link and is written down
      // by itself when the link returns.
      const waiting = /se transcribirá cuando vuelva|will be transcribed when it returns/
      voice.transcript = () => Promise.resolve('dicho sin conexión')
      const uploadsBeforeLink = voice.uploads
      await click(0)
      await show('chat-a', true, true)
      assert.equal(status()?.getAttribute('data-phase'), 'recording', 'losing the connection does not stop the take')
      await click(0)
      assert.equal(voice.uploads, uploadsBeforeLink, 'a take finished without the link is not sent')
      assert.match(note(), waiting)
      assert.match(retry()?.textContent ?? '', /Transcribir lo grabado|Transcribe recording/)
      assert.equal(retry()?.hasAttribute('disabled'), true)
      await act(async () => typeInto(input(), 'Escrito sin conexión'))
      assert.match(note(), waiting, 'writing meanwhile keeps the take that waits for the link')
      assert.equal(mic().hasAttribute('disabled'), false, 'the microphone stays enabled while the link is down')
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeLink + 1, 'the take is written down by itself when the link returns')
      assert.equal(written(), 'Escrito sin conexión dicho sin conexión')
      assert.equal(retry(), null)

      await show('chat-a', true, true)
      await click(0)
      assert.equal(status()?.getAttribute('data-phase'), 'recording', 'a take starts while the iPhone reconnects')
      await escape()
      await show('chat-a')

      // She dictates twice while the link is down: the second take follows the first, and the two are written down
      // as one, in the order she said them. Neither is lost.
      const heardAs = (seconds: number, value: number) => {
        const wav = new VoiceWav(16_000)
        wav.append(new Float32Array(16_000 * seconds).fill(value))
        return wav.finish()!
      }
      const first = heardAs(1, 0.25)
      const second = heardAs(2, -0.5)
      voice.transcript = () => Promise.resolve('lo primero y lo segundo')
      const uploadsBeforeTwo = voice.uploads
      await show('chat-a', true, true)
      voice.take = first
      await click(0); await click(0)
      assert.match(note(), waiting)
      assert.equal(voice.room, undefined, 'a take with nothing before it may run its whole length')
      voice.take = second
      await click(0)
      assert.equal(status()?.getAttribute('data-phase'), 'recording', 'she can dictate again while a take waits')
      assert.equal(voice.room, MAX_TAKE_SECONDS - first.seconds - 1, 'in the room the first leaves, so the two can go as one')
      await click(0)
      assert.match(note(), waiting)
      assert.equal(voice.uploads, uploadsBeforeTwo, 'nothing is sent without the link')
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeTwo + 1, 'the two takes go as one')
      assert.equal(voice.sent, joinTakes(first, second)!.audio, 'the first take, then the second')
      assert.match(written(), /lo primero y lo segundo$/)
      assert.equal(retry(), null)
      // A second take she cancels leaves the first one waiting.
      await show('chat-a', true, true)
      voice.take = first
      await click(0); await click(0)
      await click(0)
      await escape()
      assert.match(note(), waiting, 'cancelling the second take keeps the first')
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeTwo + 2)
      assert.equal(voice.sent, first.audio)
      // After a take that leaves no room, nothing more is recorded: the one that waits is not pushed out.
      await show('chat-a', true, true)
      voice.take = { audio: first.audio, seconds: MAX_TAKE_SECONDS - 2 }
      await click(0); await click(0)
      const opensWithoutRoom = voice.opened
      await click(0)
      assert.equal(voice.opened, opensWithoutRoom, 'the microphone does not open')
      assert.equal(mic().getAttribute('data-dictation-phase'), 'idle')
      assert.match(note(), waiting)
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeTwo + 3)
      assert.equal(voice.sent, first.audio, 'and the one that waited is written down whole')
      voice.take = undefined
      // The microphone is taken away during a second take: the first goes on waiting, with what the second added.
      await show('chat-a', true, true)
      voice.take = first
      await click(0); await click(0)
      voice.take = second
      await click(0)
      await act(async () => voice.interrupt())
      assert.match(note(), waiting, 'an interruption does not push the take that waits out')
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeTwo + 4)
      assert.equal(voice.sent, joinTakes(first, second)!.audio)
      // …and with nothing heard by the second, the first still waits and says so.
      await show('chat-a', true, true)
      voice.take = first
      await click(0); await click(0)
      voice.hasAudio = false
      await click(0)
      await act(async () => voice.interrupt())
      voice.hasAudio = true
      assert.match(note(), waiting)
      assert.ok(retry())
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeTwo + 5)
      assert.equal(voice.sent, first.audio)
      voice.take = undefined

      // The Mac did not answer although the link looked up: the take waits for the link like one finished without it.
      voice.transcript = () => Promise.reject(new TypeError('Load failed'))
      await click(0); await click(0)
      assert.match(note(), waiting)
      const uploadsWithoutAnswer = voice.uploads
      voice.transcript = () => Promise.resolve('sin respuesta del Mac')
      await show('chat-a')
      assert.equal(voice.uploads, uploadsWithoutAnswer, 'with the link up all along, nothing is sent again by itself')
      await show('chat-a', true, true)
      await show('chat-a')
      assert.equal(voice.uploads, uploadsWithoutAnswer + 1, 'once the link has dropped and returned, it is')
      assert.match(written(), /sin respuesta del Mac$/)

      let uploadsBeforeLeavingLink = voice.uploads
      await click(0)
      await show('chat-a', true, true)
      await click(0)
      assert.ok(retry())
      await show('chat-a', false, true)
      assert.equal(voice.uploads, uploadsBeforeLeavingLink, 'nothing is sent without the link')
      await show('chat-a')
      assert.equal(retry(), null)
      assert.equal(voice.uploads, uploadsBeforeLeavingLink + 1, 'another place of the app in front does not forget the recording: with the link back, it is written down')
      uploadsBeforeLeavingLink = voice.uploads

      await click(0)
      await show('chat-a', true, true)
      await act(async () => dom.window.dispatchEvent(new FakeEvent('pagehide')))
      await show('chat-a')
      assert.equal(retry(), null, 'closing the page forgets the recording')
      assert.equal(status(), null)
      assert.equal(voice.uploads, uploadsBeforeLeavingLink)

      const scene = (foreground: boolean) => act(async () => {
        dom.window.dispatchEvent(Object.assign(new FakeEvent('faro:scene'), { detail: { foreground } }))
      })
      const visibility = (hidden: boolean) => act(async () => {
        Object.assign(dom.document, { hidden })
        dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
      })
      voice.transcript = () => Promise.resolve('dicho al salir')
      await click(0)
      await show('chat-a', true, true)
      await scene(false)
      assert.equal(status(), null, 'leaving the app ends the take')
      assert.match(note(), waiting, 'without the link, what it heard waits for her return')
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeLeavingLink, 'nothing is sent while she is away')
      await scene(true)
      assert.equal(voice.uploads, uploadsBeforeLeavingLink + 1, 'it is written down when she is back')
      assert.match(written(), /dicho al salir$/)

      const beforeBackground = written()
      const uploadsBeforeBackground = voice.uploads
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      input().focus()
      await click(0); await click(0)
      await scene(false)
      await visibility(true)
      outside.focus()
      assert.equal(voice.signal?.aborted, false, 'a completed take can finish its existing request')
      await act(async () => release('dictado al volver'))
      assert.equal(written(), beforeBackground, 'a result arriving while hidden waits before touching the draft')
      await scene(true)
      assert.equal(written(), beforeBackground, 'UIKit can enter foreground before the WebView is visible')
      await visibility(false)
      assert.match(written(), /dictado al volver$/)
      const resumedDraft = written()
      await scene(true)
      assert.equal(written(), resumedDraft, 'repeated native and browser foreground events cannot apply twice')
      assert.equal(dom.document.activeElement, outside)
      assert.equal(voice.uploads, uploadsBeforeBackground + 1)

      voice.transcript = () => new Promise<string>((_, failure) => { reject = failure })
      await click(0); await click(0)
      await scene(false)
      await act(async () => reject(new Error('red de prueba')))
      assert.equal(retry(), null, 'an interrupted HTTP request waits for the return to offer a retry')
      const uploadsAfterError = voice.uploads
      await scene(true)
      assert.ok(retry())
      assert.equal(voice.uploads, uploadsAfterError)
      voice.transcript = () => Promise.resolve('reintento explícito')
      await fire(retry()!, 'click', { detail: 0 })
      assert.equal(voice.uploads, uploadsAfterError + 1)
      assert.match(written(), /reintento explícito$/)

      // The Mac did not answer while she was away: back with the link up, the take is tried again by itself.
      voice.transcript = () => new Promise<string>((_, failure) => { reject = failure })
      await click(0); await click(0)
      await scene(false)
      await act(async () => reject(new TypeError('Load failed')))
      const uploadsCutOff = voice.uploads
      voice.transcript = () => Promise.resolve('cortado al salir')
      await scene(true)
      assert.equal(voice.uploads, uploadsCutOff + 1)
      assert.match(written(), /cortado al salir$/)
      assert.equal(retry(), null)

      // Hidden while recording: the take ends and is written down, as if she had pressed stop.
      voice.transcript = () => Promise.resolve('dicho al ocultar')
      const uploadsBeforeHiding = voice.uploads
      await click(0)
      await visibility(true)
      assert.equal(status(), null)
      assert.equal(voice.uploads, uploadsBeforeHiding + 1)
      await visibility(false)
      assert.match(written(), /dicho al ocultar$/)

      await show('incognito-fixture', true, false, true)
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      await click(0); await click(0)
      assert.equal(voice.where, 'ios-incognito-fixture')
      await scene(false)
      await act(async () => release('frase privada suspendida'))
      assert.equal(written(), '')
      await scene(true)
      assert.equal(written(), 'frase privada suspendida')
      assert.equal([...saved.values()].some(value => value.includes('frase privada suspendida')), false)

      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      await click(0); await click(0)
      const oldSignal = voice.signal
      await scene(false)
      await show('chat-a')
      assert.equal(oldSignal?.aborted, true, 'leaving incognito aborts any finished take still pending')
      await act(async () => release('pertenece al chat privado'))
      await scene(true)
      assert.doesNotMatch(written(), /pertenece al chat privado/)
      assert.equal(retry(), null)
      // An incognito chat's audio goes with its field: it was not set aside, so nothing can take it back later (not
      // even a chat with the same key that is not incognito).
      const uploadsAfterIncognito = voice.uploads
      await show('incognito-fixture', true, false, true)
      assert.equal(retry(), null)
      await show('incognito-fixture')
      assert.equal(retry(), null)
      assert.equal(voice.uploads, uploadsAfterIncognito, 'what was said in incognito is never sent again')
      await show('chat-a')

      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      await click(0); await click(0)
      const closingSignal = voice.signal
      await scene(false)
      await act(async () => dom.window.dispatchEvent(new FakeEvent('pagehide')))
      assert.equal(closingSignal?.aborted, true, 'the page being closed differs from a temporary scene suspension')
      await act(async () => release('borrador de una página cerrada'))
      await scene(true)
      assert.doesNotMatch(written(), /página cerrada/)

      // A take that waits for the link stays with its chat when she goes to another: it is not offered there, and is
      // written down by itself in its own chat when she is back and the link is up.
      voice.transcript = () => Promise.resolve('dicho en su chat')
      const uploadsBeforeOtherChat = voice.uploads
      await click(0)
      await show('chat-a', true, true)
      await click(0)
      assert.ok(retry())
      await show('chat-b', true, true)
      assert.equal(retry(), null, 'another chat is not offered a take said elsewhere')
      assert.equal(note(), '')
      await show('chat-b')
      assert.equal(voice.uploads, uploadsBeforeOtherChat, 'nor does it send it when the link returns there')
      assert.equal(written(), '')
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeOtherChat + 1, 'back in its chat, it is written down by itself')
      assert.equal(voice.where, 'ios-chat-a')
      assert.match(written(), /dicho en su chat$/)
      assert.equal(retry(), null)

      // A question takes the field while a take waits for the link: what she said is kept for when the field is hers.
      voice.transcript = () => Promise.resolve('dicho antes de la pregunta')
      await click(0)
      await show('chat-a', true, true)
      await click(0)
      assert.ok(retry())
      await show('chat-a', true, false, false, true)
      assert.equal(voice.uploads, uploadsBeforeOtherChat + 1, 'nothing is written into a field that takes no words')
      assert.equal(retry(), null)
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeOtherChat + 2)
      assert.match(written(), /dicho antes de la pregunta$/)

      // Written down by itself, a take does not take the field from her: the draft stays in front and hers to edit,
      // and the field is not focused when the words arrive.
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      await click(0)
      await show('chat-a', true, true)
      await click(0)
      await act(async () => typeInto(input(), 'Sigo escribiendo'))
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeOtherChat + 3)
      assert.equal(input().hasAttribute('inert'), false, 'the draft is not covered while the take is written down by itself')
      assert.equal(status(), null)
      assert.match(note(), /Transcribiendo|Transcribing/)
      await act(async () => typeInto(input(), 'Sigo escribiendo más'))
      outside.focus()
      await act(async () => release('y esto lo dije'))
      assert.equal(written(), 'Sigo escribiendo más y esto lo dije')
      assert.equal(dom.document.activeElement, outside)

      // The Mac took too long: that is not the link. She is told, and offered to try again by hand.
      voice.transcript = () => Promise.reject(Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }))
      await click(0); await click(0)
      assert.match(note(), /Tardó demasiado|took too long/)
      assert.match(retry()?.textContent ?? '', /Volver a intentarlo|Try again/)
      assert.equal(retry()?.hasAttribute('disabled'), false)
      const uploadsTimedOut = voice.uploads
      await show('chat-a', true, true)
      await show('chat-a')
      assert.equal(voice.uploads, uploadsTimedOut, 'a take that ran out of time is not sent again by itself')
      voice.transcript = () => Promise.resolve('a la segunda')
      await fire(retry()!, 'click', { detail: 0 })
      assert.equal(voice.uploads, uploadsTimedOut + 1)
      assert.match(written(), /a la segunda$/)

      t.mock.timers.enable({ apis: ['setTimeout'] })
      let wall = Date.now()
      const suspendedClock = t.mock.method(Date, 'now', () => wall)
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      await click(0); await click(0)
      const expirySignal = voice.signal
      await scene(false)
      await act(async () => release('un borrador vencido'))
      wall += 600_000 // UIKit may freeze JavaScript timers during suspension; wall time still advances.
      await scene(true)
      assert.equal(expirySignal?.aborted, true)
      assert.doesNotMatch(written(), /un borrador vencido/)
      assert.equal(retry(), null)
      await click(0)
      await show('chat-a', true, true)
      await click(0)
      await act(async () => t.mock.timers.tick(599_999))
      assert.ok(retry())
      await act(async () => t.mock.timers.tick(1))
      suspendedClock.mock.restore()
      assert.equal(retry(), null, 'a take that waited ten minutes for the link is let go')
      assert.match(host.querySelector('.composer-note')?.textContent ?? '', /caducó|expired/)
      await show('chat-a')
      assert.equal(sent.length, 2, 'restored dictation never sends the message by itself')

      // The Mac did not answer although the link looked up (a tunnel, a network that was changing): the take is tried
      // once more by itself a moment later, and after that only when the link is seen down and back, or at her touch.
      voice.transcript = () => Promise.reject(new TypeError('Load failed'))
      const uploadsBeforeAlone = voice.uploads
      await click(0); await click(0)
      assert.equal(voice.uploads, uploadsBeforeAlone + 1)
      assert.match(note(), /se transcribirá cuando vuelva|will be transcribed when it returns/)
      await act(async () => t.mock.timers.tick(3_999))
      assert.equal(voice.uploads, uploadsBeforeAlone + 1)
      await act(async () => t.mock.timers.tick(1))
      assert.equal(voice.uploads, uploadsBeforeAlone + 2, 'one try by itself, four seconds later')
      assert.ok(retry(), 'it failed again: the take still waits')
      await act(async () => t.mock.timers.tick(60_000))
      assert.equal(voice.uploads, uploadsBeforeAlone + 2, 'and no more by itself while the link looks up')
      voice.transcript = () => Promise.resolve('al fin escrito')
      await show('chat-a', true, true)
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeAlone + 3, 'the link seen down and back is another chance')
      assert.match(written(), /al fin escrito$/)
      assert.equal(retry(), null)
      // A take set aside for its chat is not kept past its time either.
      voice.transcript = () => Promise.resolve('demasiado tarde')
      await click(0)
      await show('chat-a', true, true)
      await click(0)
      assert.ok(retry())
      await show('chat-b')
      await act(async () => t.mock.timers.tick(600_000))
      await show('chat-a')
      assert.equal(retry(), null, 'ten minutes later there is nothing to take back')
      assert.equal(voice.uploads, uploadsBeforeAlone + 3)
      assert.doesNotMatch(written(), /demasiado tarde/)

      // The iPhone's tunnel gave no way to the Mac: that is the link too, not a refusal. The take waits for it.
      voice.transcript = () => Promise.reject(Object.assign(new Error('El túnel a la Mac no respondió'), { tunnel: true }))
      const uploadsBeforeTunnel = voice.uploads
      await click(0); await click(0)
      assert.equal(voice.uploads, uploadsBeforeTunnel + 1)
      assert.match(note(), /se transcribirá cuando vuelva|will be transcribed when it returns/)
      voice.transcript = () => Promise.resolve('por el túnel')
      await show('chat-a', true, true)
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeTunnel + 2)
      assert.match(written(), /por el túnel$/)

      // A take that waits stays in sight, with its way to try again, when another line takes its line's place (here
      // the next take heard nothing); and when its time is up the line says so.
      let wall2 = Date.now()
      const clock2 = t.mock.method(Date, 'now', () => wall2)
      const pass = async (ms: number) => { wall2 += ms; await act(async () => t.mock.timers.tick(ms)) }
      voice.transcript = () => Promise.reject(new TypeError('Load failed'))
      const uploadsBeforeKept = voice.uploads
      await click(0); await click(0)
      await pass(4_000)
      assert.equal(voice.uploads, uploadsBeforeKept + 2, 'its one try by itself found no way either')
      assert.ok(retry())
      voice.hasAudio = false
      await click(0); await click(0)
      voice.hasAudio = true
      assert.match(notes(), unheard)
      assert.match(notes(), /se transcribirá cuando vuelva|will be transcribed when it returns/, 'the take that waits keeps its line')
      assert.ok(retry(), 'and its way to try again')
      assert.equal(voice.uploads, uploadsBeforeKept + 2)
      await pass(600_000)
      assert.equal(retry(), null)
      assert.match(notes(), /caducó|expired/, 'its time up, the line says so')
      assert.doesNotMatch(notes(), unheard)

      // A take's time goes with it. One that waited nine minutes and is on its way to the Mac again when she changes
      // chat is set aside only for the minute it had left: two minutes later there is nothing to take back.
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      const uploadsBeforeLate = voice.uploads
      await click(0)
      await show('chat-a', true, true)
      await click(0)
      assert.ok(retry())
      await pass(540_000)
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeLate + 1, 'the link back, it is on its way by itself')
      await show('chat-b')
      await pass(120_000)
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeLate + 1, 'past its ten minutes it is not sent again')
      assert.equal(retry(), null)
      await act(async () => release('fuera de plazo'))
      assert.doesNotMatch(written(), /fuera de plazo/)
      // (Within its time it is: the same, one minute sooner.)
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      await click(0)
      await show('chat-a', true, true)
      await click(0)
      await pass(540_000)
      await show('chat-a')
      await show('chat-b')
      await pass(30_000)
      voice.transcript = () => Promise.resolve('dentro de plazo')
      await show('chat-a')
      assert.equal(voice.uploads, uploadsBeforeLate + 3)
      assert.match(written(), /dentro de plazo$/)
      clock2.mock.restore()

      // Esc belongs to whatever is in front. With another place of the app over the chat it does not take back a take
      // that is being written down underneath, and it reaches that place (which closes with it).
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      let heardEsc = 0
      const elsewhere = () => { heardEsc++ }
      dom.window.addEventListener('keydown', elsewhere)
      const uploadsBeforeEsc = voice.uploads
      await click(0)
      await show('chat-a', false)
      assert.equal(voice.uploads, uploadsBeforeEsc + 1, 'the take ended and is on its way')
      const underSignal = voice.signal
      await escape()
      assert.equal(underSignal?.aborted, false, 'Esc elsewhere does not take it back')
      assert.equal(heardEsc, 1, 'and the place in front hears its Esc')
      await act(async () => release('dicho bajo otra pantalla'))
      await show('chat-a')
      assert.match(written(), /dicho bajo otra pantalla$/)
      dom.window.removeEventListener('keydown', elsewhere)
      // (With the field hers, Esc takes a take back as it always did.)
      voice.transcript = () => new Promise<string>(resolve => { release = resolve })
      await click(0); await click(0)
      const ownSignal = voice.signal
      await escape()
      assert.equal(ownSignal?.aborted, true)
      await act(async () => release('retirado con Esc'))
      assert.doesNotMatch(written(), /retirado con Esc/)

      // In the app the first touch in every chat opens the microphone at once.
      for (const incognito of [false, true]) {
        await show(`first-touch-${incognito}`, true, false, incognito)
        const before: number = voice.opened
        await fire(mic(), 'pointerdown', { pointerId: 8, pointerType: 'touch', timeStamp: 10_000 })
        assert.equal(voice.opened, before + 1, 'the first touch starts one microphone request in every chat')
        assert.equal(status()?.getAttribute('data-phase'), 'recording')
        await fire(mic(), 'pointerup', { pointerId: 8, pointerType: 'touch', timeStamp: 10_032 })
        await click(1)
        assert.equal(voice.opened, before + 1)
        await escape()
      }
    }
    await show('direct')
    voice.autoFrame = true
    voice.hasAudio = true
    voice.lastSamples = undefined
    const previous = sent.length
    const direct = async (words: string) => {
      voice.transcript = () => Promise.resolve(words)
      await click(0)
      await fire(host.querySelector('.send-recording')!, 'click', { detail: 0 })
    }
    await direct('Busca los horarios del museo')
    assert.equal(sent.length, previous + 1)
    assert.deepEqual(sent.at(-1), { text: 'Busca los horarios del museo', spoken: true })
    assert.equal(written(), '')
    await direct('Mi contraseña es secreto123')
    assert.equal(written(), '')
    await direct('Dime cómo cambiar mi contraseña en Gmail')
    assert.equal(written(), 'Dime cómo cambiar mi contraseña en Gmail')
    assert.equal(sent.length, previous + 1, 'an ambiguous mention is editable but never goes automatically')
    assert.ok(![...saved.values()].some(v => v.includes('secreto123') || v.includes('mi contraseña en Gmail')))
    if (mobile) {
      paired = true
      const before = voice.uploads
      await show('paired-preview')
      await act(async () => typeInto(input(), 'Borrador'))
      await click(0)
      assert.equal(previewOps[0], 'start')
      assert.ok(previewOps.includes('pcm'))
      assert.equal(host.querySelector('.dictation-preview')?.textContent, 'frase en curso')
      assert.equal(written(), 'Borrador')
      assert.ok(![...saved.values()].some(v => v.includes('frase en curso')))
      await click(0)
      assert.equal(previewOps.at(-1), 'finish')
      assert.equal(written(), 'Borrador la frase terminada')
      assert.equal(host.querySelector('.dictation-preview'), null)
      assert.equal(voice.uploads, before, 'the live transcript replaces a second WAV upload')
      await click(0)
      await escape()
      assert.equal(previewOps.at(-1), 'cancel')
      assert.equal(host.querySelector('.dictation-preview'), null)
      assert.equal(written(), 'Borrador la frase terminada')
      assert.equal(sent.length, previous + 1)
      // Faro's own model, also as a base older than this app calls it, and no other engine.
      for (const [dictationEngine, live] of [['auto', true], ['faro', true], ['parakeet', true], ['groq', false], ['mac', false]] as const) {
        voice.settings = { dictationEngine }
        const ops = previewOps.length
        await click(0)
        await escape()
        assert.equal(previewOps.length > ops, live, dictationEngine)
      }
      voice.settings = undefined

      // Written as she speaks, it is still a recording: cut in the middle, it is written down from it by itself, by the
      // base's own engine and no other. She does not have to ask for it.
      const waiting = /se transcribirá cuando vuelva|will be transcribed when it returns/
      const byItself = (words: string, count: number) => {
        assert.equal(voice.uploads, count, words)
        assert.equal(voice.onDevice, true, words)
        assert.ok(written().endsWith(words), written())
        assert.equal(retry(), null, words)
      }
      let uploads = voice.uploads
      const says = (words: string) => { voice.transcript = () => Promise.resolve(words) }
      // The link goes while she speaks, and is back later.
      says('dicho al irse la red')
      await click(0)
      await show('paired-preview', true, true)
      await click(0)
      assert.match(note(), waiting)
      assert.equal(previewOps.at(-1), 'cancel', 'what is not going to end is let go at the base')
      assert.equal(voice.uploads, uploads)
      await show('paired-preview')
      byItself('dicho al irse la red', ++uploads)
      // The network fails before the page has noticed: at once from the recording, with the link up.
      for (const step of ['pcm', 'finish']) {
        cut = step
        says(`cortado en ${step}`)
        await click(0); await click(0)
        byItself(`cortado en ${step}`, ++uploads)
      }
      // Nor could the recording be sent: it waits for the link, still for that engine alone.
      cut = 'finish'
      voice.transcript = () => Promise.reject(new TypeError('Load failed'))
      await click(0); await click(0)
      assert.match(note(), waiting)
      assert.equal(voice.uploads, ++uploads)
      says('dicho al volver la red')
      await show('paired-preview', true, true)
      await show('paired-preview')
      byItself('dicho al volver la red', ++uploads)
      // She leaves the app in the middle of it, or goes to another chat.
      cut = ''
      says('dicho al salir de la app')
      const scene = (foreground: boolean) => act(async () => {
        dom.window.dispatchEvent(Object.assign(new FakeEvent('faro:scene'), { detail: { foreground } }))
      })
      await click(0)
      await scene(false)
      await scene(true)
      byItself('dicho al salir de la app', ++uploads)
      says('dicho al cambiar de chat')
      await click(0)
      await show('paired-other')
      assert.equal(voice.uploads, uploads)
      await show('paired-preview')
      byItself('dicho al cambiar de chat', ++uploads)
      // The system takes the microphone away (a call): what was heard is offered to her, and without the link it waits
      // for it; written down either way by that engine alone.
      says('dicho hasta la llamada')
      await click(0)
      await act(async () => voice.interrupt())
      assert.equal(voice.uploads, uploads)
      await fire(retry()!, 'click', { detail: 0 })
      byItself('dicho hasta la llamada', ++uploads)
      says('dicho hasta la llamada, sin red')
      await click(0)
      await show('paired-preview', true, true)
      await act(async () => voice.interrupt())
      assert.match(note(), waiting)
      await show('paired-preview')
      byItself('dicho hasta la llamada, sin red', ++uploads)
      // The first request never arrived: the base had not begun, so it is a dictation like any other, with the engine
      // of her settings.
      cut = 'start'
      says('sin llegar a empezar')
      await click(0); await click(0)
      assert.equal(voice.uploads, ++uploads)
      assert.equal(voice.onDevice, undefined)
      assert.match(written(), /sin llegar a empezar$/)
      assert.equal(sent.length, previous + 1)
    } else {
      const before = voice.uploads
      let key = ''
      let active = 0
      let publish!: (data: { key: string; partial: string }) => void
      let final: string | null | Promise<string> = 'texto completo'
      const calls: string[] = []
      Object.assign(dom.window, { faroDesktop: {
        onVoiceTaken,
        dictation: async (command: { op: string; key: string }) => {
          calls.push(command.op)
          key = command.key
          return command.op === 'finish' ? final : true
        },
        onDictation(listener: typeof publish) {
          publish = listener
          active++
          return () => { active-- }
        },
      } })
      await show('own')
      await act(async () => typeInto(input(), 'Borrador'))
      await click(0)
      assert.equal(active, 1)
      assert.ok(calls.includes('pcm'), 'PCM sent while the microphone is still open')
      await act(async () => publish({ key, partial: 'texto provisional' }))
      assert.equal(host.querySelector('.dictation-preview')?.textContent, 'texto provisional')
      const liveClock = timer()
      const livePreview = host.querySelector('.dictation-preview')!
      assert.equal(livePreview.getAttribute('dir'), 'auto')
      await act(async () => publish({ key, partial: 'texto provisional corregido' }))
      assert.equal(host.querySelector('.dictation-preview'), livePreview)
      assert.equal(livePreview.textContent, 'texto provisional corregido', 'a hypothesis replaces earlier words in place')
      assert.equal(timer(), liveClock, 'the clock keeps counting while words change')
      assert.match(host.querySelector('.dictation-announcement')!.textContent ?? '', /^(Grabando|Recording)$/)
      await act(async () => publish({ key, partial: '' }))
      assert.equal(host.querySelector('.dictation-preview'), null, 'a cleared hypothesis leaves no stale words')
      await act(async () => publish({ key, partial: 'texto provisional' }))
      assert.equal(written(), 'Borrador')
      assert.ok(![...saved.values()].some(v => v.includes('provisional')))
      await escape()
      assert.equal(active, 0)
      assert.equal(calls.at(-1), 'cancel')
      assert.equal(written(), 'Borrador')
      assert.equal(host.querySelector('.dictation-preview'), null)
      await click(0)
      await click(0)
      assert.equal(written(), 'Borrador texto completo')
      assert.equal(active, 0)
      assert.equal(voice.uploads, before)
      assert.equal(sent.length, previous + 1)
      await show('own-direct')
      await direct('never upload')
      assert.deepEqual(sent.at(-1), { text: 'texto completo', spoken: true })
      assert.equal(sent.length, previous + 2)
      assert.equal(written(), '')
      // Its live engine is cut: the recording is whole, and is written down from it at once, on this computer only.
      final = null
      await direct('escrito desde la grabación')
      assert.deepEqual(sent.at(-1), { text: 'escrito desde la grabación', spoken: true })
      assert.equal(sent.length, previous + 3)
      assert.equal(voice.uploads, before + 1)
      assert.equal(voice.onDevice, true)
      voice.transcript = () => Promise.resolve('dicho al cambiar de chat')
      await click(0)
      const late = publish
      const old = key
      await show('own-neighbor')
      assert.equal(active, 0)
      await act(async () => late({ key: old, partial: 'otro chat' }))
      assert.equal(host.querySelector('.dictation-preview'), null)
      assert.equal(voice.uploads, before + 1, 'nothing of it is sent from another chat')
      await show('own-direct')
      assert.equal(voice.uploads, before + 2)
      assert.equal(voice.onDevice, true, 'back in its chat it is written down by itself, on this computer only')
      assert.equal(written(), 'dicho al cambiar de chat')
      assert.equal(sent.length, previous + 3)
      await act(async () => ref.current!.fill(''))
      const visibility = (hidden: boolean) => act(async () => {
        Object.assign(dom.document, { hidden })
        dom.document.dispatchEvent(new FakeEvent('visibilitychange'))
      })
      voice.transcript = () => Promise.resolve('dicho al ocultar')
      await click(0)
      await visibility(true)
      assert.equal(active, 0)
      assert.equal(calls.at(-1), 'cancel')
      await visibility(false)
      assert.equal(voice.uploads, before + 3)
      assert.equal(voice.onDevice, true)
      assert.equal(written(), 'dicho al ocultar')
      await act(async () => ref.current!.fill(''))
      let finish!: (text: string) => void
      final = new Promise<string>(resolve => { finish = resolve })
      await direct('nunca')
      assert.equal(calls.at(-1), 'finish')
      await escape()
      assert.equal(active, 0)
      await act(async () => finish('ignorar esta respuesta tardía'))
      assert.equal(voice.uploads, before + 3)
      assert.equal(sent.length, previous + 3)
      assert.equal(written(), '')
      // Nor could it be written from the recording: she is offered to try again, still on this computer only.
      final = null
      voice.transcript = () => Promise.reject(new Error('No pude escribir lo que dijiste.'))
      await click(0); await click(0)
      assert.ok(retry())
      voice.onDevice = undefined
      voice.transcript = () => Promise.resolve('recovered draft')
      await fire(retry()!, 'click', { detail: 0 })
      assert.equal(voice.onDevice, true)
      assert.equal(written(), 'recovered draft')
      assert.equal(sent.length, previous + 3, 'a recovered take is for review and never auto-sent')
      await click(0)
      assert.equal(active, 1)
      assert.ok(voiceTaken)
      await act(async () => voiceTaken!())
      assert.equal(active, 0)
      assert.equal(calls.at(-1), 'cancel')
      assert.equal(written(), 'recovered draft', 'other-window input preserves the existing draft')
      assert.equal(retry(), null)
      assert.equal(sent.length, previous + 3)
    }
  } finally {
    await act(async () => root.unmount())
    dom.remove()
    delete (globalThis as any).__testFaroVoice
    delete (globalThis as any).__testFaroViewActive
  }
})
