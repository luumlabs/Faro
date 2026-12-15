import type { Ref } from 'react'
import './ink.css'

export type StampName = 'microphone' | 'book' | 'nib' | 'key' | 'bell' | 'calendar' | 'conversation' | 'gear' | 'paperclip'
  | 'profile' | 'routine' | 'spark' | 'links' | 'phone' | 'display' | 'archive'

/** The impressions share a three-column grid on each alpha sheet. The printed ink inherits the surface's foreground. */
export function InkStamp({ name, size, className = '', ref }: {
  name: StampName
  size?: number
  className?: string
  ref?: Ref<SVGSVGElement>
}) {
  return (
    <svg ref={ref} className={`faro-stamp ${className}`.trimEnd()} data-stamp={name} width={size} height={size}
      viewBox="0 0 24 24" focusable="false" aria-hidden="true">
      <rect width="24" height="24" fill="currentColor" />
    </svg>
  )
}
