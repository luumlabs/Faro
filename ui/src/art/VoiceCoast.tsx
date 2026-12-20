import { useId, useLayoutEffect, useRef } from 'react'
import { COAST_AT_REST, coastPose, LIGHT_AT_REST, LIGHT_STEPS } from './coast-motion.ts'
import { EXPOSURE_MS, screenFilm } from './film-clock.ts'

const coast = new URL('./costa-firme.webp', import.meta.url).href
const sheets = new URL('./costa-piezas.webp', import.meta.url).href
/** The plate and poses of Logbook, framed around the tower. The ink prints
 * directly on the desktop. The light, gull and waves move on the shared clock. */
export function VoiceCoast({ lit, working, speaking, level }: {
  lit: boolean; working: boolean; speaking: boolean; level: number
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const root = useRef<SVGSVGElement>(null)
  const activity = useRef({ working, speaking, level })
  activity.current = { working, speaking, level }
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
    return screenFilm(time => {
      const { working, speaking, level } = activity.current
      const elapsed = time ?? 0
      const step = last < 0 ? 0 : Math.min(2, (elapsed - last) / EXPOSURE_MS)
      last = time ?? -1
      angle = (angle + step * (working ? 1.65 : speaking ? 1.25 : .85)) % LIGHT_STEPS
      const pose = time === null ? COAST_AT_REST : coastPose(elapsed, angle)
      const light = pose.beams[0]
      const energy = time === null ? 0 : speaking ? .55 + Math.sin(elapsed / 117) * .45 : level
      beam.setAttribute('transform', 'translate(62 16) scale(' + light.reach.toFixed(3) + ' 1)')
      beam.style.opacity = String(.67 + light.facing * .2 + energy * .13)
      glow.setAttribute('r', String(6 + 5 * pose.flare + energy * 3))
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
  }, [])
  return <svg ref={root} viewBox="0 0 124 66" width="124" height="66" aria-hidden="true" className="os-coast-print">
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
    </defs>
    <g className="os-print-ink" mask={'url(#' + uid + 'shore)'}>
      <image href={coast} x="-141.88" y="-5.96" width="240" height="80.16" />
      <svg overflow="hidden" data-grass x="71.7" y="30.5" width="20.4" height="9.36" viewBox="2 161 85 39">
        <image href={sheets} width="698" height="234" preserveAspectRatio="none" />
      </svg>
    </g>
    <g className="os-print-ink"><svg overflow="hidden" data-gull x="29" y="21" width="12" height="7.5" viewBox="2 202 48 30">
      <image href={sheets} width="698" height="234" preserveAspectRatio="none" />
    </svg></g>
    <g fill="none" strokeLinecap="round" strokeLinejoin="round" stroke="#252421" strokeWidth=".93" className="os-print-ink">
      <path data-ripple="" d="M8 49.6l13-.8 6.5.4 7-1 5 .2m42 1.1 5.5.6 4-1 9 1 12-.4" />
      <path data-ripple="" d="M15 54.4l6.5-.9 6.5.2 4.5-.8 8.5.6 4-1 7 .5 6-.5m15 1.9 6-1.2 8 .9 6-1.2 11 .7" />
      <path data-ripple="" d="M28 57.8l7-1 6 1 6.5-.5 7 .5m15-.7l6 .5 4.8-1 8.2.7 4.5-.4" />
      <path data-ripple="" d="M42 60.6l7-.4 7.5.6 5.5-.6 5 .8 9-.6" />
    </g>
    <g visibility={lit ? 'visible' : 'hidden'}>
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
}
