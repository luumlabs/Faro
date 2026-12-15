import { useLinkWays } from '../api/link.ts'
import { platform } from '../api/platform.ts'
import { t } from '../i18n/index.ts'

/** On the iPhone, a way out of a Mac that cannot be reached: the pairing screen, for another Mac (or this one again). */
export function OtherMac({ onLeave, className = 'btn quiet' }: { onLeave: () => void; className?: string }) {
  return platform === 'mobile' ? (
    <button type="button" className={className} onClick={onLeave}>
      {t('ui.unirConOtraMac')}
    </button>
  ) : null
}

/**
 * The way out of a base that does not answer, beside the line that says so (the composer's, the Bitácora's): a new
 * try, or another base. Only where App.tsx gives them (api/link.ts LinkContext); drawn alone, nothing.
 */
export function AwayActions({ className, word }: { className?: string; word: string }) {
  const { retry, leave } = useLinkWays()
  if (!retry && !(leave && platform === 'mobile')) return null
  return (
    <span className={className}>
      {retry && (
        <button type="button" className={word} onClick={retry}>
          {t('ui.reintentar')}
        </button>
      )}
      {leave && <OtherMac onLeave={leave} className={word} />}
    </span>
  )
}
