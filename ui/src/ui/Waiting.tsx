import { useEffect, useState, type ReactNode } from 'react'
import { platform } from '../api/platform.ts'
import { CoastFilm } from '../art/CoastFilm.tsx'
import { t } from '../i18n/index.ts'

interface Wait {
  line: string
  /** La base ha contestado: la linterna se enciende. */
  lit?: boolean
  onRetry?: () => void
  children?: ReactNode
}

/** Mientras llega al servidor, o cuando no llega: el faro, una frase y, si hace falta, cómo seguir. `leaving`: se va. */
export function Waiting({ line, lit = false, leaving = false, onRetry, children }: Wait & { leaving?: boolean }) {
  return (
    <div className="waiting" data-leaving={leaving || undefined} inert={leaving}>
      {platform === 'desktop' && <div className="waiting-drag" />}
      <div className="waiting-in">
        <div className="waiting-shore" aria-hidden="true">
          <CoastFilm lit={lit} />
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

/** How long the drawing takes to fade over the app (styles/bitacora.css `waiting-leave`). */
const LEAVE_MS = 600
/** How often a Mac that is still waiting asks whether its server is going through its data, minutes after some updates. */
const ASK_MS = 4000

/** The wait that every start begins with: once the app is there (`over`), the drawing fades over it, its lantern lit. */
export function Lighting({ over, line, ...wait }: Wait & { over: boolean }) {
  const [gone, setGone] = useState(over)
  const [atItsData, setAtItsData] = useState(false)
  useEffect(() => {
    if (over) {
      const timer = setTimeout(() => setGone(true), LEAVE_MS)
      return () => clearTimeout(timer)
    }
    setGone(false)
    setAtItsData(false)
    const timer = setInterval(() => void window.faroDesktop?.atItsData?.().then(setAtItsData, () => undefined), ASK_MS)
    return () => clearInterval(timer)
  }, [over])
  if (over && gone) return null
  return <Waiting {...wait} line={atItsData ? t('ui.preparoTusDatos') : line} leaving={over} />
}
