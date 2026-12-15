import { InkStamp, type StampName } from './InkStamp.tsx'
import { Beacon } from './Lighthouse.tsx'
import { MARK_BOX } from '../../../shared/faro-mark.ts'
import './art.css'

const stamps = {
  salud: 'bell', tu: 'profile', reglas: 'routine', modelo: 'spark', conexiones: 'links',
  iphone: 'phone', cofre: 'key', mac: 'display', datos: 'archive',
} satisfies Record<string, StampName>
export type SettingName = keyof typeof stamps | 'trabajo'

/** The same ink as the navigation. The lighthouse keeps Faro's painted lantern at rest. */
export function SettingArt({ name, size = 30 }: { name: SettingName; size?: number }) {
  if (name === 'trabajo') return (
    <svg className="setting-art" viewBox={MARK_BOX} width={size} height={size} focusable="false" aria-hidden="true">
      <Beacon />
    </svg>
  )
  return <InkStamp name={stamps[name]} size={size} className="setting-art" />
}
