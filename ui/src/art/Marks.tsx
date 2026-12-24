import type { ReactNode } from 'react'
import type { MarkRef } from './marks.ts'
import { strokesOf } from './brands.ts'
import type { Stroke, Tone } from './marks-data.ts'
import '../styles/marks.css'
import './ink.css'

/*
 * Un dibujo pequeño al lado de un nombre: el servicio de una conexión o de un modelo, o el sello de lo que no tiene
 * dibujo propio. De la misma mano que el faro —tinta con pulso sobre una aguada— y callado en reposo. Las palabras de
 * al lado dicen qué es. El dibujo acompaña la acción sobre su control.
 *
 * El trazo ya contiene el pulso de la mano. Las formas usan distintas cargas de tinta, papel calado y algo de
 * pigmento para conservar sus contrastes también de noche.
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
 * Un nombre con su dibujo colgado a la izquierda, para una línea de Ajustes (el nombre arriba, su detalle debajo):
 * el dibujo queda a la altura del nombre y los dos renglones empiezan en el mismo sitio (styles/marks.css).
 */
export function Named({ mark, children }: { mark: MarkRef; children: ReactNode }) {
  return (
    <>
      <Mark mark={mark} className="mk-hang" />
      {children}
    </>
  )
}
