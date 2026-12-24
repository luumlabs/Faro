/*
 * The clock of this computer, where it is not the one Faro lives by: she is away with her phone (services/zone.ts), and
 * the Mac's own apps (Reminders, Mail, Notes) go on giving and taking every hour as this Mac's clock shows it. A
 * reminder for nine in the morning in Madrid is one for three in New York to them.
 */

let own: string | undefined

/** services/zone.ts says it: this computer's zone while Faro lives by another; nothing while they are the same. */
export const setMacZone = (zone: string | undefined) => void (own = zone)
export const macZone = () => own

/** How far from UTC a clock of that zone is at that moment, in ms. */
export const offset = (zone: string, at: Date): number =>
  Date.parse(`${new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'medium' }).format(at).replace(' ', 'T')}Z`) - Math.floor(at.getTime() / 1000) * 1000

/** What this Mac's clock shows at that moment: year, month, day, hours and minutes. */
export function onMacClock(at: Date): [number, number, number, number, number] {
  if (!own) return [at.getFullYear(), at.getMonth() + 1, at.getDate(), at.getHours(), at.getMinutes()]
  const d = new Date(at.getTime() + offset(own, at))
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()]
}

/** The moment at which this Mac's clock shows «2026-12-24T09:00:00». */
export function fromMacClock(shown: string): Date {
  if (!own) return new Date(shown)
  const utc = Date.parse(`${shown}Z`)
  if (Number.isNaN(utc)) return new Date(utc)
  // Asked twice: the first answer is of a moment some hours away, and the clock may change in between.
  const near = utc - offset(own, new Date(utc))
  return new Date(utc - offset(own, new Date(near)))
}
