import type { ReactNode } from 'react'
import { Sample } from '../../art/Sample.tsx'
import type { LineName } from '../../components/chat/visual/layout.ts'
import { t } from '../../i18n/index.ts'

/*
 * What tells the series of a chart apart in words: the legend, or, for a few lines with room, their names where each
 * ends (layout.ts decides which; never both). Before each name of the legend goes the mark its series is drawn with
 * (art/Sample.tsx); and, for the parts of a whole, what each one weighs after it.
 * With several series a name can be touched: it leaves that series alone (the rest step back), and again brings them all
 * back; on the Mac a cursor over it shows it alone without fixing it. The words are the series' own names: text nodes,
 * never markup.
 */

export interface LegendItem {
  label: string
  tone: number
  /** What it is drawn as, when it is not a shape. */
  as?: 'line' | 'dot'
  /** What a part weighs: its value and its share. */
  value?: string
}

/** Leaving one series alone, from its name: chosen, or shown for a moment by a cursor over it. */
export interface Solo {
  solo?: number
  onSolo?: (i: number | undefined) => void
  onPeek?: (i: number | undefined) => void
}

/** A name that can be touched. */
function Key({ i, label, className, style, solo, onSolo, onPeek, children }: Solo & { i: number; label: string; className: string; style?: { left: number; top: number }; children: ReactNode }) {
  return (
    <button
      type="button"
      className={className}
      style={style}
      aria-pressed={solo === i}
      data-off={solo !== undefined && solo !== i ? '' : undefined}
      title={solo === i ? t('visual.todasLasSeries') : t('visual.soloSerie', { name: label })}
      onClick={() => onSolo?.(solo === i ? undefined : i)}
      onPointerEnter={(e) => e.pointerType === 'mouse' && onPeek?.(i)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && onPeek?.(undefined)}
    >
      {children}
    </button>
  )
}

export function Legend({ items, solo, onSolo, onPeek, lit }: Solo & { items: LegendItem[]; lit?: number }) {
  if (!items.length) return null
  return (
    <ul className="plot-legend" data-solo={solo !== undefined ? '' : undefined}>
      {items.map((it, i) => {
        const body = (
          <>
            <Sample tone={it.tone} as={it.as} />
            <span className="pl-name">{it.label}</span>
            {it.value && <span className="num">{it.value}</span>}
          </>
        )
        return (
          <li key={i} data-lit={lit === i ? '' : undefined} data-off={solo !== undefined && solo !== i ? '' : undefined}>
            {onSolo ? (
              <Key i={i} label={it.label} className="pl-key" solo={solo} onSolo={onSolo} onPeek={onPeek}>
                {body}
              </Key>
            ) : (
              body
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** The names of a few lines, each after the point where its line ends. */
export function EndNames({ ends, ...solo }: Solo & { ends: readonly LineName[] }) {
  return ends.map((e) => (
    // The button is 18 px tall with its 11 px letter on a baseline 13 px down it (styles/plot-light.css `.pl-end`).
    <Key key={e.series} i={e.series} label={e.name} className="pl-end" style={{ left: Math.round(e.x), top: Math.round(e.at - 13) }} {...solo}>
      {e.name}
    </Key>
  ))
}
