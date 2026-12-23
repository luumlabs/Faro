import { PAINT } from '../art/marks-data.ts'
import { BLOT, blotPaths, slideMarkStrokes, type SlideMarkName } from '../art/slide-art.ts'

/*
 * What a slide is drawn with besides its words (art/slide-art.ts holds the drawings; styles/deck.css lays them out): a
 * small mark by hand, and the lamp's light under a word. Both silent (`aria-hidden`): the words next to them already say
 * what they say, and none of them is ever the only thing that does. The coast is art/SheetCoast.tsx.
 */

/** A small mark, ink with the pulse of a hand over a loose wash, as plain paths with no filter. Sized in `em`, with the slide. */
export function SlideMark({ name, className }: { name: SlideMarkName; className?: string }) {
  return (
    <span className={className ? `slide-mark ${className}` : 'slide-mark'} data-mark={name} aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false">
        {slideMarkStrokes(name).map((s, i) => (
          <path key={i} d={s.d} fill={s.fill ? PAINT[s.fill] : 'none'} fillOpacity={s.fill ? s.fillOpacity : undefined} stroke={s.stroke ? PAINT[s.stroke] : undefined} strokeOpacity={s.stroke ? s.strokeOpacity : undefined} strokeWidth={s.stroke ? s.width : undefined} />
        ))}
      </svg>
    </span>
  )
}

/**
 * The light under a word that asks for a look (a badge, a kicker). It fills its parent's box (the parent is `position:
 * relative`) and is stretched to it; its edge is drawn at a width that does not stretch. `seed` is what it sits under
 * (its words): the same words, the same light.
 */
export function Blot({ seed = 0 }: { seed?: number }) {
  const { body, pool } = blotPaths(seed)
  return (
    <svg className="slide-blot" viewBox={`0 0 ${BLOT.box.w} ${BLOT.box.h}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path className="b-body" d={body} />
      <path className="b-pool" d={pool} />
    </svg>
  )
}
