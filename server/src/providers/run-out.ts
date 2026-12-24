import { runsOut } from './types.ts'

/*
 * The providers that said there is no more for now: her plan's limit was reached, or no credit is left. Faro's own work
 * leaves their models alone meanwhile (services/round.ts). Kept in memory until a call goes through, her key or her
 * session changes, or the time it gave has passed (an hour, when it gave none).
 */

const HOUR = 3_600_000
const until = new Map<string, number>()

/** What a failed call says of it; most failures say nothing. */
export function noteRunOut(providerId: string, error: unknown): void {
  if (runsOut(error) !== 'out') return
  const back = Number((error as { back?: number }).back)
  until.set(providerId, back > Date.now() ? back : Date.now() + HOUR)
}

/** It answered, or it is being asked with another key: nothing is known against it. */
export const answersAgain = (providerId: string): void => void until.delete(providerId)

export const hasRunOut = (providerId: string, at = Date.now()): boolean => (until.get(providerId) ?? 0) > at
