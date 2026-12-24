import { useEffect, useState } from 'react'
import { platform } from '../api/platform.ts'
import { api, useStore } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { saveSetting } from './acts.ts'
import { dictationAbout, dictationLabel, dictationLine, dictationPatch, dictationSize, type LocalDictation } from './dictado.ts'
import { Fail, Faint, Line, Remove, Switch, Word } from './parts.tsx'
import { Icon } from '../ui/Icon.tsx'

/*
 * «Dictado en esta Mac» in Ajustes › Cómo trabajo: one line with the one thing there is to do now (install the
 * model, cancel while it comes down, switch it on or off, remove it) and, under it, the sentence that says what it
 * is and what it understands. On the iPhone or iPad the same line speaks of «tu Mac»: the audio is transcribed
 * there. What is shown in each case is decided in dictado.ts.
 */

export interface Dictation {
  /** undefined while it is being read; null when it could not be. */
  status: LocalDictation | null | undefined
  set: (status: LocalDictation) => void
}

/**
 * How dictation on the Mac stands. Read when Ajustes opens, so the line is whole by the time its page is drawn, and
 * kept by what the server announces: `voice.local` carries it whole, and the percentage moves without asking again.
 */
export function useLocalDictation(): Dictation {
  const epoch = useStore((s) => s.connectionEpoch)
  const [status, set] = useState<LocalDictation | null>()
  useEffect(() => {
    let alive = true
    api()
      .get<LocalDictation>('/api/voice/local')
      .then((s) => alive && set(s))
      .catch(() => alive && set(null))
    const off = api().on((e: { type?: string; status?: LocalDictation }) => {
      if (e?.type === 'voice.local' && e.status) set(e.status)
    })
    return () => {
      alive = false
      off()
    }
  }, [epoch])
  return { status, set }
}

/** The sentence goes under the line, at full width: what is at the line's side changes, and nothing below it moves. */
export function Dictado({ dictation }: { dictation: Dictation }) {
  const settings = useStore((s) => s.settings as Record<string, unknown> | undefined)
  const host = useStore((s) => s.host)
  const { status } = dictation
  const line = dictationLine(status, settings, host)
  if (!line) return null
  const label = dictationLabel(platform === 'desktop', host)
  const ask = async (request: Promise<LocalDictation>) => dictation.set(await request)
  return (
    <>
      <Line label={label}>
        {line.state === 'absent' ? (
          <Word onClick={() => ask(api().post<LocalDictation>('/api/voice/local/install'))}>
            {t('concedido.instalar')} · {dictationSize(status?.bytes)}
          </Word>
        ) : line.state === 'installing' ? (
          <>
            <span className="aj-state">{line.progress}</span>
            <Word onClick={() => ask(api().post<LocalDictation>('/api/voice/local/cancel'))}>{t('ajustes.cancelar')}</Word>
          </>
        ) : line.state === 'installed' ? (
          <>
            <Switch label={label} on={line.on} onChange={(on) => saveSetting(dictationPatch(on, host))} />
            <Remove onRemove={() => ask(api().del<LocalDictation>('/api/voice/local'))} />
          </>
        ) : null}
      </Line>
      <details className="aj-explain">
        <summary>
          {t('ajustes.masDictado')}
          <Icon name="chevron" size={12} className="chev" />
        </summary>
        {status && <Faint>{dictationAbout(status, host)}</Faint>}
      </details>
      <Fail>{status?.error}</Fail>
    </>
  )
}
