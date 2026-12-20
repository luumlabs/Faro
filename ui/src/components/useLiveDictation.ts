import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { codeInChat } from '../../../shared/code-given.ts'
import { spoken } from '../../../shared/dictation.ts'
import { draftMayHoldSecret } from '../../../shared/vault-chat.ts'
import { ownWords } from '../api/failed.ts'
import { prepareDictation, Recorder, transcribe } from '../api/voice.ts'
import { VoicePhrases } from '../api/voice-phrases.ts'
import { t } from '../i18n/index.ts'
import { privateDictation } from './private-input.ts'
import type { Take } from './take.ts'

interface Options {
  conversationId: string | undefined
  onPhrase: (text: string) => void
  onError: (message: string) => void
}

interface Session {
  recorder: Recorder
  upload: AbortController
  pending: string[]
  closing: boolean
}

/** Explicit hands-free input in the floating Mac panel. Losing focus to another app is expected. */
export function useLiveDictation(options: Options) {
  const [listening, setListening] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [level, setLevel] = useState(0)
  const current = useRef<Session | null>(null)
  const latest = useRef(options)
  useLayoutEffect(() => { latest.current = options })

  const stop = useCallback(() => {
    const session = current.current
    if (!session) return
    current.current = null
    session.pending.length = 0
    session.upload.abort()
    session.recorder.cancel()
    setListening(false)
    setTranscribing(false)
    setLevel(0)
  }, [])

  useLayoutEffect(() => {
    const hidden = () => { if (document.hidden) stop() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', stop)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [options.conversationId, stop])

  const toggle = useCallback(() => {
    if (current.current) return stop()
    if (document.hidden) return
    const { conversationId } = latest.current
    if (!conversationId) return latest.current.onError(t('quick.despertando'))

    const recorder = new Recorder(conversationId, rate => new VoicePhrases(rate, enqueue, () => {
      // Recorder prewarms when input starts. A local worker serves just one WAV, so let it
      // start again while the next phrase is being spoken. No audio is sent with this hint.
      if (here() && !session.pending.length && recorder.capturedSeconds > 1) prepareDictation(conversationId)
    }))
    const session: Session = { recorder, upload: new AbortController(), pending: [], closing: false }
    current.current = session
    setListening(true)
    const here = () => current.current === session && !document.hidden
    const fail = (message: string) => {
      if (!here()) return
      stop()
      latest.current.onError(message)
    }

    // Keep corrections in the order spoken, including when the previous send is still being acknowledged.
    async function drain() {
      setTranscribing(true)
      try {
        while (session.pending.length && here()) {
          const text = await transcribe(session.pending[0]!, conversationId, session.upload.signal)
          if (!here()) return
          const phrase = spoken(text).replace(/\s+/g, ' ')
          if (phrase) {
            // A pause after “my password is” can put the value in the next clip. Stop the whole
            // session, including its queue, before the next clip goes to the recognizer.
            if (codeInChat(phrase) || privateDictation(phrase) || draftMayHoldSecret(phrase.replace(/[.!?…]+$/, ''))) return fail(t('chat.dictadoPrivado'))
            try {
              await latest.current.onPhrase(phrase)
            } catch {
              return fail(t('quick.screenRetry'))
            }
          }
          session.pending.shift()
        }
        if (!here()) return
        if (session.closing) stop()
        else setTranscribing(false)
      } catch (error) {
        // 412 is the local recognizer's setup advice (language pack, permission, etc.). Other
        // failures may contain a provider's diagnostics or a copy of the original request.
        fail((error as { status?: number } | null)?.status === 412
          ? ownWords(error, 'chat.noPudeEscribirLoQueDijiste')
          : t('chat.noPudeEscribirLoQueDijiste'))
      }
    }
    function enqueue(take: Take) {
      if (!here()) return
      // A stalled recognizer must not accumulate minutes of commands to run later.
      if (session.pending.length >= 4) return fail(t('chat.noPudeEscribirLoQueDijiste'))
      if (session.pending.push(take.audio) === 1) void drain()
    }
    const full = () => {
      if (!here()) return
      session.closing = true
      const last = recorder.stop()
      setListening(false)
      setLevel(0)
      if (last) enqueue(last)
      if (!session.pending.length) stop()
    }
    let nextFrame = 0
    void recorder.start((rms, seconds) => {
      if (!here() || seconds < nextFrame) return
      nextFrame = seconds + 0.06
      setLevel(Math.min(1, Math.round(rms * 800) / 100))
    }, full, () => fail(t('chat.microfonoInterrumpido'))).catch(error => {
      fail(t(error?.name === 'NotAllowedError' ? 'chat.sinMicrofono' : 'chat.microfonoInterrumpido'))
    })
  }, [stop])

  const holdInput = useCallback((hold: boolean) => current.current?.recorder.holdInput(hold), [])
  return { listening, transcribing, level, toggle, stop, holdInput }
}
