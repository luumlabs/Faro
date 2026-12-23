import { InkStamp, type StampName } from './InkStamp.tsx'
import { memo } from 'react'
import { PAINT } from './marks-data.ts'
import type { StepKind } from '../components/chat/step-kind.ts'
import { stepStrokes } from './step-art.ts'

/*
 * A step's small drawing (art/step-art.ts): plain paths, no filter, silent (`aria-hidden`): the words beside it say
 * what the step is. `drawn`: always its lines, also for the few that have a stamp, where its wash is to be lit.
 */
const stamps: Partial<Record<StepKind, StampName>> = { ask: 'conversation', read: 'book', write: 'nib' }

export const StepArt = memo(function StepArt({ kind, drawn = false }: { kind: StepKind; drawn?: boolean }) {
  const stamp = drawn ? undefined : stamps[kind]
  return (
    <span className="step-art" aria-hidden="true">
      {stamp ? <InkStamp name={stamp} /> : <svg viewBox="0 0 24 24" focusable="false">
        {stepStrokes(kind).map((s, i) => (
          <path
            key={i}
            d={s.d}
            fill={s.fill ? PAINT[s.fill] : 'none'}
            fillOpacity={s.fill ? s.fillOpacity : undefined}
            stroke={s.stroke ? PAINT[s.stroke] : undefined}
            strokeOpacity={s.stroke ? s.strokeOpacity : undefined}
            strokeWidth={s.stroke ? s.width : undefined}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </svg>}
    </span>
  )
})
