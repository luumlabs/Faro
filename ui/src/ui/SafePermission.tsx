import { useEffect, useState } from 'react'
import { ControlArt } from '../art/ControlArt.tsx'
import { decideApproval } from '../api/approvals.ts'
import { isBackground } from '../api/asks.ts'
import { ownWords } from '../api/failed.ts'
import { useLink } from '../api/link.ts'
import { goTo } from '../api/notifications.ts'
import { refreshState, type Approval } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icon.tsx'
import { PermissionCard } from './PermissionCard.tsx'
import { Safe } from './Safe.tsx'

/**
 * A permission card whose drawing broke falls back to its title and a «No» that still answers, so one request with
 * an unexpected shape never takes the rest of the app down with it (and she can always decline it).
 */
function Request({ approval, keys }: { approval: Approval; keys: boolean }) {
  // That «No» travels to the Mac like the card's own: only on a link that is confirmed (api/link.ts).
  const live = useLink() === 'live'
  const [problem, setProblem] = useState('')
  const deny = () => {
    if (!live) return
    setProblem('')
    // Whether it arrived or not, the Mac says what still waits for her.
    void decideApproval(approval, 'deny')
      .catch((e: unknown) => setProblem(ownWords(e, 'chat.noPudeResponder')))
      .then(() => refreshState())
      .catch(() => undefined)
  }
  return (
    <Safe
      reset={approval}
      fallback={
        <article className="permit" role="group" aria-label={approval.title}>
          <p className="permit-question selectable">{String(approval.title ?? '')}</p>
          <div className="permit-answers">
            <button type="button" className="btn" disabled={!live} onClick={deny}>
              {t('approvalCard.ahoraNo')}
            </button>
          </div>
          {problem && <p className="ask-error" role="alert">{problem}</p>}
        </article>
      }
    >
      <PermissionCard approval={approval} keys={keys} />
    </Safe>
  )
}

/** How long what was just answered takes to fold away (styles/permit.css `permit-folds`). */
const FOLDS_MS = 620

/** What she just answered, for as long as it folds away: it goes, it does not vanish with a jump of the whole page. */
function useFolding(asked: Approval | undefined): Approval | undefined {
  const [last, setLast] = useState(asked)
  useEffect(() => {
    if (asked) return setLast(asked)
    const timer = setTimeout(() => setLast(undefined), FOLDS_MS)
    return () => clearTimeout(timer)
  }, [asked])
  return asked ? undefined : last
}

/** Only the visible request owns a form. All IDs still work as notification destinations. */
export function SafePermission({ approvals, keyed, inChat = false }: {
  approvals: readonly Approval[]
  keyed?: string
  inChat?: boolean
}) {
  const [selected, select] = useState<string>()
  const ordered = [...approvals].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const index = Math.max(0, ordered.findIndex((a) => a.id === selected))
  const asked = ordered[index]
  const folding = useFolding(asked)
  const active = asked ?? folding
  if (!active) return null
  const count = ordered.length
  const title = t('ui.permisosBitacora', { n: count })
  return (
    <div className={inChat ? 'row needs-card permit-stack' : 'needs-card permit-stack'} data-needs={asked && `apr:${active.id}`} data-folds={folding && ''} inert={!!folding} tabIndex={-1}>
      {count > 1 && (
        <div className="permit-nav">
          {ordered.map((a) => a.id === active.id ? null : (
            <span key={a.id} className="permit-anchor" data-needs={`apr:${a.id}`} tabIndex={-1} onFocus={() => select(a.id)} />
          ))}
          <button type="button" aria-label={t('chat.anterior')} disabled={!index} onClick={() => select(ordered[index - 1]!.id)}>
            <ControlArt name="prev" />
          </button>
          <label>
            <span aria-live="polite">{t('ui.permisoDe', { index: index + 1, count })}</span>
            <select aria-label={title} value={active.id} onChange={(event) => select(event.target.value)}>
              {ordered.map((a, i) => <option key={a.id} value={a.id}>{i + 1}. {a.title}</option>)}
            </select>
          </label>
          <button type="button" aria-label={t('chat.siguiente')} disabled={index + 1 === count} onClick={() => select(ordered[index + 1]!.id)}>
            <ControlArt name="next" />
          </button>
        </div>
      )}
      <Request key={active.id} approval={active} keys={active.id === keyed} />
      {/* Away from its conversation, the way to where it was asked; one of Faro's own passes has no page to open. */}
      {!inChat && active.conversationId && !isBackground(active.conversationId) && (
        <button type="button" className="permit-from" onClick={() => goTo({ approvalId: active.id, target: { kind: 'conversation', agentId: active.agentId, conversationId: active.conversationId! } })}>
          {t('approvalCard.verConversacion')}
          <Icon name="chevron" size={11} className="chev" />
        </button>
      )}
    </div>
  )
}
