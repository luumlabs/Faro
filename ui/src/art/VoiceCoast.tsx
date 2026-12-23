import { useId, useLayoutEffect, useRef } from 'react'
import { COAST_AT_REST, coastPose, LIGHT_AT_REST, LIGHT_STEPS } from './coast-motion.ts'
import { EXPOSURE_MS, screenFilm } from './film-clock.ts'

const coast = new URL('./costa-firme.webp', import.meta.url).href
const sheets = new URL('./costa-piezas.webp', import.meta.url).href
/** How far its light reaches while it shows something. The rest of the way is drawn over her screen (macctl Light.swift). */
const SHOWS = .84
/** The sea around it, a stroke for each wave. */
const RIPPLES = <>
  <path data-ripple="" d="M8 49.6l13-.8 6.5.4 7-1 5 .2m42 1.1 5.5.6 4-1 9 1 12-.4" />
  <path data-ripple="" d="M15 54.4l6.5-.9 6.5.2 4.5-.8 8.5.6 4-1 7 .5 6-.5m15 1.9 6-1.2 8 .9 6-1.2 11 .7" />
  <path data-ripple="" d="M28 57.8l7-1 6 1 6.5-.5 7 .5m15-.7l6 .5 4.8-1 8.2.7 4.5-.4" />
  <path data-ripple="" d="M42 60.6l7-.4 7.5.6 5.5-.6 5 .8 9-.6" />
</>
/** Its two beams turn on the same picture: right is 0, down a quarter turn. */
const HALF = Math.PI
const shortest = (turn: number) => turn - 2 * HALF * Math.round(turn / (2 * HALF))

/**
 * The plate and poses of Logbook, framed around the tower. The light, gull and waves move on the shared clock, one
 * drawing at a time, and what changes all the time is read by it then: `level`, how loud she is from 0 to 1, and
 * `aim`, what its light is on, in points from the lantern.
 */
export function VoiceCoast({ lit, working, speaking, level, aim }: {
  lit: boolean; working: boolean; speaking: boolean
  level: { readonly current: number }
  aim: { readonly current?: () => { x: number; y: number } | undefined }
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const root = useRef<SVGSVGElement>(null)
  const activity = useRef({ working, speaking })
  activity.current = { working, speaking }
  useLayoutEffect(() => {
    const svg = root.current!
    const beam = svg.querySelector<SVGGElement>('[data-light]')!
    const glow = svg.querySelector<SVGCircleElement>('[data-glow]')!
    const bird = svg.querySelector<SVGSVGElement>('[data-gull]')!
    const grass = svg.querySelector<SVGSVGElement>('[data-grass]')!
    const ripples = svg.querySelectorAll<SVGPathElement>('[data-ripple]')
    const reflections = svg.querySelectorAll<SVGPathElement>('[data-reflection]')
    let angle = LIGHT_AT_REST
    let last = -1
    let voice = 0
    /** Which way the light looks while it shows something, and how far it has got there. */
    let way: number | undefined
    let shown = 0
    return screenFilm(time => {
      const { working, speaking } = activity.current
      const elapsed = time ?? 0
      const step = last < 0 ? 0 : Math.min(2, (elapsed - last) / EXPOSURE_MS)
      last = time ?? -1
      const at = aim.current?.()
      if (!at) angle = (angle + step * (working ? 1.65 : speaking ? 1.25 : .85)) % LIGHT_STEPS
      const pose = time === null ? COAST_AT_REST : coastPose(elapsed, angle)
      const { reach, facing } = pose.beams[0]
      const energy = time === null ? 0 : speaking ? .55 + Math.sin(elapsed / 117) * .45 : (voice += (level.current - voice) * .6)
      const side = reach < 0 ? HALF : 0
      if (at) {
        const to = Math.atan2(at.y, at.x)
        if (time === null) way = to
        way ??= side
        way += shortest(to - way) * .5
        shown = time === null ? 1 : Math.min(1, shown + .34)
      } else if (way !== undefined) {
        // Back to the sea, and it turns again from there.
        way += shortest(side - way) * .5
        shown = Math.max(0, shown - .34)
        if (!shown) way = undefined
      }
      const length = way === undefined ? reach : Math.abs(reach) + (SHOWS - Math.abs(reach)) * shown
      beam.setAttribute('transform', 'translate(62 16) rotate(' + ((way ?? 0) * 180 / HALF).toFixed(1) + ') scale(' + length.toFixed(3) + ' 1)')
      beam.style.opacity = String(.67 + (facing * .2 + energy * .13) * (1 - shown) + .3 * shown)
      glow.setAttribute('r', String(6 + 5 * pose.flare * (1 - shown) + energy * 4 + 3 * shown))
      bird.setAttribute('x', String(31 + (pose.gull.x - 764) * .28))
      bird.setAttribute('y', String(22 + (pose.gull.y - 95) * .27))
      bird.setAttribute('viewBox', (2 + pose.gull.pose * 50) + ' 202 48 30')
      grass.setAttribute('viewBox', (2 + pose.grass * 87) + ' 161 85 39')
      ripples.forEach((el, n) => {
        const wave = pose.strokes[n + 2]!
        el.setAttribute('transform', 'translate(' + (wave.dx * .36).toFixed(2) + ' ' + (wave.dy * .43).toFixed(2) + ')')
        el.style.opacity = String(wave.ink * .94)
      })
      reflections.forEach((el, n) => {
        const wave = pose.strokes[n + 3]!
        el.setAttribute('transform', 'translate(' + (wave.dx * .19).toFixed(2) + ' ' + (wave.dy * .39).toFixed(2) + ')')
        el.style.strokeWidth = String(.65 + energy * (1.25 - n * .32))
        el.style.opacity = String(.5 + .26 * pose.flare + energy * .24)
      })
    })
  }, [level, aim])
  const plate = <image href={coast} x="-141.88" y="-5.96" width="240" height="80.16" />
  return <>
    {/* Its own paper, cut around the ink: it is read over anything, and there is nothing else of it to see. */}
    <svg viewBox="0 0 124 66" width="124" height="66" aria-hidden="true" className="os-coast-paper">
      <filter id={uid + 'cut'} x="-20%" y="-20%" width="140%" height="140%">
        <feMorphology in="SourceAlpha" operator="dilate" radius="3.2" />
        <feGaussianBlur stdDeviation="2.4" />
        <feComponentTransfer result="cut"><feFuncA type="linear" slope="2.2" /></feComponentTransfer>
        <feFlood /><feComposite in2="cut" operator="in" />
      </filter>
      <g mask={'url(#' + uid + 'near)'}>
        <g filter={'url(#' + uid + 'cut)'}>
          <g mask={'url(#' + uid + 'shore)'}>{plate}</g>
          <g fill="none" stroke="#000" strokeWidth="2">{RIPPLES}</g>
        </g>
      </g>
    </svg>
    <svg ref={root} viewBox="0 0 124 66" width="124" height="66" aria-hidden="true" className="os-coast-print">
      <defs>
        <linearGradient id={uid + 'ray'}>
          <stop stopColor="#ffb048" /><stop offset=".42" stopColor="#ffbf64" stopOpacity=".78" />
          <stop offset="1" stopColor="#ffc079" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={uid + 'halo'}>
          <stop stopColor="#fffcda"/><stop offset=".22" stopColor="#ffba59" stopOpacity=".9"/>
          <stop offset="1" stopColor="#ffab42" stopOpacity="0"/>
        </radialGradient>
        <linearGradient id={uid + 'fade'}>
          <stop stopColor="white" stopOpacity="0"/><stop offset=".27" stopColor="white"/>
          <stop offset=".84" stopColor="white"/><stop offset="1" stopColor="white" stopOpacity="0"/>
        </linearGradient>
        <mask id={uid + 'shore'}><rect x="10" width="99" height="66" fill={'url(#' + uid + 'fade)'} /></mask>
        <radialGradient id={uid + 'rock'}>
          <stop offset=".5" stopColor="white"/><stop offset="1" stopColor="white" stopOpacity="0"/>
        </radialGradient>
        <mask id={uid + 'near'} x="-20%" y="-20%" width="140%" height="140%">
          <rect className="os-far" x="-12" y="-12" width="148" height="90" fill="white" />
          <ellipse cx="62" cy="34" rx="29" ry="42" fill={'url(#' + uid + 'rock)'} />
        </mask>
      </defs>
      <g mask={'url(#' + uid + 'near)'}>
        <g className="os-print-ink" mask={'url(#' + uid + 'shore)'}>
          {plate}
          <svg overflow="hidden" data-grass x="71.7" y="30.5" width="20.4" height="9.36" viewBox="2 161 85 39">
            <image href={sheets} width="698" height="234" preserveAspectRatio="none" />
          </svg>
        </g>
        <g className="os-print-ink"><svg overflow="hidden" data-gull x="29" y="21" width="12" height="7.5" viewBox="2 202 48 30">
          <image href={sheets} width="698" height="234" preserveAspectRatio="none" />
        </svg></g>
        <g fill="none" strokeLinecap="round" strokeLinejoin="round" stroke="#252421" strokeWidth=".93" className="os-print-ink">
          {RIPPLES}
        </g>
      </g>
      <g className="os-light" data-lit={lit || undefined}>
        <g data-light="" fill={'url(#' + uid + 'ray)'}>
          <path d="M2 -1.4L56 -9l-8 3.4L61 -7 59 5.7l-8-.8 5 2.2L2 1.6Z"/>
          <path d="M2 -.5L53 -3l-8 2 15 1-13 1 6 1.4L2 .7Z"/>
        </g>
        <circle data-glow="" cx="62" cy="16" r="10" fill={'url(#' + uid + 'halo)'}/>
        <path stroke="#ffb762" strokeWidth="2.35" d="M58.4 16.1l7.4-.4" />
        <circle cx="62" cy="16" r="1.5" fill="#fffbd8" />
        <g stroke="#ee963f" strokeLinecap="round" fill="none">
          <path data-reflection="" d="M55 54.6l6 .3 7.5-.5" />
          <path data-reflection="" d="M58 57.4l4-.5 4 .5" />
          <path data-reflection="" d="M60 60l4 .4" />
        </g>
      </g>
    </svg>
  </>
}
