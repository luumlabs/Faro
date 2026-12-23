import { useId, type CSSProperties } from 'react'
import { areaPath, barPath, edgePath, fit, linePath, runs, textWidth, type Pt } from '../../components/chat/visual/geometry.ts'
import { barAt, FS, layoutUpright, markY, NAME_ROW } from '../../components/chat/visual/layout.ts'
import type { Rect, Upright } from '../../components/chat/visual/plot.ts'
import { hatched, ONE } from '../../components/chat/visual/tones.ts'
import { Edge, Fade, gradeId, Grades, hatchId, Hatches, Now, paintsAll, Shape, shapeSeed, type Dress, type Grade } from './Paint.tsx'
import { tone } from './tone.ts'

/** The order a bar comes in when the chart has just arrived (one every 40 ms, at most 450: styles/plot-paint.css). */
const order = (i: number): CSSProperties => ({ '--i': i }) as CSSProperties

/**
 * Categories across, values up: bars, lines, areas, both; a histogram; a waterfall. `focus`: the series in front
 * (chosen or previewed from the legend); the others retire. `seed`: the chart's own tremor. `fresh`: it has just
 * arrived and draws itself in. `window`: the categories she zoomed to (only they are drawn, the lines reaching on to
 * the edges of the plot), and `left` the room its values axis keeps at that zoom.
 *
 * A bar is a body of ink, deep at its value and paler at its foot, with the exact edge of the value on it (Paint.tsx);
 * the parts of a stack are even, a hair of paper apart, and only the end of the stack has that edge. When a chart
 * measures one thing and one of its bars is highlighted, that one is in the lighthouse's light and the others step
 * back. A line is ink, over a thin wash when it is an area; on its own, the light is where it has got to. The bars say
 * their values themselves when they all fit, and then there is no axis; the names of a few lines are at their ends
 * (layout.ts decides both; Legend.tsx `EndNames` writes the names, which can be touched).
 */
export function UprightPlot({ m, W, locale, label, focus, seed = 0, fresh, window, left, tall }: { m: Upright; W: number; locale: string; label: string; focus?: number; seed?: number; fresh?: boolean; window?: { from: number; to: number }; left?: number; tall?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const L = layoutUpright(m, W, locale, { window, left, tall })
  const { H, f, y, fmt, band, x, base, from, to, names: axis } = L
  const zoomed = from > 0 || to < m.labels.length - 1
  const seen = (i: number) => i >= from && i <= to
  // A line reaches on to the point just past each edge of what is in view (the plot cuts it there).
  const near = <T,>(values: T[]): (T | null)[] => (zoomed ? values.map((v, i) => (i >= from - 1 && i <= to + 1 ? v : null)) : values)
  // The series in front (the legend's) is a place among the series, not a tone: a bar is behind when it is another's.
  const back = (series: number) => focus !== undefined && series !== focus

  // ── The bars ──
  const stacked = m.rects.some((r) => r.inner !== undefined)
  const one = m.rects.every((r) => r.tone === ONE)
  const some = m.rects.some((r) => r.dim)
  const dress = (r: Rect): Dress => (one ? (!some ? 'one' : r.dim ? 'onerest' : 'lit') : r.dim ? 'rest' : '')
  // Placed; whether their edges are drawn by hand is decided for the chart as a whole.
  const bars = m.rects.filter((r) => seen(r.i)).map((r) => {
    const { x0, w } = barAt(band, r)
    const [a, b] = [y(r.from), y(r.to)]
    const up = r.to >= r.from
    // A part another one stands on ends a hair before it: the paper between them tells them apart.
    const cut = r.inner && Math.abs(a - b) > 4 ? 2 : 0
    const [top, h] = [Math.min(a, b) + (up ? cut : 0), Math.abs(a - b) - cut]
    const path = (more: number) => barPath(x0, up ? top : top - more, w, h + more, up ? 'up' : 'down', r.square ? 0 : 3)
    const d = path(0)
    // Which side of the zero it is on (a step of a waterfall may cross it).
    const side = r.from >= 0 && r.to >= 0 ? 'u' : r.from <= 0 && r.to <= 0 ? 'd' : undefined
    return { r, w, x0, top, h, up, side, dress: dress(r), d, long: d && r.from === 0 ? path(2) : d }
  })
  const paint = paintsAll(bars.filter((b) => b.d).map((b) => ({ w: b.w, perimeter: 2 * (b.w + b.h) })))
  const graded = (b: (typeof bars)[number]): Grade => ({ n: b.r.tone, dress: b.dress, way: b.up ? 'up' : 'down' })
  // Many grouped bars tile across. Once dense, a single path per tone draws the same shapes and keeps the drawing small
  // while she reads or zooms a long history.
  const batched = !paint && !fresh && bars.length > 96 && bars.every(({ r }) => r.slots > 1 && band.width / r.slots >= 1)
  const batches = new Map<string, { n: number; back: boolean; dress: Dress; shapes: string[]; edges: string[] }>()
  if (batched) {
    for (const b of bars) {
      const key = `${b.r.tone}:${back(b.r.series)}:${b.dress}`
      let group = batches.get(key)
      if (!group) batches.set(key, (group = { n: b.r.tone, back: back(b.r.series), dress: b.dress, shapes: [], edges: [] }))
      if (b.d) group.shapes.push(b.d)
      if (b.h >= 1) group.edges.push(edgePath(b.x0, b.up ? b.top : b.top + b.h, b.x0 + b.w, b.up ? b.top : b.top + b.h))
    }
  }

  // ── The areas: a thin wash under a line, or the bands of a stack, each between two sums ──
  const keep = (i: number) => !zoomed || (i >= from - 1 && i <= to + 1)
  const under = m.lines.flatMap((l, j) =>
    l.fill
      ? runs(near(l.values), x, y)
          .filter((run) => run.pts.length > 1)
          .map((run, k) => ({ key: `f${j}:${k}`, series: l.series, d: areaPath(run.pts, base, m.curve) }))
      : [],
  )
  const layers = m.layers.map((l, j) => {
    const pts = (values: number[]) => values.flatMap((v, i): Pt[] => (keep(i) ? [[x(i), y(v)]] : []))
    const top = pts(l.to)
    return { key: `a${j}`, n: l.tone, series: l.series, d: areaPath(top, pts(l.from), m.curve), line: linePath(top, m.curve), last: j === m.layers.length - 1 }
  })
  const tones = [...m.rects.map((r) => r.tone), ...m.layers.map((l) => l.tone)]
  // Zoomed, nothing of the data leaves the plot: the lines and areas reach its edges and stop there.
  const frame = zoomed ? `url(#${uid}z)` : undefined
  // A line on its own is in the light where it has got to: the one thing of it that is new.
  const now = m.lines.length === 1 && !m.rects.length && !m.layers.length
  return (
    <svg className="plot" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} data-fresh={fresh ? '' : undefined}>
      <defs>
        {zoomed && (
          <clipPath id={`${uid}z`}>
            <rect x={f.l} y={0} width={Math.max(0, W - f.l - f.r)} height={H - f.b + 1} />
          </clipPath>
        )}
        {/* The hand trembles; the zero the bars stand on does not: they go a little past it, and are cut there. */}
        {paint && (
          <>
            <clipPath id={`${uid}cu`}>
              <rect x={-3} y={-3} width={W + 6} height={Math.max(0, base + 3)} />
            </clipPath>
            <clipPath id={`${uid}cd`}>
              <rect x={-3} y={base} width={W + 6} height={Math.max(0, H - base)} />
            </clipPath>
          </>
        )}
        {!stacked && !batched && <Grades uid={uid} of={bars.map(graded)} />}
        <Hatches uid={uid} of={tones} />
        {under.length > 0 && <Fade id={`${uid}f`} many={m.lines.length > 1} />}
      </defs>
      {L.heading && (
        <text x={0} y={FS} className="axis-name">
          {fit(L.heading, FS, W)}
        </text>
      )}
      {L.ticks.map((v) => (
        <g key={v}>
          <line x1={f.l} x2={W - f.r} y1={y(v)} y2={y(v)} className={v === 0 ? 'base' : 'grid'} />
          <text x={f.l - 8} y={y(v) + 3.5} textAnchor="end">
            {fmt(v)}
          </text>
        </g>
      ))}
      {(m.marks?.length ?? 0) > 0 && <Marks L={L} H={H} />}
      <g clipPath={frame}>
        {under.map((a) => (
          <path key={a.key} d={a.d} className={`pp-under${back(a.series) ? ' dim' : ''}${fresh ? ' pp-reveal' : ''}`} style={{ fill: `url(#${uid}f)` }} />
        ))}
        {layers.map((a) => (
          <g key={a.key} className={`${back(a.series) ? 'dim' : ''}${fresh ? ' pp-reveal' : ''}`.trim() || undefined}>
            <path d={a.d} className={`pp-ink ${tone(a.n)}`} />
            {hatched(a.n) && a.d && <path d={a.d} className="pp-hatch" style={{ fill: `url(#${hatchId(uid, a.n)})` }} />}
            <path d={a.line} className={a.last ? 'line' : 'pp-between'} />
          </g>
        ))}
        {batched &&
          [...batches].map(([key, group]) => {
            const d = group.shapes.join('')
            return (
              <g key={key} className={group.back ? 'dim' : undefined}>
                <path d={d} className={`pp-ink ${tone(group.n)}`} data-dress={group.dress || undefined} />
                {d && hatched(group.n) && <path d={d} className="pp-hatch" style={{ fill: `url(#${hatchId(uid, group.n)})` }} />}
                {group.edges.length > 0 && <path className="pp-edge" data-dress={group.dress || undefined} d={group.edges.join('')} />}
              </g>
            )
          })}
        {!batched &&
          bars.map((b, k) => {
            // Behind (the legend's solo) is dimmer than the rest of a chart with one bar highlighted.
            const cls = `${back(b.r.series) ? 'dim' : ''}${fresh ? ` ${b.up ? 'pp-rise' : 'pp-fall'}` : ''}`.trim() || undefined
            const edge = b.up ? b.top : b.top + b.h
            return (
              <g key={`r${k}`} className={cls} style={fresh ? order(b.r.i) : undefined}>
                <g clipPath={paint && b.side ? `url(#${uid}c${b.side})` : undefined}>
                  <Shape d={paint ? b.long : b.d} seed={shapeSeed(seed, k)} n={b.r.tone} paint={paint} dress={b.dress} grade={stacked ? undefined : gradeId(uid, graded(b))} />
                </g>
                {b.d && hatched(b.r.tone) && <path d={b.d} className="pp-hatch" style={{ fill: `url(#${hatchId(uid, b.r.tone)})` }} />}
                {b.h >= 1 && !b.r.inner && <Edge x0={b.x0} y0={edge} x1={b.x0 + b.w} y1={edge} dress={b.dress} />}
              </g>
            )
          })}
        {m.links.filter((l) => seen(l.i) && seen(l.i + 1)).map((l) => (
          <line key={`k${l.i}`} x1={band.start(l.i) + band.width} x2={band.start(l.i + 1)} y1={y(l.level)} y2={y(l.level)} className="grid" />
        ))}
        {/* With no axis to draw it, the bars still stand on their zero. */}
        {!L.ticks.length && <line x1={f.l} x2={W - f.r} y1={base} y2={base} className="base" />}
        {m.lines.map((l, j) =>
          runs(near(l.values), x, y).map((run, k, all) => {
            const [first, last] = [run.pts[0]!, run.pts[run.pts.length - 1]!]
            const cls = `${tone(l.tone)}${fresh ? ' pp-late' : ''}`
            return (
              <g key={`l${j}:${k}`} className={back(l.series) || l.dim ? 'dim' : undefined}>
                {run.pts.length > 1 && m.rects.length > 0 && <path d={linePath(run.pts, m.curve)} className="pp-casing" />}
                {run.pts.length > 1 && <path d={linePath(run.pts, m.curve)} className={`line ${tone(l.tone)}${fresh ? ' pp-reveal' : ''}`} />}
                {now && k === all.length - 1 && <Now x={last[0]} y={last[1]} id={`${uid}n`} fresh={fresh} />}
                {/* Where the line ends (or a value that stands alone): a full dot; after a value that is missing, also
                    where it starts again, so a gap reads as two shores and not as a line cut short. */}
                {k > 0 && run.pts.length > 1 && <circle cx={first[0]} cy={first[1]} r={3} className={`pp-point ${cls}`} />}
                <circle cx={last[0]} cy={last[1]} r={k === all.length - 1 ? 4 : 3} className={`pp-point ${cls}`} />
              </g>
            )
          }),
        )}
      </g>
      {m.target && L.target && (
        <g>
          <line x1={f.l} x2={W - f.r} y1={y(m.target.value)} y2={y(m.target.value)} className="target" />
          {/* Over the plot, its words take a dash of the line before them: they say which line they name. */}
          {L.target.key && <line x1={L.target.x - textWidth(L.target.words, FS) - 22} x2={L.target.x - textWidth(L.target.words, FS) - 6} y1={L.target.y - 3.5} y2={L.target.y - 3.5} className="target" />}
          <text x={L.target.x} y={L.target.y} textAnchor={L.target.anchor} className="value pp-target">
            {L.target.words}
          </text>
        </g>
      )}
      {L.says.map((s, k) => (
        <text key={`v${k}`} x={s.x} y={s.y} textAnchor={s.anchor} className={`value${s.dim ? ' back' : some || now ? ' hi' : ''}${fresh ? ' pp-late' : ''}`}>
          {s.text}
        </text>
      ))}
      {axis.map((n) => (
        <text key={`x${n.key}`} x={n.x} y={H - f.b + 15 + n.row * NAME_ROW} textAnchor={n.anchor} className={some && m.rects.some((r) => r.i === n.key && !r.dim) ? 'hi' : undefined}>
          {n.text}
        </text>
      ))}
      {m.xLabel && (
        <text x={f.l + (W - f.l - f.r) / 2} y={H - 2} textAnchor="middle" className="axis-name">
          {fit(m.xLabel, FS, W - f.l - f.r)}
        </text>
      )}
    </svg>
  )
}

/**
 * The milestones: a dashed hairline of ink at .5 down each one's category, and its words in serif over the plot,
 * with a paper edge (layout.ts `placeMarks`: one line, or two when they would touch). Text nodes, never markup.
 */
function Marks({ L, H }: { L: ReturnType<typeof layoutUpright>; H: number }) {
  const top = L.f.t
  return (
    <g className="pp-marks">
      {L.marks.map((k) => {
        const ty = markY(top, L.marks, k)
        // Down to the plot's foot, or as far as the figure that stands on its bar.
        const figure = L.says.filter((s) => s.anchor === 'middle' && Math.abs(s.x - k.x) < textWidth(s.text, FS) / 2 + 4)
        const foot = Math.max(ty + 6, Math.min(H - L.f.b, ...figure.map((s) => s.y - 11)))
        return (
          <g key={k.i}>
            <line className="pp-mark-line" x1={Math.round(k.x) + 0.5} x2={Math.round(k.x) + 0.5} y1={ty + 4} y2={foot} />
            {k.text && (
              <text className="pp-mark" x={k.tx} y={ty} textAnchor={k.anchor}>
                {k.text}
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
}
