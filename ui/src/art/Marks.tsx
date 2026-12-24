import type { ReactNode } from 'react'
import type { MarkRef } from './marks.ts'
import { strokesOf } from './brands.ts'
import type { Stroke, Tone } from './marks-data.ts'
import '../styles/marks.css'
import './ink.css'

/*
 * A small drawing beside a name: the service of a connection or of a model, or the seal of what has no drawing of its
 * own. In the lighthouse's own hand (ink with a pulse), and quiet at rest: the words beside it say what it is. It
 * answers only when its control is touched (ink.css).
 *
 * The stroke already carries the pulse of the hand. The shapes use different loads of ink, paper left bare and a
 * little pigment, so that their contrasts hold at night too.
 */
const IMPRESSION: Record<Tone, string> = {
  ink: 'var(--mark-ink)', paper: 'var(--mark-paper)', white: 'var(--mark-paper)', dark: 'var(--mark-paper)',
  sea: 'var(--mark-wash)', light: 'var(--mark-accent)', sand: 'var(--mark-wash)', rose: 'var(--mark-wash)',
  red: 'var(--mark-ink)', coral: 'var(--mark-mid)', orange: 'var(--mark-mid)', amber: 'var(--mark-soft)',
  lime: 'var(--mark-soft)', green: 'var(--mark-mid)', pine: 'var(--mark-ink)', teal: 'var(--mark-mid)',
  sky: 'var(--mark-soft)', blue: 'var(--mark-mid)', navy: 'var(--mark-ink)', violet: 'var(--mark-mid)',
  pink: 'var(--mark-mid)', grey: 'var(--mark-soft)',
}

/** The strokes of a small drawing, each in its paint. */
export const Strokes = ({ of, paint }: { of: readonly Stroke[]; paint: Record<Tone, string> }) =>
  of.map((s, i) => (
    <path key={i} d={s.d} fill={s.fill ? paint[s.fill] : 'none'} fillOpacity={s.fill ? s.fillOpacity : undefined} stroke={s.stroke ? paint[s.stroke] : undefined} strokeOpacity={s.stroke ? s.strokeOpacity : undefined} strokeWidth={s.stroke ? s.width : undefined} />
  ))

export function Mark({ mark, className }: { mark: MarkRef; className?: string }) {
  return (
    <span className={className ? `mk ${className}` : 'mk'} data-mark={mark.kind === 'seal' ? 'seal' : mark.id} aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false" className="faro-ink">
        <Strokes of={strokesOf(mark)} paint={IMPRESSION} />
      </svg>
    </span>
  )
}

/**
 * A name with its drawing hung at its left, for a line of Ajustes (the name above, its detail under it): the drawing
 * stays level with the name, and both lines begin at the same place (styles/marks.css).
 */
export function Named({ mark, children }: { mark: MarkRef; children: ReactNode }) {
  return (
    <>
      <Mark mark={mark} className="mk-hang" />
      {children}
    </>
  )
}
