import { MARK_CENTER, MARK_LANTERN } from '../../../shared/faro-mark.ts'
import { BEACON_AT_REST, BEACON_TURN_MS, BEACON_WORKING_MS, beaconPose, beaconTurn, type BeaconPose } from './action-motion.ts'
import { screenFilm } from './film-clock.ts'

/*
 * The lighthouse's light as a film (art/Lighthouse.tsx draws its parts; art/action-motion.ts says where the lamp has
 * turned to). Two beams half a turn apart: long when they cross the picture, gathered into the lantern's glow when
 * one looks at us. The one on our side of the tower is the brighter. Each drawing is held for a tenth of a second.
 *
 * The lamp starts where the one clock says it is, so a lighthouse that appears joins the turn of the others; from
 * there it adds its own time, faster while Faro works, so a change of pace never makes a beam jump.
 */
/** What paints the light on `root` for one drawing of the film. */
export function beaconPainter(root: SVGGElement, read: () => { reach: number }): (pose: BeaconPose) => void {
  const beams = [...root.querySelectorAll<SVGPathElement>('[data-beam]')]
  const halo = root.querySelector<SVGCircleElement>('[data-halo]')
  const lantern = root.querySelector<SVGPathElement>('[data-lantern]')
  // The large lighthouse's light (Lighthouse.tsx `soft`): one slender, feathered beam that goes round.
  const soft = root.hasAttribute('data-soft')
  const num = (v: number) => String(Math.round(v * 100) / 100)

  const paint = (pose: BeaconPose) => {
    const { reach } = read()
    for (const el of beams) {
      const beam = pose.beams[Number(el.dataset.beam)]!
      const spread = Number(el.dataset.spread)
      const across = Math.abs(beam.reach)
      // Edge-on to us there is no beam to draw: its light is in the lantern.
      if (across < 0.1) {
        el.style.opacity = '0'
        continue
      }
      const dir = beam.reach < 0 ? -1 : 1
      const length = reach * across
      // Behind the tower it is the fainter; the large light's one beam dims further there, so it is seen to turn.
      const near = soft ? 0.3 + 0.7 * ((beam.facing + 1) / 2) : 0.4 + 0.6 * ((beam.facing + 1) / 2)
      // Thin where it leaves the lamp, opening as it goes; the wider pass is the fainter. Large, it stays slender.
      const thin = (soft ? 0.3 : 0.16) * spread
      const open = (soft ? 0.42 + 0.07 * length : 0.5 + 0.1 * length) * spread
      const end = MARK_CENTER + dir * length
      el.setAttribute('d', `M${MARK_CENTER} ${num(MARK_LANTERN - thin)}L${num(end)} ${num(MARK_LANTERN - open)}L${num(end)} ${num(MARK_LANTERN + open)}L${MARK_CENTER} ${num(MARK_LANTERN + thin)}Z`)
      el.setAttribute('fill', dir < 0 ? el.dataset.left! : el.dataset.right!)
      el.style.opacity = num((spread > 1 ? (soft ? 0.3 : 0.45) : soft ? 0.95 : 0.8) * near * Math.sqrt(across))
    }
    // With one beam, the lantern is fullest as that beam looks at us and lowest while it is behind the tower.
    const glow = soft ? 0.45 + 0.55 * Math.max(0, pose.beams[0].facing) ** 2 : pose.lantern
    if (halo) {
      halo.setAttribute('r', num(soft ? 1.6 + 2.6 * glow : 1.5 + 1.5 * glow))
      halo.style.opacity = num(0.5 + 0.5 * glow)
    }
    if (lantern) lantern.style.opacity = num(0.5 + 0.5 * glow)
  }

  return paint
}

/** Puts the light on the clock; returns how to take it off. */
export function screenBeacon(root: SVGGElement, read: () => { working: boolean; reach: number }): () => void {
  const paint = beaconPainter(root, read)
  let turn: number | undefined
  let at = 0
  const off = screenFilm((ms) => {
    if (ms === null) return paint(BEACON_AT_REST)
    const { working } = read()
    turn = turn === undefined ? beaconTurn(ms, working) : (turn + Math.max(0, Math.min(400, ms - at)) / (working ? BEACON_WORKING_MS : BEACON_TURN_MS)) % 1
    at = ms
    paint(beaconPose(turn))
  })
  // Off the clock the lantern is left as it rests, not wherever the turn had it.
  return () => {
    off()
    paint(BEACON_AT_REST)
  }
}
