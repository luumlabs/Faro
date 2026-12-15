/** Store the disposition separately from the model's text. Prefixes are only
 * for legacy records and callers that did not yet provide a disposition. */
export type TaskOutcome = 'completed' | 'failed' | 'retrying' | 'uncertain' | 'stopped' | 'incomplete'

export function taskOutcome(result: string): TaskOutcome {
  if (result.startsWith('Se interrumpió:')) return 'uncertain'
  if (result.startsWith('Falló: Detenido por tu persona')) return 'stopped'
  return result.startsWith('Falló:') ? 'failed' : 'completed'
}

export const outcomeWords: Record<TaskOutcome, string> = {
  completed: 'hecha', failed: 'fallida', retrying: 'pendiente de reintento',
  uncertain: 'resultado por verificar', stopped: 'detenida', incomplete: 'incompleta',
}

/** Network failure before a routine's first step. Delays are persisted with
 * the job, so a reboot cannot reset its attempts or bypass its next due time. */
export function retryDelay(attempt: number): number | undefined {
  return [60_000, 5 * 60_000, 15 * 60_000][attempt]
}

export function connectionFailure(e: unknown): boolean {
  if (!(e instanceof Error)) return false
  const code = (e.cause as {code?: string} | undefined)?.code
  return e.message === 'fetch failed' || (typeof code === 'string' &&
    ['ECONNREFUSED','ETIMEDOUT','ECONNRESET','EAI_AGAIN','ENETUNREACH'].includes(code))
}
