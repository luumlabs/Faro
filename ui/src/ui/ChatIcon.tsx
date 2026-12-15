import type { Ref } from 'react'

/** Monochrome controls share a 24-point grid. Each button supplies its accessible name. */
const shapes = {
  plus: <path d="M12 5v14M5 12h14" />,
  mic: <><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5.5 10.5v1a6.5 6.5 0 0 0 13 0v-1M12 18v3m-3 0h6" /></>,
  send: <path d="M12 19V5m-6 6 6-6 6 6" />,
  stop: <rect x="5.5" y="5.5" width="13" height="13" rx="2.5" fill="currentColor" stroke="none" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  copy: <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15.5 5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2" /></>,
  check: <path d="m4.5 12 5 5 10-10.5" />,
  share: <path d="M12 15V3.5m-4 4 4-4 4 4M7.5 10H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-1.5" />,
  listen: <path d="M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 0 1 0 7m2.5-9.5a8.5 8.5 0 0 1 0 12" />,
  text: <path d="M4.5 6.5h15m-15 5.5h15m-15 5.5h9" />,
  ask: <path d="M5.5 4.5h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9l-5 3v-3.5a2 2 0 0 1-1-1.7V6.5a2 2 0 0 1 2-2Z" />,
  image: <><rect x="3" y="4.5" width="18" height="15" rx="2" /><circle cx="8" cy="9" r="1.3" fill="currentColor" stroke="none" /><path d="m5 17 5-5 3 3 2-2 4 4" /></>,
  doc: <><path d="M13.5 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8.5L13.5 3Z" /><path d="M13 3.5V9h5.5M8.5 13h7m-7 3.5h5" /></>,
  table: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9.5h18M3 15h18M10 9.5V20" /></>,
  reload: <path d="M20 5v6h-6M20 11a8 8 0 1 0-2 6.5" />,
  collapse: <path d="M4 9h5V4m6 0v5h5m0 6h-5v5M9 20v-5H4" />,
  expand: <path d="M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5" />,
  back: <path d="m14.5 5-7 7 7 7" />,
  chevron: <path d="m9.5 5 7 7-7 7" />,
  play: <path d="m7 4.5 13 7.5-13 7.5Z" />,
  pause: <path d="M8.5 5v14m7-14v14" />,
  compare: <><rect x="3.5" y="5" width="7" height="14" rx="1.5" /><rect x="13.5" y="5" width="7" height="14" rx="1.5" /></>,
  signal: (
    <g fill="currentColor" stroke="none">
      <rect x="2" y="9" width="2.5" height="6" rx="1.25" />
      <rect x="6.4" y="5.5" width="2.5" height="13" rx="1.25" />
      <rect x="10.8" y="2.5" width="2.5" height="19" rx="1.25" />
      <rect x="15.2" y="5.5" width="2.5" height="13" rx="1.25" />
      <rect x="19.6" y="9" width="2.5" height="6" rx="1.25" />
    </g>
  ),
}

export function ChatIcon({ name, size = 20, className, ref }: {
  name: keyof typeof shapes
  size?: number
  className?: string
  ref?: Ref<SVGSVGElement>
}) {
  return (
    <svg ref={ref} className={className ? `chat-icon ${className}` : 'chat-icon'} width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {shapes[name]}
    </svg>
  )
}
