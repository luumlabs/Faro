import type { ActionKind } from '../components/chat/action-art.ts'
import { ACTION_AT_REST, actionPose, placed, swellLine, type ActionPose } from './action-motion.ts'
import { screenFilm } from './film-clock.ts'

/*
 * Puts a small drawing's film on the page (art/action-motion.ts says where everything is at each exposure). The
 * drawing is an SVG whose moving parts are named: `data-piece` for what changes place, `data-stroke` for what is
 * written, `data-swell` for the sea's line, `data-pen` for the pen that follows what it writes, and `data-hand` for the
 * tremor of the ink. Places are set as plain SVG transforms in the drawing's own units, one whole drawing at a time:
 * nothing is handed to a transition, so no part can be caught between two drawings.
 */

/**
 * The hand's three tremors. The grain of the ink's wobble is a little finer in each, so the same line is drawn a
 * hair differently (never somewhere else): it boils, it does not jump.
 */
const TREMORS = ['0.04', '0.0414', '0.0428'] as const

/** What paints one drawing of the film on `svg`. */
export function actionPainter(svg: SVGSVGElement): (pose: ActionPose) => void {
  const pieces = new Map<string, SVGElement[]>()
  for (const el of svg.querySelectorAll<SVGElement>('[data-piece]')) {
    const name = el.dataset.piece!
    const list = pieces.get(name)
    if (list) list.push(el)
    else pieces.set(name, [el])
  }
  const strokes = new Map<string, { el: SVGGeometryElement; length: number }>()
  for (const el of svg.querySelectorAll<SVGGeometryElement>('[data-stroke]')) strokes.set(el.dataset.stroke!, { el, length: 0 })
  const sea = svg.querySelector<SVGPathElement>('[data-swell]')
  const hands = svg.querySelectorAll<SVGElement>('[data-hand]')
  const pen = svg.querySelector<SVGElement>('[data-pen]')

  // Only what changed is written to the page.
  const said = new Map<Element, Map<string, string>>()
  const say = (el: Element, name: string, value: string) => {
    let mine = said.get(el)
    if (!mine) said.set(el, (mine = new Map()))
    if (mine.get(name) === value) return
    mine.set(name, value)
    if (name === 'opacity') (el as SVGElement).style.opacity = value
    else if (name === 'visibility') (el as SVGElement).style.visibility = value
    else el.setAttribute(name, value)
  }

  const pointOn = (name: string, at: number) => {
    const stroke = strokes.get(name)
    if (!stroke || typeof stroke.el.getPointAtLength !== 'function') return undefined
    stroke.length ||= stroke.el.getTotalLength()
    return stroke.el.getPointAtLength(stroke.length * Math.min(1, Math.max(0, at)))
  }

  const paint = (pose: ActionPose) => {
    for (const [name, piece] of Object.entries(pose.pieces)) {
      const where = placed(piece)
      const ink = piece.ink === undefined ? '' : String(Math.round(Math.min(1, Math.max(0, piece.ink)) * 100) / 100)
      for (const el of pieces.get(name) ?? []) {
        say(el, 'transform', where)
        if (ink) say(el, 'opacity', ink)
      }
    }
    for (const [name, [from, to]] of Object.entries(pose.drawn)) {
      const stroke = strokes.get(name)
      if (!stroke) continue
      const length = Math.max(0, to - from) * 100
      // A stroke of no length would still leave the dot of its round end.
      say(stroke.el, 'visibility', length < 0.5 ? 'hidden' : 'visible')
      say(stroke.el, 'stroke-dasharray', `${Math.round(length * 10) / 10} 200`)
      say(stroke.el, 'stroke-dashoffset', String(-Math.round(from * 1000) / 10))
    }
    if (sea && pose.swell) say(sea, 'd', swellLine(pose.swell))
    if (pen && pose.pen) {
      const a = pointOn(...pose.pen.from)
      const b = pose.pen.way > 0 ? pointOn(...pose.pen.to) : a
      if (a && b) {
        const x = a.x + (b.x - a.x) * pose.pen.way
        const y = a.y + (b.y - a.y) * pose.pen.way - pose.pen.up
        say(pen, 'transform', `translate(${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10})`)
      }
    }
    for (const hand of hands) say(hand, 'baseFrequency', TREMORS[pose.hand % TREMORS.length]!)
  }

  return paint
}

/** Puts the film of `kind` on the clock; returns how to take it off. */
export function screenAction(svg: SVGSVGElement, kind: Exclude<ActionKind, 'think'>): () => void {
  const paint = actionPainter(svg)
  return screenFilm((ms) => paint(ms === null ? ACTION_AT_REST[kind] : actionPose(kind, ms)))
}

/** The drawing whole and still, off the clock: what a step shows while nothing is being done. */
export function restAction(svg: SVGSVGElement, kind: Exclude<ActionKind, 'think'>) {
  actionPainter(svg)(ACTION_AT_REST[kind])
}
