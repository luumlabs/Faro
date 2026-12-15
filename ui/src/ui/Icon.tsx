import { InkStamp } from '../art/InkStamp.tsx'

/** Fine-line details for tools that need distinct outlines, on the same 20-point canvas as the pen marks. */
const PATHS: Record<string, string> = {
  eye: 'M2.500 10s2.800-5 7.500-5 7.500 5 7.500 5-2.800 5-7.500 5-7.500-5-7.500-5Zm7.500 2.200a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400Z',
  lock: 'M6 9V7a4 4 0 0 1 8 0v2M5 9h10v7.500H5z',
  clock: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm0-11v4l2.600 1.700',
  image: 'M3.500 5h13v10h-13zM3.500 13l3.800-3.600 3 2.800 2.500-2.200 3.700 3.300M13 7.800h.01',
  doc: 'M5.500 3h6l3 3v11h-9zM11.500 3v3h3M8 10h4M8 13h4',
  table: 'M4 4.500h12v11H4zM4 8.200h12M4 11.800h12M9 4.500v11',
  retry: 'M15.500 10a5.500 5.500 0 1 1-1.700-4M14.500 3v3.200h-3.200',
  expand: 'M4.500 8V4.500H8M12 4.500h3.500V8M15.500 12v3.500H12M8 15.500H4.500V12',
  // A video and a sound, drawn with the same hand: a frame with its strip of holes; a speaker and its two waves.
  film: 'M3.500 5h13v10h-13zM3.500 7.600h13M3.500 12.400h13M6.200 5v2.600M9 5v2.600M11.800 5v2.600M6.200 12.400V15M9 12.400V15M11.800 12.400V15',
  sound: 'M4 8.200v3.600h2.700L10.300 15V5L6.700 8.200zM13 7.600a3.400 3.400 0 0 1 0 4.800M15.100 5.600a6.300 6.300 0 0 1 0 8.800',
  // Deleting is not closing: a bin, so it never looks like the sheet's own ×.
  trash: 'M4.500 6h11M8 6V4.500h4V6M6 6l.8 10h6.400l.8-10M8.700 8.800v4.700M11.300 8.800v4.700',
}

// Solid pen shapes keep their changing pressure at the smallest sizes. Interior gaps remain paper.
const BRUSH: Record<string, string> = {
  plus: 'M9.5 2.9Q10.3 2.4 10.8 3.5L10.7 9.2Q13.9 8.9 16.6 9.3Q17.6 9.6 16.9 10.4L10.7 10.9L10.5 16.7Q10 17.9 9.3 16.8L9.1 11L3.4 11.2Q2.2 10.8 3.2 9.8L9.1 9.3Z',
  up: 'M9.7 3.2Q10.2 2.4 11.2 3.6L16 8.8Q16.6 10.1 15.4 10L10.8 6.2L10.9 16.1Q10.4 17.9 9.2 16.9L9 6.6L5.2 10Q3.6 10.5 4.3 9Z',
  down: 'M3.7 7.1Q3.1 5.9 4.7 6.1L10.1 10.8L15.2 6.3Q16.6 5.5 16.2 7.2L10.6 13.3Q10.1 13.9 9.2 13.1Z',
  chevron: 'M6.4 3.7Q6.1 2.6 7.4 3.2L13.9 9Q14.9 9.9 13.8 10.8L7.1 16.8Q5.7 17.4 6.3 15.7L11.4 10.1Z',
  back: 'M13.5 3.7Q13.8 2.6 12.5 3.2L6 9Q5 9.9 6.1 10.8L12.8 16.8Q14.2 17.4 13.6 15.7L8.5 10.1Z',
  check: 'M2.8 10.4Q2.3 9.1 3.7 9.4L7.9 12.6Q12.1 7.7 16.2 4.5Q17.7 3.6 17.1 5L8.6 15.4Q8.1 16.1 7.3 15.3Z',
  close: 'M4.3 4.4Q4.6 3.5 5.6 4.1L10.2 8.6L14.7 4.4Q16.2 3.5 16 5.1L11.5 10.1L16.2 14.8Q16.7 16.2 15.3 16L10.1 11.5L5.5 16.2Q4.1 16.7 4.4 15L8.7 10Z',
  stop: 'M5.2 4.6Q10.1 4.1 15.2 4.8L15.7 5.5L15.3 15.3Q10.1 15.9 4.7 15.3L4.4 14.6L4.8 5.4Z',
  play: 'M6.1 3.8Q6 2.6 7.2 3.3L16.3 9.1Q17.6 10 16.2 10.9L7.2 16.4Q5.8 17.2 5.8 15.8Z',
  pause: 'M5.7 4.3Q6.8 3.7 8 4.3L7.7 15.7Q6.4 16.3 5.8 15.8ZM12 4.2Q13 3.7 14.1 4.4L13.7 15.8Q12.7 16.3 12.1 15.8Z',
  pages: 'M3.8 5.2Q9.4 4.6 16.4 5.1Q17 5.6 16.4 6L4.3 6.6Q3.3 6.4 3.8 5.2ZM3.6 9.8Q9.7 9.2 15.3 9.6Q16.6 10 15.5 10.8L4.2 11.3Q3.2 11.1 3.6 9.8ZM3.7 14.2L10.1 13.9Q11.6 14.3 10.4 15.1L4.2 15.8Q3.1 15.4 3.7 14.2Z',
}

export function Icon({ name, size = 20, className }: { name: keyof typeof PATHS | string; size?: number; className?: string }) {
  if (name === 'gear' || name === 'mic' || name === 'pencil') {
    return <InkStamp name={name === 'gear' ? 'gear' : name === 'mic' ? 'microphone' : 'nib'} size={size} className={className} />
  }
  const brush = BRUSH[name]
  return (
    <svg className={`faro-ink ${className ?? ''}`.trimEnd()} width={size} height={size} viewBox="0 0 20 20"
      fill={brush ? 'currentColor' : 'none'} stroke={brush ? 'none' : 'currentColor'} strokeWidth="1.65"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={brush ?? PATHS[name] ?? ''} />
    </svg>
  )
}
