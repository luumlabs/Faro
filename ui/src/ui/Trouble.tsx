import { useLink } from '../api/link.ts'
import { platform } from '../api/platform.ts'
import type { HealthPart } from '../api/today.ts'
import { useAct } from '../ajustes/doing.ts'
import { MacGuide } from '../ajustes/Mac.tsx'
import { healthAct } from '../components/health.ts'
import { t } from '../i18n/index.ts'

/**
 * Something that is not working, with what fixes it beside it, done by Faro as far as it can: the Mac's permissions
 * open at their exact list (ajustes/Mac.tsx `MacGuide`), the private network starts its sign-in, and the rest leads
 * to the place in Ajustes where it is fixed. The sentences are the server's; only the hand is added here. On the
 * Bitácora and on top of Ajustes it also has «Ahora no» / «Quitar» (`onAside`): she saw it and it can wait, so it
 * stops being there for as long as it is that same failure.
 */
export function Trouble({ part: p, onAside, asideLabel }: { part: HealthPart; onAside?: () => void; asideLabel?: string }) {
  const act = healthAct(p.id, platform === 'desktop', !!window.faroDesktop?.tailnetLogin)
  const { busy, failed, run } = useAct()
  // «Ahora no» is told to the Mac: only on a link that is confirmed (api/link.ts).
  const live = useLink() === 'live'
  const inSettings = asideLabel !== undefined
  const rawDoes = act && act.kind !== 'mac' ? act : null
  const does = rawDoes && !(inSettings && rawDoes.kind === 'settings' && !rawDoes.level) ? rawDoes : null
  const plain = (
    <li>
      {/* With a button that does it, the sentence that told her where to go is not said. */}
      {!(inSettings && p.optionalSetup) && <b>{p.label}. </b>}{p.detail} {act ? null : <span>{p.fix}</span>}
      {(does || onAside) && (
        <div className="health-acts">
          {does && (
            <button
              type="button"
              className="btn primary health-do"
              disabled={busy}
              onClick={() => (does.kind === 'tailnet' ? void run(() => window.faroDesktop!.tailnetLogin!()) : window.dispatchEvent(new CustomEvent('faro:open-settings', { detail: { level: does.level } })))}
            >
              {t(does.kind === 'tailnet' ? 'ajustes.iniciarSesion' : inSettings ? 'ui.revisarAqui' : 'ui.abrirAjustes')}
            </button>
          )}
          {onAside && (
            <button type="button" className="link health-aside" disabled={!live} onClick={onAside}>
              {asideLabel ?? t('ui.ahoraNo')}
            </button>
          )}
        </div>
      )}
      {failed ? <span role="alert"> {failed}</span> : null}
    </li>
  )
  return act?.kind === 'mac' ? <MacGuide label={p.label} fallback={plain} onAside={onAside} asideLabel={asideLabel} /> : plain
}
