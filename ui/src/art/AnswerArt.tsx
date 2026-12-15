import './art.css'

/** Ink illustrations used by the reader, data tables and confirmation cards. */
export type AnswerAct = 'copy' | 'copied' | 'share' | 'saved' | 'chosen' | 'returned'

const CONFIRM_ACTS = new Set<AnswerAct>(['copied', 'saved', 'chosen', 'returned'])

const WASH: Record<AnswerAct, React.ReactNode> = {
  // The colour is laid loosely, a little off the lines, as a brush does.
  copy: (
    <>
      <path d="M46 14 L100 20 L96 82 L42 78 Z" fill="var(--wash-sea)" opacity="0.45" />
      <path d="M20 40 L80 34 L84 100 L26 106 Z" fill="var(--wash-sand)" opacity="0.85" />
    </>
  ),
  copied: <ellipse cx="56" cy="66" rx="34" ry="27" fill="var(--wash-sea)" opacity="0.55" transform="rotate(-12 56 66)" />,
  saved: <ellipse cx="60" cy="62" rx="36" ry="28" fill="var(--wash-light)" opacity="0.55" transform="rotate(-8 60 62)" />,
  chosen: <ellipse cx="58" cy="62" rx="34" ry="25" fill="var(--wash-light)" opacity="0.6" transform="rotate(10 58 62)" />,
  returned: (
    <>
      <ellipse cx="60" cy="62" rx="35" ry="26" fill="var(--wash-light)" opacity="0.52" transform="rotate(-14 60 62)" />
      <ellipse cx="46" cy="68" rx="20" ry="16" fill="var(--wash-sea)" opacity="0.35" />
    </>
  ),
  share: (
    <>
      <path d="M28 44 L72 44 Q86 44 88 52 L100 52 L100 60 L88 60 Q86 68 72 68 L28 68 Q22 68 22 56 Q22 44 28 44 Z" fill="var(--wash-sea)" opacity="0.55" transform="rotate(-18 60 56)" />
      <path d="M14 86 Q60 78 106 86 L106 100 L14 100 Z" fill="var(--wash-sea)" opacity="0.45" />
      <path d="M36 50 L66 50 L66 62 L36 62 Z" fill="var(--wash-sand)" opacity="0.95" transform="rotate(-18 60 56)" />
    </>
  ),
}

const INK: Record<AnswerAct, React.ReactNode> = {
  // A sheet with a few written lines over another one, a little behind and above it.
  copy: (
    <>
      <path d="M45 37 L46 19 L97 21 L95 79 L80 79" />
      <path d="M25 39 L78 38 Q79 70 79 101 L25 102 Q24 70 25 39" />
      <path d="M34 56 Q50 53 68 57 M34 70 Q48 67 66 71 M34 84 Q42 82 54 85" opacity="0.6" />
    </>
  ),
  copied: <path className="answer-tick" d="M30 60 Q40 70 50 84 Q66 56 94 32" />,
  saved: <path className="answer-tick" d="M28 62 Q40 73 50 84 Q68 54 92 34" />,
  chosen: <path className="answer-tick" d="M30 61 Q41 72 50 83 Q67 56 92 35" />,
  returned: (
    <>
      <path className="answer-tick" d="M30 62 Q40 72 49 82 Q66 56 91 35" />
      <path d="M22 44 Q28 24 52 24" opacity="0.55" />
    </>
  ),
  // A message in a bottle, drifting off on the water.
  share: (
    <>
      <g transform="rotate(-18 60 56)">
        <path d="M28 44 L72 44 Q86 44 88 52 L100 52 L100 60 L88 60 Q86 68 72 68 L28 68 Q22 68 22 56 Q22 44 28 44 Z" />
        <path d="M38 52 L64 52 M38 60 L58 60" opacity="0.65" />
      </g>
      <path d="M14 92 Q30 86 46 92 T78 92 T110 92" opacity="0.7" />
    </>
  ),
}

export function AnswerArt({ act, size = 20 }: { act: AnswerAct; size?: number }) {
  const confirm = CONFIRM_ACTS.has(act)
  return (
    <svg className={`answer-art${confirm ? ' is-confirm' : ''}`} viewBox="8 8 104 104" width={size} height={size} aria-hidden="true">
      <g className={confirm ? 'answer-wash-bloom' : undefined}>{WASH[act]}</g>
      <g fill="none" stroke="var(--ink)" strokeWidth="5.6" strokeLinecap="round" strokeLinejoin="round">
        {INK[act]}
      </g>
    </svg>
  )
}

/** Delicate inline ink-and-watercolour confirmation whisper for save / choose / return actions. */
export function InkConfirm({ act, label, className }: { act: 'copied' | 'saved' | 'chosen' | 'returned'; label: string; className?: string }) {
  return (
    <span className={`ink-confirm${className ? ` ${className}` : ''}`} role="status" aria-live="polite">
      <AnswerArt act={act} size={17} />
      <span>{label}</span>
    </span>
  )
}
