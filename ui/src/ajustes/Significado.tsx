import { useEffect, useState } from 'react'
import { platform } from '../api/platform.ts'
import { api, useStore } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { saveSetting } from './acts.ts'
import { meaningAbout, meaningLabel, meaningLine, meaningPatch, type LocalMeaning } from './significado.ts'
import { Fail, Faint, Line, Remove, Section, Switch, Word } from './parts.tsx'

/*
 * «Buscar por significado en esta Mac» in Ajustes › Modelo de IA: one line with the one thing there is to do now (turn
 * it on, cancel while it comes down, try again, turn it off, remove the model) and, under it, the sentence that says
 * what it is, what it takes and when it is used. On the iPhone or iPad the same line speaks of «tu Mac». What is shown
 * in each case is decided in significado.ts.
 */

/**
 * How it stands. Read when the page opens, and kept by what the server announces: `embeddings.local` carries it whole
 * (the percentage moves without asking again); a change of settings is read again (on, off, which embedder is in use).
 */
function useLocalMeaning() {
  const epoch = useStore((s) => s.connectionEpoch)
  const settings = useStore((s) => s.settings)
  const [status, set] = useState<LocalMeaning | null>()
  const read = () => api().get<LocalMeaning>('/api/embeddings/local').catch(() => null)
  useEffect(() => {
    let alive = true
    void read().then((s) => alive && set(s))
    const off = api().on((e: { type?: string; status?: LocalMeaning }) => {
      if (e?.type === 'embeddings.local' && e.status) set(e.status)
    })
    return () => {
      alive = false
      off()
    }
  }, [epoch, settings])
  return { status, set, read }
}

export function Significado() {
  const { status, set, read } = useLocalMeaning()
  const host = useStore((s) => s.host)
  const line = meaningLine(status)
  if (!line) return null
  const label = meaningLabel(platform === 'desktop', host)
  // What the line shows is how it stands, not the setting: the choice holds until that has been read.
  const choose = async (on: boolean) => {
    await saveSetting(meaningPatch(on))
    set(await read())
  }
  return (
    <Section label={t('ajustes.memoria')}>
      <Line label={label}>
        {line.state === 'unsupported' ? (
          <span className="aj-state">{t('ajustes.significadoNoDisponible')}</span>
        ) : line.state === 'downloading' ? (
          <>
            <span className="aj-state">{line.progress}</span>
            <Word onClick={() => choose(false)}>{t('ajustes.cancelar')}</Word>
          </>
        ) : line.state === 'checking' ? (
          <span className="aj-state">{t('ajustes.comprobando')}</span>
        ) : line.state === 'failed' ? (
          <>
            <Word onClick={() => choose(true)}>{t('ajustes.reintentar')}</Word>
            <Switch label={label} on onChange={choose} />
          </>
        ) : line.state === 'ready' ? (
          <>
            {line.inUse ? <span className="aj-state on">{t('ajustes.enUso')}</span> : null}
            <Switch label={label} on onChange={choose} />
          </>
        ) : line.state === 'off' ? (
          <>
            {line.installed ? <Remove onRemove={async () => set(await api().del<LocalMeaning>('/api/embeddings/local'))} /> : null}
            <Switch label={label} on={false} onChange={choose} />
          </>
        ) : null}
      </Line>
      {status ? <Faint>{line.state === 'unsupported' ? t(host === 'server' ? 'ajustes.tuBaseNoPuedeFaltaAppleSilicon' : 'ajustes.significadoNoAqui') : meaningAbout(status.bytes, host)}</Faint> : null}
      <Fail>{line.state === 'failed' ? status?.error : undefined}</Fail>
    </Section>
  )
}
