/*
 * How long one try of sending something of hers to the Mac may take: her message (api/store.ts), or a picture that
 * leaves ahead of it (api/ahead.ts).
 */

const SEND_TIMEOUT_MS = 20_000
/** A slow link's pace (a relayed path on cellular): what her pictures and documents add to that wait. */
const SLOW_LINK_BYTES_PER_S = 25_000
/** The Mac gives a whole request five minutes (server/src/main.ts `requestTimeout`): waiting longer here is no use. */
const SEND_MAX_MS = 300_000

/** How long one try of sending her message may take: 20 s, and what its pictures and documents take on a slow link. */
export function sendLimit(body: Record<string, unknown>): number {
  let bytes = typeof body.text === 'string' ? body.text.length : 0
  for (const part of [body.images, body.files]) {
    if (!Array.isArray(part)) continue
    for (const x of part) if (typeof x?.data === 'string') bytes += x.data.length
  }
  return Math.min(SEND_MAX_MS, SEND_TIMEOUT_MS + Math.ceil((bytes / SLOW_LINK_BYTES_PER_S) * 1000))
}
