import { InkStamp } from './InkStamp.tsx'
import { Beacon } from './Lighthouse.tsx'
import { MARK_BOX } from '../../../shared/faro-mark.ts'
import './art.css'

/**
 * Ink illustrations for the two destinations in the app. Faro's is its mark: the lantern breathes, and while Faro
 * works (`working`) it throws its two beams, so the bar says it with the light itself.
 */
export type PlaceName = 'bitacora' | 'faro'

const SIZE = 24

export function PlaceArt({ place, working = false }: { place: PlaceName; working?: boolean }) {
  if (place === 'faro') return (
    <svg className="place-art place-beacon" viewBox={MARK_BOX} width={SIZE} height={SIZE} aria-hidden="true"><Beacon animated working={working} /></svg>
  )
  return <InkStamp name="book" size={SIZE} className="place-art" />
}
