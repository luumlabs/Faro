import type { ReactNode } from 'react'
import { CoastFilm } from '../art/CoastFilm.tsx'
import { t } from '../i18n/index.ts'

/** Mientras llega al servidor, o cuando no llega: el faro, una frase y, si hace falta, cómo seguir. */
export function Waiting({ line, onRetry, children }: { line: string; onRetry?: () => void; children?: ReactNode }) {
  return (
    <div className="waiting">
      <div className="waiting-in">
        <div className="waiting-shore" aria-hidden="true">
          <CoastFilm lit={!onRetry} />
        </div>
        <p role="status" className="waiting-line">{line}</p>
        {onRetry && (
          <button type="button" className="btn" onClick={onRetry}>
            {t('ui.reintentar')}
          </button>
        )}
        {children}
      </div>
    </div>
  )
}
