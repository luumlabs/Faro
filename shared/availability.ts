/** Shared preferences for the Mac and every paired device; observations are transient. */
export type KeepAwakeMode = 'working' | 'always'
export const AVAILABILITY_TTL_MS = 30_000
export const keepAwakeMode = (value: unknown): KeepAwakeMode => value === 'always' ? 'always' : 'working'

export interface AvailabilityReport {
  mode: KeepAwakeMode
  holding: boolean
  suspended: boolean
  onBattery: boolean | null
  error: boolean
  /** Missing on older desktop versions. Never infer these from a saved preference. */
  keepDisplayAwake?: boolean
  displayHolding?: boolean
  locked?: boolean | null
}

export interface AvailabilityStatus {
  mode: KeepAwakeMode
  keepDisplayAwake?: boolean
  observation: (AvailabilityReport & { observedAt: string; ageMs: number }) | null
  ttlMs: number
}
