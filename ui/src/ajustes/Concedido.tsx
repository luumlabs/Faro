import { useMemo } from 'react'
import { api } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { useAct, useLoad } from './acts.ts'
import { grantedRows, removal, type Check, type Routine, type Row } from './concedido.ts'
import { Fail, Line, Remove, Word } from './parts.tsx'

/*
 * Lo que ella concedió y sigue en pie, como más líneas de «Cómo lo quieres»: lo que Faro hace con horario y lo que se
 * apuntó para volver a mirar. Cada línea es una frase con su «Quitar»; se va de la lista cuando el servidor dice que ya
 * no está. Qué se enseña y con qué palabras se decide en concedido.ts.
 */

export interface Granted {
  rows: Row[]
  /** Alguna lista no se pudo leer. */
  failed: boolean
  /** Nada que enseñar (ni un fallo que decir): con el resto de la sección vacío, la sección no aparece. */
  empty: boolean
  reload: () => void
}

/** Lee lo concedido. Se llama desde la sección, que necesita saber si hay algo antes de dibujarse. */
export function useGranted(): Granted {
  const routines = useLoad<Routine[]>('/api/tasks', ['task.updated'])
  const checks = useLoad<Check[]>('/api/checks', ['check.updated'])
  const rows = useMemo(() => grantedRows({ routines: routines.data, checks: checks.data }), [routines.data, checks.data])
  const failed = !!(routines.failed || checks.failed)
  const reload = () => {
    routines.reload()
    checks.reload()
  }
  return { rows, failed, empty: !rows.length && !failed, reload }
}

export function Concedido({ granted }: { granted: Granted }) {
  const { busy, failed, run } = useAct()
  const watches = granted.rows.filter((row) => row.watch)
  // Se relee después: la línea se va cuando el servidor ya no la devuelve.
  const remove = (row: Row) => void run(() => api().del(removal(row))).then(granted.reload)
  const line = (row: Row, label?: string) => (
    <Line key={`${row.kind}:${row.id}`} label={<span className="selectable">{row.line}</span>} detail={row.detail}>
      <Remove label={label} busy={busy} onRemove={() => remove(row)} />
    </Line>
  )
  return (
    <>
      {watches.length > 0 && (
        <section aria-label={t('concedido.vigilancias')}>
          <h3 className="aj-watch-heading">{t('concedido.vigilancias')}</h3>
          {watches.map((row) => line(row, t('concedido.detener')))}
        </section>
      )}
      {granted.rows.filter((row) => !row.watch).map((row) => line(row))}
      {granted.failed ? (
        <Line label={<span className="aj-state">{t('concedido.noPudeLeer')}</span>}>
          <Word onClick={granted.reload}>{t('concedido.reintentar')}</Word>
        </Line>
      ) : null}
      <Fail>{failed}</Fail>
    </>
  )
}
