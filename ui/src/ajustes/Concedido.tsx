import { useMemo } from 'react'
import { api } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { useLoad } from './acts.ts'
import { grantedRows, removal, type Check, type Routine, type Row } from './concedido.ts'
import { Line, Remove, Retry } from './parts.tsx'

/*
 * Lo que ella concedió y sigue en pie, como líneas de «Reglas y rutinas»: lo que Faro hace con horario y lo que se
 * apuntó para volver a mirar. Cada línea es una frase con su «Quitar»; se va de la lista cuando el servidor dice que ya
 * no está. Qué se enseña y con qué palabras se decide en concedido.ts.
 */

export interface Granted {
  rows: Row[]
  /** Alguna lista no se pudo leer. */
  failed: boolean
  /** Nada que enseñar (ni un fallo que decir): con el resto de la sección vacío, la sección no aparece. */
  empty: boolean
  reload: () => Promise<unknown>
}

/** Lee lo concedido. Se llama desde la sección, que necesita saber si hay algo antes de dibujarse. */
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
  // Se relee después: la línea se va cuando el servidor ya no la devuelve.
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
