import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { stillNow } from '../components/explore/motion.ts'

/*
 * What Faro is doing, in words: the phrase of the activity line (chat/WorkLine.tsx). While it works a wave of light
 * runs through its letters: ink only, each letter from soft to full and back, one after the next (styles/chat.css
 * `work-wave`). When the line says something else the old words step up and out and the new ones come from below.
 * With less motion asked for they are plain words that change in place. While its model reads, `read` of it from 0 to
 * 1, that share of the letters has taken the ink. A screen reader gets the words whole, once, never letter by letter.
 */

/** How long the words that leave take to go (chat.css `work-say-out`). */
export const LEAVE_MS = 170

/** The words in sight: how they were drawn and how wide, for the moment they leave. */
interface Shown {
  text: string
  waving: boolean
  width: number
}

/** The words letter by letter, each knowing its place in the wave (`--i`); a word never breaks in two. The first `inked` have been read. */
function letters(text: string, inked = 0) {
  let i = 0
  return text.split(/(\s+)/).map((part, k) => {
    if (!part) return null
    if (!part.trim()) {
      i += part.length
      return ' '
    }
    return (
      <span key={k} className="work-word">
        {Array.from(part).map((letter) => {
          const at = i++
          return (
            <span key={at} style={{ '--i': at } as CSSProperties} data-inked={at < inked || undefined}>
              {letter}
            </span>
          )
        })}
      </span>
    )
  })
}

export const WorkPhrase = memo(function WorkPhrase({ text, wave, read }: { text: string; wave: boolean; read?: number }) {
  const [swap, setSwap] = useState<{ out: Shown | null; into: string; n: number } | null>(null)
  const shown = useRef<HTMLSpanElement>(null)
  const waving = wave && read === undefined && !stillNow()
  const apart = waving || read !== undefined
  const last = useRef<Shown>({ text, waving, width: 0 })
  const count = useRef(0)
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useLayoutEffect(() => {
    const was = last.current
    // The words that leave are drawn as they were and keep the width they had (rounded up: a hair less would send
    // their last letter to a line of its own), so they go out on the same lines they were read on.
    last.current = { text, waving, width: Math.ceil(shown.current?.getBoundingClientRect().width ?? 0) }
    if (was.text === text) return
    clearTimeout(leaving.current)
    if (stillNow()) return setSwap(null)
    const n = ++count.current
    setSwap({ out: was, into: text, n })
    leaving.current = setTimeout(() => setSwap((now) => (now?.n === n ? { ...now, out: null } : now)), LEAVE_MS)
  })
  useEffect(() => () => clearTimeout(leaving.current), [])
  const out = swap?.out ? { ...swap.out, n: swap.n } : null
  return (
    <span className="work-say">
      {out && (
        <span key={`out:${out.n}`} className={`work-title out${out.waving ? ' work-wave' : ''}`} style={out.width ? { width: out.width } : undefined} aria-hidden="true">
          {out.waving ? letters(out.text) : out.text}
        </span>
      )}
      <span key={text} ref={shown} className={`work-title${swap?.into === text ? ' in' : ''}${waving ? ' work-wave' : ''}`} data-read={read === undefined ? undefined : ''} aria-hidden={apart || undefined}>
        {apart ? letters(text, Math.round((read ?? 0) * text.length)) : text}
      </span>
      {apart && <span className="sr">{text}</span>}
    </span>
  )
})
