import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Dot } from '../../art/Sample.tsx'
import { formatValue } from '../../components/chat/visual/format.ts'
import { chevronPath, edgePath } from '../../components/chat/visual/geometry.ts'
import { given } from '../../components/chat/visual/layout.ts'
import { AXES, barSides, edges, LOOKS, spots, stage, type Look, type LookName, type Place, type Seen } from '../../components/chat/visual/spatial.ts'
import { seriesStyles } from '../../components/chat/visual/tones.ts'
import type { SpatialChart } from '../../components/chat/visual/types.ts'
import { stillNow } from '../../components/explore/motion.ts'
import { t } from '../../i18n/index.ts'
import { Legend } from './Legend.tsx'
import { tone } from './tone.ts'

/*
 * Three measures at once (components/chat/visual/spatial.ts), in a box of hairlines that turns: with the mouse, with a
 * finger from side to side (up and down still scrolls the chat), or with its four words. Nothing floats: each point stands
 * on the floor by a hairline, a line leaves its shadow on it, and a bar is a block of ink with its lid. What is near is
 * larger and darker. The point under the mouse says its name there, and its three values under the box, where each
 * measure has its name.
 */

const r1 = (v: number) => Math.round(v * 10) / 10
const points = (at: readonly Seen[]) => at.map((p) => `${r1(p.x)},${r1(p.y)}`).join(' ')
/** How long it takes to turn on its own. */
const TURN_MS = 620
/** From where it comes when it has just arrived. */
const ARRIVING: Look = { turn: -1.15, lift: 0.22 }
/** With more points than this, their hairlines would be a hatch: only their shadows. */
const STEMS = 60
/** How near the mouse or a finger has to be to a point. */
const REACH = 24

/** From where the box is looked at: `put` at once, `go` turning to it by the shorter way round. */
function useLook(fresh?: boolean): { look: Look; put: (l: Look) => void; go: (to: Look) => void } {
  const [look, set] = useState<Look>(() => (fresh && !stillNow() ? ARRIVING : LOOKS.around))
  const at = useRef(look)
  const frame = useRef(0)
  const put = (l: Look) => {
    cancelAnimationFrame(frame.current)
    at.current = l
    set(l)
  }
  const go = (to: Look) => {
    if (stillNow()) return put(to)
    cancelAnimationFrame(frame.current)
    const from = { ...at.current, turn: to.turn + Math.atan2(Math.sin(at.current.turn - to.turn), Math.cos(at.current.turn - to.turn)) }
    const began = performance.now()
    const step = (now: number) => {
      const left = Math.pow(1 - Math.min(1, Math.max(0, now - began) / TURN_MS), 3)
      at.current = { turn: to.turn + (from.turn - to.turn) * left, lift: to.lift + (from.lift - to.lift) * left }
      set(at.current)
      if (left > 0) frame.current = requestAnimationFrame(step)
    }
    frame.current = requestAnimationFrame(step)
  }
  useEffect(() => {
    if (at.current === ARRIVING) go(LOOKS.around)
    return () => cancelAnimationFrame(frame.current)
  }, [])
  return { look, put, go }
}

export function SpatialPlot({ chart, width: W, locale, label, fresh, tall }: { chart: SpatialChart; width: number; locale: string; label: string; fresh?: boolean; tall?: number }) {
  const { look, put, go } = useLook(fresh)
  const [view, setView] = useState<LookName>('around')
  const [solo, setSolo] = useState<number>()
  const [lit, setLit] = useState<number>()
  const held = useRef<{ id: number; x: number; y: number; look: Look; turned: boolean }>(undefined)
  const { spots: all, ends, floor, foot } = useMemo(() => spots(chart), [chart])
  if (!all.length) return null
  const [bars, lines] = [chart.type === 'bar3d', chart.type === 'line3d']
  const H = Math.round(tall ? given(tall, 160, W * 0.7) : Math.min(330, Math.max(236, W * 0.52)))
  const box = stage(look, W, H, { x: 26, y: 22 })
  const names = { x: chart.xLabel, y: chart.yLabel, z: chart.zLabel }
  const keys = seriesStyles(chart).map((style, i) => ({ label: chart.series[i]!.name, ...style }))
  const seen = all.map((s, k) => ({ ...s, k, at: box.at(s.place), foot: box.at({ ...s.place, z: floor }) })).filter((s) => solo === undefined || s.series === solo)
  const far = [...seen].sort((a, b) => a.at.near - b.at.near)
  const now = seen.find((s) => s.k === lit)

  // ── The box: its floor, and the two walls behind what is in it, which are not seen from above ──
  const { back } = box
  const wall = Math.cos(look.lift)
  const run = (a: Place, b: Place) => {
    const [from, to] = [box.at(a), box.at(b)]
    return edgePath(from.x, from.y, to.x, to.y)
  }
  const ground = [0, 0.25, 0.5, 0.75, 1].map((v) => run({ x: v, y: 0, z: floor }, { x: v, y: 1, z: floor }) + run({ x: 0, y: v, z: floor }, { x: 1, y: v, z: floor })).join('')
  const walls = [0, 0.5, 1].map((z) => run({ x: 0, y: back.y, z }, { x: 1, y: back.y, z }) + run({ x: back.x, y: 0, z }, { x: back.x, y: 1, z })).join('')
  const along = edges(look, box, floor)
  const axes = AXES.flatMap((a) => {
    const [from, to] = [box.at(along[a][0]), box.at(along[a][1])]
    const long = Math.hypot(to.x - from.x, to.y - from.y)
    // Seen from its end, a measure is a point: nothing to draw.
    if (long < 14) return []
    const [ux, uy] = [(to.x - from.x) / long, (to.y - from.y) / long]
    const tip = { x: to.x + ux * 9, y: to.y + uy * 9 }
    return [{ a, d: edgePath(from.x, from.y, tip.x, tip.y), head: chevronPath(tip.x, tip.y, ux, uy, 6), x: r1(tip.x + ux * 9), y: r1(tip.y + uy * 9 + 3.5) }]
  })

  // ── Turning it, and pointing at what is in it ──
  const nearest = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const k = r.width / W || 1
    const [x, y] = [(e.clientX - r.left) / k, (e.clientY - r.top) / k]
    let best: { k: number; d: number } | undefined
    for (const s of seen) {
      const d = Math.hypot(s.at.x - x, s.at.y - y) - s.at.near
      if (d <= REACH && (!best || d < best.d)) best = { k: s.k, d }
    }
    return best?.k
  }
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const h = held.current
    if (h?.id !== e.pointerId) {
      if (e.pointerType === 'mouse') setLit(nearest(e))
      return
    }
    const [dx, dy] = [e.clientX - h.x, e.clientY - h.y]
    if (!h.turned) {
      if (Math.hypot(dx, dy) < 4) return
      h.turned = true
      e.currentTarget.setPointerCapture(e.pointerId)
      setLit(undefined)
      setView('around')
    }
    const lift = e.pointerType === 'touch' ? h.look.lift : Math.min(Math.PI / 2, Math.max(0, h.look.lift + dy * 0.006))
    put({ turn: h.look.turn + dx * 0.008, lift })
  }
  const release = (e: PointerEvent<SVGSVGElement>) => {
    const h = held.current
    held.current = undefined
    if (h?.id === e.pointerId && !h.turned) setLit(nearest(e))
  }
  // From above, a bar is only its lid.
  const looks: [LookName, string][] = [['around', t('visual.girada')], ['front', t('visual.deFrente')], ['side', t('visual.deLado')], ...(bars ? [] : [['above', t('visual.desdeArriba')] as [LookName, string]])]

  return (
    <div className="pl-box">
      <div className="pl-box-head">
        {keys.length > 1 && <Legend items={keys} solo={solo} onSolo={setSolo} />}
        <div className="pl-box-looks" role="group" aria-label={t('visual.desdeDonde')}>
          {looks.map(([name, word]) => (
            <button
              type="button"
              key={name}
              aria-pressed={name === view}
              onClick={() => {
                setView(name)
                go(LOOKS[name])
              }}
            >
              {word}
            </button>
          ))}
        </div>
      </div>
      <svg
        className="plot pb"
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={label}
        onPointerDown={(e) => {
          if (e.button === 0) held.current = { id: e.pointerId, x: e.clientX, y: e.clientY, look, turned: false }
        }}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={() => (held.current = undefined)}
        onPointerLeave={(e) => e.pointerType === 'mouse' && !held.current?.turned && setLit(undefined)}
      >
        <path className="pb-net" d={ground} />
        {wall > 0.05 && <path className="pb-net" d={walls} style={{ opacity: r1(wall) }} />}
        <g className="pb-axes">
          {axes.map((x) => (
            <path key={x.a} d={x.d + x.head} />
          ))}
        </g>
        {lines &&
          chart.series.map((_, i) => {
            const own = seen.filter((s) => s.series === i)
            return (
              own.length > 0 && (
                <g key={i}>
                  <polyline className="pb-shadow" points={points(own.map((s) => s.foot))} />
                  <polyline className={`line ${tone(keys[i]!.tone)}`} points={points(own.map((s) => s.at))} />
                </g>
              )
            )
          })}
        {!bars && !lines && (
          <g className="pb-feet">
            {far.map((s) => (
              <g key={s.k}>
                {all.length <= STEMS && <line x1={r1(s.foot.x)} y1={r1(s.foot.y)} x2={r1(s.at.x)} y2={r1(s.at.y)} />}
                <ellipse cx={r1(s.foot.x)} cy={r1(s.foot.y)} rx={2.6} ry={r1(0.6 + 2 * Math.sin(look.lift))} />
              </g>
            ))}
          </g>
        )}
        {!lines &&
          far.map((s) => {
            const n = keys[s.series]!.tone
            if (!bars) {
              return (
                <g key={s.k} opacity={r1(0.5 + 0.5 * s.at.near)}>
                  <Dot x={r1(s.at.x)} y={r1(s.at.y)} r={r1(3.4 + 1.8 * s.at.near)} n={n} />
                </g>
              )
            }
            const side = barSides(s.place, foot, floor, box)
            return (
              <g key={s.k} className={`${tone(n)}${now && now.k !== s.k ? ' dim' : ''}`}>
                <polygon className="pb-side" points={points(side.x)} />
                <polygon className="pb-front" points={points(side.y)} />
                <polygon className="pb-lid" points={points(side.lid)} />
              </g>
            )
          })}
        {axes.map((x) => (
          <text key={x.a} className="pb-axis" x={x.x} y={x.y} textAnchor="middle">
            {x.a}
          </text>
        ))}
        {now && (
          <g className="pb-lit">
            {!bars && <circle cx={r1(now.at.x)} cy={r1(now.at.y)} r={r1(8 + 2 * now.at.near)} />}
            <text className="value" x={r1(now.at.x)} y={r1(now.at.y - (bars ? 10 : 14))} textAnchor={now.at.x > W * 0.78 ? 'end' : now.at.x < W * 0.22 ? 'start' : 'middle'}>
              {now.label || keys[now.series]!.label}
            </text>
          </g>
        )}
      </svg>
      <dl className="pl-box-names">
        {AXES.map((a) => (
          <div key={a}>
            <dt>
              <i>{a}</i> {names[a]}
            </dt>
            <dd data-lit={now ? '' : undefined}>{now ? formatValue(now.value[a], undefined, locale) : [...new Set(ends[a].map((v) => formatValue(v, undefined, locale)))].join(' – ')}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
