import { useMemo } from 'react'
import { api } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { useLoad } from './acts.ts'
import { grantedRows, removal, type Check, type Routine, type Row } from './concedido.ts'
import { Line, Remove, Retry } from './parts.tsx'

/*
 * What she granted and still stands, as lines of «Reglas y rutinas»: what Faro does on a schedule and what it noted to
 * look at again. Each line is a sentence with its «Quitar»; it goes from the list once the server says it is no longer
 * there. What is shown, and in which words, is decided in concedido.ts.
 */

export interface Granted {
  rows: Row[]
  /** Some list could not be read. */
  failed: boolean
  /** Nothing to show (nor a failure to tell): with the rest of the section empty, the section does not appear. */
  empty: boolean
  reload: () => Promise<unknown>
}

/** Reads what was granted. The section calls it, because it must know whether there is anything before it is drawn. */
export function useGranted(): Granted {
  const routines = useLoad<Routine[]>('/api/tasks', ['task.updated'])
  const checks = useLoad<Check[]>('/api/checks', ['check.updated'])
  const rows = useMemo(() => grantedRows({ routines: routines.data, checks: checks.data }), [routines.data, checks.data])
  const failed = !!(routines.failed || checks.failed)
  const reload = () => Promise.all([routines.reload(), checks.reload()])
  return { rows, failed, empty: !rows.length && !failed, reload }
}

export function Concedido({ granted }: { granted: Granted }) {
  const watches = granted.rows.filter((row) => row.watch)
  // Read again afterwards: the line goes once the server no longer returns it.
  const remove = (row: Row) => api().del(removal(row)).finally(granted.reload)
  const line = (row: Row, label?: string) => (
    <Line key={`${row.kind}:${row.id}`} label={<span className="selectable">{row.line}</span>} detail={row.detail}>
      <Remove label={label} onRemove={() => remove(row)} />
    </Line>
  )
  return (
    <>
      {granted.rows.filter((row) => !row.watch).map((row) => line(row))}
      {watches.length > 0 && (
        <section className="aj-section" aria-label={t('concedido.vigilancias')}>
          <h3 className="aj-label">{t('concedido.vigilancias')}</h3>
          {watches.map((row) => line(row, t('concedido.detener')))}
        </section>
      )}
      {granted.failed ? <Retry onRetry={granted.reload}>{t('concedido.noPudeLeer')}</Retry> : null}
    </>
  )
}
