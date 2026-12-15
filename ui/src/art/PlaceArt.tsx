import { InkStamp } from './InkStamp.tsx'
import { Beacon } from './Lighthouse.tsx'
import { MARK_BOX } from '../../../shared/faro-mark.ts'
import './art.css'

/**
 * Ink illustrations for the two destinations in the app. Faro's is its mark: the lantern breathes, and while Faro
 * works (`working`) it throws its two beams, so the bar says it with the light itself.
 */
export type PlaceName = 'bitacora' | 'faro'

export function PlaceArt({ place, size = 34, working = false }: { place: PlaceName; size?: number; working?: boolean }) {
  if (place === 'faro') return (
    <svg className="place-art place-beacon" viewBox={MARK_BOX} width={size} height={size} aria-hidden="true"><Beacon animated working={working} /></svg>
  )
  return <InkStamp name="book" size={size} className="place-art" />
}
