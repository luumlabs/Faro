/** The language of the demo: `npm run demo -- es`, what whoever starts it says, or this computer's own. */
const told = process.env.FARO_DEMO_LANG ?? process.argv.slice(2).find((word) => word === 'en' || word === 'es')
export const lang: 'en' | 'es' = (told ?? Intl.DateTimeFormat().resolvedOptions().locale).startsWith('es') ? 'es' : 'en'
export const region = lang === 'es' ? 'es-ES' : 'en-US'
export const L = <T>(en: T, es: T): T => (lang === 'es' ? es : en)

// The week is told around the day it is opened: the flight always leaves tomorrow.

/** So many days from now, at that time. */
export function on(days: number, hour = 12, minute = 0): Date {
  const day = new Date()
  day.setDate(day.getDate() + days)
  day.setHours(hour, minute, 0, 0)
  return day
}
export const ago = (hours: number): Date => new Date(Date.now() - hours * 3_600_000)
/** Today at that time or, when it has not come yet, a moment ago. */
export const earlier = (hour: number, minute: number): Date => new Date(Math.min(on(0, hour, minute).getTime(), ago(0.1).getTime()))
/** «Thursday», «jueves»; `alone`, as it begins a line. */
export function weekday(days: number, alone = false): string {
  const name = new Intl.DateTimeFormat(region, { weekday: 'long' }).format(on(days))
  return alone ? name[0]!.toUpperCase() + name.slice(1) : name
}
