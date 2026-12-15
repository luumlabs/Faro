import type { SessionChoice, SessionOffer } from '../../../shared/session-offer.ts'
import { t } from '../i18n/index.ts'

export function SessionSuggestion({ offer, busy, choose }: {
  offer: SessionOffer
  busy: boolean
  choose: (choice: SessionChoice) => void
}) {
  const { suggested, existing, title } = offer
  const question = suggested === 'main' ? t('chat.volverFaroTema', { title })
    : suggested === 'existing' && existing ? title.trim().toLowerCase() === existing.title.trim().toLowerCase()
      ? t('chat.seguirEn', { title: existing.title })
      : t('chat.seguirTemaEn', { topic: title, title: existing.title })
    : t('chat.otroTema', { title })
  return (
    <section className="session-suggestion" aria-label={question} aria-busy={busy}>
      <p role="status">{question}
        {Number.isSafeInteger(offer.turns) && offer.turns > 0 &&
          <small>{t('chat.temaTurnos', { n: offer.turns })}</small>}
      </p>
      <div>
        <button type="button" disabled={busy} onClick={() => choose(suggested)}>
          {suggested === 'new' ? t('chat.crearEIr') : t('chat.siIr')}
        </button>
        {suggested !== 'new' && <button type="button" disabled={busy} onClick={() => choose('new')}>{t('chat.otraNueva')}</button>}
        {offer.main && suggested !== 'main' && <button type="button" disabled={busy} onClick={() => choose('main')}>Faro</button>}
        <button type="button" disabled={busy} onClick={() => choose('stay')}>{t('chat.dejarAqui')}</button>
      </div>
    </section>
  )
}
