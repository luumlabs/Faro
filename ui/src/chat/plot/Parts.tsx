import { useId, type CSSProperties } from 'react'
import { formatShare, formatValue } from '../../components/chat/visual/format.ts'
import { fit, sectorPath } from '../../components/chat/visual/geometry.ts'
import { FS, layoutParts } from '../../components/chat/visual/layout.ts'
import { hatched, seriesStyles } from '../../components/chat/visual/tones.ts'
import type { PieChart } from '../../components/chat/visual/types.ts'
import type { LegendItem } from './Legend.tsx'
import { hatchId, Hatches, paintsAll, Shape, shapeSeed } from './Paint.tsx'

/*
 * Parts of a whole: a pie is full sectors, a donut a ring (its hole .62 of its radius) with the total in serif in its
 * middle; beyond five parts, one bar split in its parts. Each part is even ink, from the deepest to the palest in the
 * order they are given (tones.ts), with a hair of paper between two. Every slice is written in cubic Béziers
 * (`sectorPath`): an arc command would not be painted (art/paint-data.ts refuses it).
 */

/** The hole of a ring for its radius: a pie has none. */
export const ringInner = (c: PieChart, R: number) => (c.type === 'pie' ? 0 : R * 0.62)

/** Each part's words, with what it weighs: its value and its share of the whole. */
export function partsLegend(c: PieChart, locale: string): LegendItem[] {
  const { slices, total } = layoutParts(c, 0)
  const styles = seriesStyles(c)
  return slices.map((x, i) => ({ label: String(x.label), tone: styles[i]!.tone, value: `${formatValue(x.value, c, locale, { compact: true })} · ${formatShare(x.value, total, locale)}` }))
}

const r1 = (v: number) => Math.round(v * 10) / 10

/** The picture alone: the ring (or the pie), or the one bar split in its parts when they are many. */
export function PartsSvg({ c, W, locale, label, seed = 0, fresh, room }: { c: PieChart; W: number; locale: string; label: string; seed?: number; fresh?: boolean; room?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const { parts, total, split, bar, D, R, arcs } = layoutParts(c, W, room)
  const tones = seriesStyles(c).map((x) => x.tone)
  const by = (i: number) => (fresh ? ({ '--i': i } as CSSProperties) : undefined)
  // A sixth part is the first one's tone again, under the pen's hatch.
  const hatch = (d: string, i: number) => (d && hatched(tones[i]!) ? <path d={d} className="pp-hatch" style={{ fill: `url(#${hatchId(uid, tones[i]!)})` }} /> : null)
  const defs = tones.some(hatched) ? (
    <defs>
      <Hatches uid={uid} of={tones} />
    </defs>
  ) : null
  if (split) {
    const shapes = parts.map((part, i) => {
      const x0 = part.from * W
      const w = Math.max(0, (part.to - part.from) * W - 2)
      return { i, x0, w, d: w > 0.1 ? `M${r1(x0)} 0H${r1(x0 + w)}V${bar}H${r1(x0)}Z` : '' }
    })
    const paint = paintsAll(shapes.filter((s) => s.d).map((s) => ({ w: Math.min(s.w, bar), perimeter: 2 * (s.w + bar) })))
    return (
      <svg className="plot" width={W} height={bar} viewBox={`0 0 ${W} ${bar}`} role="img" aria-label={label} data-fresh={fresh ? '' : undefined}>
        {defs}
        {shapes.map((s) => (
          <g key={s.i} className={fresh ? 'pp-part' : undefined} style={by(s.i)}>
            <Shape d={s.d} seed={shapeSeed(seed, s.i)} n={tones[s.i]!} paint={paint} />
            {hatch(s.d, s.i)}
          </g>
        ))}
      </svg>
    )
  }
  const cx = D / 2
  const cy = D / 2
  const r0 = ringInner(c, R)
  // The total grows with a ring that is given room (19 px in the conversation).
  const figure = Math.round(Math.min(34, Math.max(19, R * 0.24)))
  const slices = arcs.map((arc, i) => ({ i, arc, d: sectorPath(cx, cy, r0, R, arc.from, arc.to) }))
  // A slice is painted when it is wide enough where it is narrowest (at the hole, or half way in on a pie).
  const narrow = (a: { from: number; to: number }) => (a.to - a.from) * Math.max(r0, R * 0.5)
  const paint = paintsAll(slices.map((s) => ({ w: narrow(s.arc), perimeter: (s.arc.to - s.arc.from) * (R + r0) + 2 * (R - r0) })))
  return (
    <svg className="plot" width={D} height={D} viewBox={`0 0 ${D} ${D}`} role="img" aria-label={label} data-fresh={fresh ? '' : undefined}>
      {defs}
      {slices.map((s) => (
        <g key={s.i} className={fresh ? 'pp-part' : undefined} style={by(s.i)}>
          <Shape d={s.d} seed={shapeSeed(seed, s.i)} n={tones[s.i]!} paint={paint} />
          {hatch(s.d, s.i)}
        </g>
      ))}
      {/* Paper between the parts: a hair along each edge, from the hole (or the middle) out. */}
      {slices.length > 1 &&
        slices.map((s) => {
          const a = s.arc.from - 0.006
          return <line key={`e${s.i}`} className="pp-cut" x1={r1(cx + r0 * Math.sin(a))} y1={r1(cy - r0 * Math.cos(a))} x2={r1(cx + (R + 1) * Math.sin(a))} y2={r1(cy - (R + 1) * Math.cos(a))} />
        })}
      {r0 > 0 && (
        <>
          <text x={cx} y={cy + (c.centerLabel ? 0 : figure * 0.27)} textAnchor="middle" className="total" style={figure > 19 ? { fontSize: figure } : undefined}>
            {formatValue(total, c, locale, { compact: true })}
          </text>
          {c.centerLabel && (
            <text x={cx} y={cy + 15} textAnchor="middle">
              {fit(c.centerLabel, FS, r0 * 1.7)}
            </text>
          )}
        </>
      )}
    </svg>
  )
}
