import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { onSpeaking, speak, stopSpeaking } from '../api/voice.ts'
import { spokenReply } from './chat/spoken-reply.ts'
import type { ChatMessage } from './chat/turn.ts'

interface Reply {
  id: string
  enabled: boolean
  busy: boolean
  messages?: ChatMessage[]
  failed: boolean
  holdInput: (hold: boolean) => void
  onFailure: () => void
}

/** Only a spoken request in this microphone session can arm a reading. A reconnect, typed
 * follow-up or late model response must never start audio in an unattended panel. */
export function useScreenReply({ id, enabled, busy, messages, failed, holdInput, onFailure }: Reply) {
  const failedReading = useEffectEvent(onFailure)
  const [audible, setAudible] = useState(true)
  const [speaking, setSpeaking] = useState(false)
  const armed = useRef<string | undefined>(undefined)
  const playing = useRef<string | undefined>(undefined)
  const cancel = useCallback(() => {
    armed.current = playing.current = undefined
    stopSpeaking()
  }, [])
  const arm = (key?: string) => {
    cancel()
    if (enabled && audible) armed.current = key
  }
  useLayoutEffect(() => {
    setSpeaking(false)
    let resume: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = onSpeaking(key => {
      clearTimeout(resume)
      setSpeaking(!!key)
      if (key) holdInput(true)
      // Keep the loudspeaker tail out of the next utterance.
      else resume = setTimeout(() => holdInput(false), 120)
    })
    const hidden = () => { if (document.hidden) cancel() }
    window.addEventListener('pagehide', cancel)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pagehide', cancel)
      document.removeEventListener('visibilitychange', hidden)
      unsubscribe()
      cancel()
      clearTimeout(resume)
      holdInput(false)
    }
  }, [id, cancel, holdInput])

  useLayoutEffect(() => {
    if (!enabled || !audible || document.hidden) return cancel()
    const request = armed.current
    if (busy || !request || !messages || failed) return
    const reading = spokenReply(messages, id, request)
    if (!reading || reading === 'waiting') return
    armed.current = undefined
    playing.current = request
    void speak(reading.answer, request, id, true).catch(() => {
      if (playing.current === request) failedReading()
    }).finally(() => {
      if (playing.current === request) playing.current = undefined
    })
  }, [enabled, audible, busy, messages, failed, id, cancel])

  return { arm, cancel, speaking, audible, toggle: () => { cancel(); setAudible(was => !was) } }
}
