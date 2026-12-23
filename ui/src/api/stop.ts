import { api, getState, RELOAD_WAITS, setState, type State } from './store.ts'

/*
 * «Detener»: the turn a conversation is at, and nothing else. On screen it is stopping from the moment she asks, and
 * the Mac is told until it hears it or that turn is over. The turn after it is another one: a late try never stops it.
 */

/** With no answer by then it is told again: stopping it twice is stopping it once. */
const TRY_MS = 6000

const turnOf = (s: State, id: string) => s.runStarts[id] ?? 0

/** The turn it is at is one she stopped. */
export const isStopping = (s: State, id: string | undefined): boolean => !!id && id in s.running && s.stopped[id] === turnOf(s, id)

/** Throws when the Mac could not be told and that turn goes on. */
export async function stopTurn(id: string): Promise<void> {
  const mark = (turn?: number) => setState((s) => ({ stopped: { ...s.stopped, [id]: turn } }))
  mark(turnOf(getState(), id))
  let why: unknown
  for (const wait of [0, ...RELOAD_WAITS]) {
    if (wait) await new Promise((r) => setTimeout(r, wait))
    if (wait && !isStopping(getState(), id)) return
    try {
      return void (await api().post(`/api/conversations/${id}/stop`, {}, AbortSignal.timeout(TRY_MS)))
    } catch (e) {
      why = e
    }
  }
  if (!isStopping(getState(), id)) return
  mark()
  throw why
}
