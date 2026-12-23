import { useId } from 'react'
import { TREND, type TrendLine } from '../../components/chat/visual/trend.ts'
import { Fade, Now } from './Paint.tsx'

/**
 * How a figure has been coming, small, beside it: in the conversation and on a slide the same. A line of ink over a
 * thin wash, and the light where it stands now. `words`: what a screen reader hears; without them it is part of the
 * figure beside it. Its place sizes it, in the ratio of `TREND` (styles/plot.css, deck.css).
 */
export function Trend({ line, words }: { line: TrendLine; words?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  return (
    <svg className="pl-trend" viewBox={`0 0 ${TREND.w} ${TREND.h}`} role={words ? 'img' : undefined} aria-label={words} aria-hidden={words ? undefined : true} focusable="false">
      <defs>
        <Fade id={`${id}f`} />
      </defs>
      <path d={line.area} style={{ fill: `url(#${id}f)` }} />
      <path className="pl-trend-line" d={line.d} />
      <Now x={line.end.x} y={line.end.y} r={8} id={`${id}n`} />
      <circle className="pp-point s0" cx={line.end.x} cy={line.end.y} r={2.6} />
    </svg>
  )
}
