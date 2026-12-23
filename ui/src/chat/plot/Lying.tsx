import { useId, type CSSProperties } from 'react'
import { barPath, fit } from '../../components/chat/visual/geometry.ts'
import { FS, layoutLying, ROW } from '../../components/chat/visual/layout.ts'
import { finite, type Lying } from '../../components/chat/visual/plot.ts'
import { hatched, ONE } from '../../components/chat/visual/tones.ts'
import { Edge, gradeId, Grades, hatchId, Hatches, LYING, paintsAll, Shape, shapeSeed, type Dress, type Grade } from './Paint.tsx'

/**
 * Names down, values across: horizontal bars, a funnel, progress. `focus`: the series in front. `seed`: the chart's own
 * tremor; `fresh`: it has just arrived and its bars grow from their names. Every bar is a body of ink, deep where its
 * value ends, with the exact edge of the value on it and its figure right after it; the one a chart highlights is in the
 * light. What has an end of its own (progress) lies on a pale track that shows how far there is to go.
 */
export function LyingPlot({ m, W, label, focus, seed = 0, fresh }: { m: Lying; W: number; label: string; focus?: number; seed?: number; fresh?: boolean }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const { H, l, r, after, thick, x, zero, rows } = layoutLying(m, W)
  const one = rows.every(({ row }) => row.bars.every((b) => b.segs.every((s) => s.tone === ONE)))
  const some = rows.some(({ row }) => row.bars.some((b) => b.dim))
  const dress = (dim: boolean | undefined): Dress => (one ? (!some ? 'one' : dim ? 'onerest' : 'lit') : dim ? 'rest' : '')
  // Every piece of every bar, placed; whether their edges are drawn by hand is decided for the chart as a whole.
  const pieces = rows.flatMap(({ row, at }, i) =>
    row.bars.flatMap((b, k) => {
      const t0 = thick(row.bars.length)
      const yb = at + k * (t0 + 3)
      // The ends of a stack: how far it goes each way. A part another one stands on ends a hair before it.
      const [low, high] = [Math.min(0, ...b.segs.map((s) => s.to)), Math.max(0, ...b.segs.map((s) => s.to))]
      return b.segs.map((seg, q) => {
        const right = seg.to >= seg.from
        const last = seg.to === (right ? high : low)
        const [a, c] = [x(seg.from), x(seg.to)]
        const cut = !last && Math.abs(c - a) > 4 ? 2 : 0
        const x0 = Math.min(a, c) + (right ? 0 : cut)
        const w = Math.abs(c - a) - cut
        return { i, k, q, seg, yb, t0, x0, w, right, last, dress: dress(b.dim), graded: b.segs.length === 1, end: right ? x0 + w : x0, d: barPath(x0, yb, w, t0, right ? 'right' : 'left', last ? 3 : 0) }
      })
    }),
  )
  const paint = paintsAll(pieces.filter((p) => p.d).map((p) => ({ w: p.t0, perimeter: 2 * (p.w + p.t0) })))
  const grade = (p: (typeof pieces)[number]): Grade => ({ n: p.seg.tone, dress: p.dress, way: p.right ? 'right' : 'left' })
  return (
    <svg className="plot" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} data-fresh={fresh ? '' : undefined}>
      <defs>
        <Grades uid={uid} of={pieces.filter((p) => p.graded).map(grade)} />
        <Hatches uid={uid} of={pieces.map((p) => p.seg.tone)} />
      </defs>
      {!m.track && m.domain[0] < 0 && <line x1={zero} x2={zero} y1={0} y2={H} className="base" />}
      {rows.map(({ row, at, h, lines, name }, i) => (
        <g key={i}>
          <text className={some && row.bars.some((b) => !b.dim) ? 'name hi' : 'name'}>
            {lines.map((line, k) => (
              <tspan key={k} x={0} y={name + k * ROW.line}>
                {line}
              </tspan>
            ))}
          </text>
          {row.bars.map((b, k) => {
            const t0 = thick(row.bars.length)
            const yb = at + k * (t0 + 3)
            const grow = fresh ? ({ '--i': i } as CSSProperties) : undefined
            const own = pieces.filter((p) => p.i === i && p.k === k)
            return (
              <g key={k}>
                {m.track && <rect className="pp-track" x={l} y={yb} width={Math.max(0, W - r - l)} height={t0} rx={3} />}
                {own.map((p) => (
                  // In front or behind by the series (the legend's), never by the tone it is painted in.
                  <g key={p.q} className={`${focus !== undefined && p.seg.series !== focus ? 'dim' : ''}${fresh ? ' pp-grow' : ''}`.trim() || undefined} style={grow}>
                    <Shape d={p.d} seed={shapeSeed(seed, i * 16 + k * 4 + p.q)} n={p.seg.tone} paint={paint} hand={LYING} dress={p.dress} grade={p.graded ? gradeId(uid, grade(p)) : undefined} />
                    {p.d && hatched(p.seg.tone) && <path d={p.d} className="pp-hatch" style={{ fill: `url(#${hatchId(uid, p.seg.tone)})` }} />}
                    {p.w >= 1 && p.last && <Edge x0={p.end} y0={p.yb} x1={p.end} y1={p.yb + p.t0} dress={p.dress} />}
                  </g>
                ))}
                {finite(b.mark) && b.mark >= m.domain[0] && b.mark <= m.domain[1] && <line x1={x(b.mark)} x2={x(b.mark)} y1={yb - 3} y2={yb + t0 + 3} className="tick" />}
                <text x={after ? Math.max(zero, ...own.map((p) => p.x0 + p.w)) + 6 : W} y={yb + t0 / 2 + 4} textAnchor={after ? 'start' : 'end'} className={`value${b.dim || b.none ? ' back' : some ? ' hi' : ''}${fresh ? ' pp-late' : ''}`}>
                  {b.text}
                </text>
              </g>
            )
          })}
          {row.note && (
            <text x={l} y={at + h + FS + 2}>
              {fit(row.note, FS, W - l)}
            </text>
          )}
        </g>
      ))}
    </svg>
  )
}
