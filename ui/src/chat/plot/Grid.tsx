import type { CSSProperties } from 'react'
import { formatValue } from '../../components/chat/visual/format.ts'
import { endpointPosition, fit, roundedBoxPath, textWidth } from '../../components/chat/visual/geometry.ts'
import { FS, layoutGrid, type GridLayout } from '../../components/chat/visual/layout.ts'
import type { HeatmapChart } from '../../components/chat/visual/types.ts'
import type { Exploring } from '../../components/explore/state.ts'

/** The corner of a cell, in px. */
const CORNER = 3

/** The box a cell is drawn in: its room, less the paper that is left between cells. */
export const cellBox = (L: Pick<GridLayout, 'names' | 'cw' | 'ch' | 'gap'>, r: number, c: number) => ({ x: L.names + c * L.cw + L.gap / 2, y: r * L.ch + L.gap / 2, w: Math.max(0, L.cw - L.gap), h: Math.max(0, L.ch - L.gap) })

/**
 * How much ink a cell has, in percent, for how high its value is (0 the least, 1 the most): one even scale. It steps over
 * the few depths on which neither ink nor black reads well by night.
 */
export const inkOf = (k: number): number => {
  const ink = Math.round(6 + 72 * Math.min(1, Math.max(0, k)))
  return ink > 45 && ink < 50 ? (ink < 48 ? 45 : 50) : ink
}
/** What is written on a cell: ink while the cell is pale, black in the middle of the scale by day and by night, and paper on the deep ones. */
export const wordsOn = (ink: number): '' | ' mid' | ' deep' => (ink < 50 ? '' : ink < 54 ? ' mid' : ' deep')

/**
 * A grid of numbers: the more, the more ink, in one even scale, with paper between the cells. The highest is in the
 * lighthouse's light, while there is one alone at the top: when she spends most, say, is the one lit spot. A value that
 * is missing is an empty cell, a hairline. Each cell is told by the light (its hairs to its row and its column, and the
 * ficha), never by a tooltip of its own: 1.600 of them would weigh on a long conversation.
 */
export function GridPlot({ c, W, locale = 'es', label, tall }: { c: HeatmapChart; W: number; locale?: string; label: string; tall?: number }) {
  const L = layoutGrid(c, W, tall)
  const { H, xs, ys, cell, lo, hi, names, cw, ch, stride } = L
  const cells = ys.flatMap((_, i) =>
    xs.map((__, j) => {
      const v = cell(i, j)
      const b = cellBox(L, i, j)
      return { i, j, v, ink: v === null ? 0 : inkOf(endpointPosition(v, lo, hi)), ...b, d: b.w > 0 && b.h > 0 ? roundedBoxPath(b.x, b.y, b.w, b.h, CORNER) : '' }
    }),
  )
  const values = cells.flatMap((q) => (q.v === null ? [] : [q.v]))
  const most = Math.max(...values)
  const top = values.length > 1 && values.filter((v) => v === most).length === 1
  const lit = (v: number | null) => top && v === most
  return (
    <svg className="plot" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {ys.map((name, i) => (
        <text key={`n${i}`} x={0} y={i * ch + ch / 2 + 3.5}>
          {fit(name, FS, names - 8)}
        </text>
      ))}
      {cells.map((q) =>
        q.v === null ? (
          <path key={`${q.i}:${q.j}`} d={q.d} className="pp-cell-none" />
        ) : (
          <path key={`${q.i}:${q.j}`} d={q.d} className={`pp-cell${lit(q.v) ? ' lit' : ''}`} style={{ '--k': `${q.ink}%` } as CSSProperties} />
        ),
      )}
      {cells.length <= 80 &&
        ch >= 18 &&
        cells.map((q) => {
          if (q.v === null) return null
          const text = formatValue(q.v, c, locale)
          if (textWidth(text, FS) + 7 > q.w) return null
          return (
            <text key={`v${q.i}:${q.j}`} className={`value pl-cell-value${lit(q.v) ? ' lit' : wordsOn(q.ink)}`} x={q.x + q.w / 2} y={q.y + q.h / 2 + 3.5} textAnchor="middle">
              {text}
            </text>
          )
        })}
      {xs.map((name, j) =>
        j % stride === 0 ? (
          <text key={`x${j}`} x={names + j * cw + cw / 2} y={ys.length * ch + 14} textAnchor="middle">
            {fit(name, FS, cw * stride - 4)}
          </text>
        ) : null,
      )}
    </svg>
  )
}

/** The cell under the light, and each picked one, edged in ink of 1.25. */
export function GridEdges({ L, W, seen }: { L: GridLayout; W: number; seen: Exploring }) {
  const cells = [seen.lit?.spot, ...seen.picked].filter((s, k, all): s is { k: 'cell'; r: number; c: number } => !!s && s.k === 'cell' && all.findIndex((o) => o?.k === 'cell' && o.r === s.r && o.c === s.c) === k)
  if (!cells.length) return null
  return (
    <svg className="pl-cells" width={W} height={L.H} viewBox={`0 0 ${W} ${L.H}`} aria-hidden="true" focusable="false">
      {cells.map((s) => {
        const b = cellBox(L, s.r, s.c)
        return <rect key={`${s.r}:${s.c}`} className="pl-cell-edge" x={b.x} y={b.y} width={b.w} height={b.h} rx={CORNER} />
      })}
    </svg>
  )
}
