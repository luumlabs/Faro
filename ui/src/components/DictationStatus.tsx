import { useCallback, useLayoutEffect, useRef, type ComponentPropsWithRef, type RefObject } from 'react'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import type { VoicePhase } from './chat/turn.ts'
import { t } from '../i18n/index.ts'

export function useDictationMeter(onFirstFrame: () => void) {
  const meter = useRef<SVGSVGElement>(null)
  const clock = useRef<HTMLSpanElement | null>(null)
  const elapsed = useRef<number | null>(null)
  const meterLevel = useRef({ target: 0, shown: 0, lastFrame: 0, painted: 0 })
  const frame = useRef<number | undefined>(undefined)
  const preference = useRef<MediaQueryList | null | undefined>(undefined)
  const moves = useCallback(() => {
    if (preference.current === undefined) preference.current = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null
    return !document.hidden && !document.documentElement.hasAttribute('data-still') && !preference.current?.matches
  }, [])
  const cancel = useCallback(() => {
    if (frame.current !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame.current)
    frame.current = undefined
  }, [])
  const paint = useCallback((at = performance.now()): void => {
    frame.current = undefined
    const element = meter.current
    if (!element || !moves()) return
    const wave = meterLevel.current
    const dt = wave.lastFrame ? Math.max(1, Math.min(48, at - wave.lastFrame)) : 16
    wave.lastFrame = at
    const delta = wave.target - wave.shown
    const weight = 1 - Math.exp(-dt / (delta > 0 ? 38 : 105))
    wave.shown = Math.abs(delta) < .004 ? wave.target : wave.shown + delta * weight
    const height = Math.round(wave.shown * 200) / 200
    if (height !== wave.painted) {
      element.style.setProperty('--dictation-level', String(height))
      wave.painted = height
    }
    // Stay idle between changes in the input. There is no decorative motion while the microphone is silent.
    if (wave.shown !== wave.target) frame.current = requestAnimationFrame(paint)
    else wave.lastFrame = 0
  }, [moves])
  useLayoutEffect(() => cancel, [cancel])
  const attachClock = useCallback((el: HTMLSpanElement | null) => {
    clock.current = el
    if (el) el.textContent = durationText(elapsed.current ?? 0)
  }, [])
  return {
    meter,
    clock: attachClock,
    reset() {
      cancel()
      meter.current?.style.removeProperty('--dictation-level')
      meterLevel.current = { target: 0, shown: 0, lastFrame: 0, painted: 0 }
      elapsed.current = null
    },
    sample(level: number, duration: number) {
      const first = elapsed.current === null
      const seconds = Math.floor(duration)
      if (seconds !== elapsed.current) {
        elapsed.current = seconds
        if (clock.current) clock.current.textContent = durationText(seconds)
      }
      const wave = meterLevel.current
      wave.target = Number.isFinite(level) ? Math.min(1, Math.max(0, level * 5)) : 0
      if (frame.current === undefined && Math.abs(wave.target - wave.shown) > .004 && moves()) {
        frame.current = requestAnimationFrame(paint)
      }
      if (first) onFirstFrame()
    },
  }
}

function durationText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function DictationStatus({ phase, meter, clock, className, partial }: {
  phase: VoicePhase
  partial?: string
  meter: RefObject<SVGSVGElement | null>
  clock: (el: HTMLSpanElement | null) => void
  className: string
}) {
  const recording = phase === 'recording'
  const label = recording ? t('chat.teEscucho') : phase === 'transcribing' ? t('chat.escribiendoLoQueDijiste') : ''
  // A preview replaces itself as recognition improves. Announce phase changes only,
  // never a running clock or tentative words that the user has not sent.
  const preview = partial?.trim()
  const showLabel = !preview && (!recording || partial === undefined)
  return (
    <>
      <span className="sr dictation-announcement" role="status">{label}</span>
      {label && (
        <div className={`${className} dictation-status`} data-phase={phase} aria-hidden="true">
          <span className="dictation-state">
            {recording ? <ChatIcon name="signal" className="dictation-wave" size={22} ref={meter} /> : <ChatIcon name="text" className="dictation-mark" size={20} />}
            {showLabel && <span>{label}</span>}
            {recording && <span ref={clock} className="dictation-time" />}
          </span>
          {preview && <span className="dictation-preview" dir="auto"><span>{preview}</span></span>}
        </div>
      )}
    </>
  )
}

type ControlProps = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  phase: VoicePhase
  beginLabel: string
  beginHint: string
}

export function DictationControl({ phase, beginLabel, beginHint, className, disabled, ...button }: ControlProps) {
  const recording = phase === 'recording'
  const label = recording ? t('chat.terminarDictado')
    : phase === 'opening' ? t('chat.cancelarDictado')
      : phase === 'transcribing' ? t('chat.escribiendoLoQueDijiste') : beginLabel
  return (
    <button
      {...button}
      type="button"
      className={`${className} dictation-control${recording ? ' dictation-finish' : ''}`}
      data-dictation-phase={phase}
      aria-label={label}
      title={phase === 'idle' ? beginHint : label}
      aria-pressed={recording}
      disabled={disabled || phase === 'transcribing'}
      onContextMenu={e => e.preventDefault()}
    >
      {recording ? <ChatIcon name="check" size={20} />
        : <ChatIcon size={22} name={phase === 'transcribing' ? 'text' : 'mic'} />}
    </button>
  )
}
