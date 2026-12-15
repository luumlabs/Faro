import { ControlArt } from '../../art/ControlArt.tsx'
import { t } from '../../i18n/index.ts'
import { openFromButton } from './Large.tsx'

/* Chart actions stay available beside the title on every input device. */
export function Controls({ numbers, onLarge, onClose }: { numbers?: { open: boolean; id?: string; plotId: string; onChange: (open: boolean) => void }; onLarge?: () => void; onClose?: () => void }) {
  if (!numbers && !onLarge && !onClose) return null
  // Seen large (where there is a way out) they are drawn at 24 points, like the deck's: the corner of a whole window is far.
  const size = onClose ? 'ex-24' : undefined
  return (
    <span className="pl-controls">
      {numbers && (
        <span className="pl-view-switch" role="group" aria-label={t('visual.vistaGrafico')}>
          <button type="button" className="pl-ctl" aria-pressed={!numbers.open} aria-controls={numbers.plotId} onClick={() => numbers.onChange(false)}>
            {t('visual.grafico')}
          </button>
          <button type="button" className="pl-ctl" aria-pressed={numbers.open} aria-controls={numbers.id} onClick={() => numbers.onChange(true)}>
            {t('visual.datos')}
          </button>
        </span>
      )}
      {onLarge && (
        <button type="button" className="pl-ctl" aria-haspopup="dialog" aria-label={t('visual.ampliarGrafica')} title={t('visual.ampliarGrafica')} onClick={openFromButton(onLarge)}>
          <ControlArt name="large" />
          <span>{t('visual.ampliar')}</span>
        </button>
      )}
      {onClose && (
        // Seen large: the only way out besides Esc, and where the focus goes when it opens.
        <button type="button" className="pl-ctl pl-large-close" aria-label={t('chat.cerrar')} title={t('chat.cerrar')} onClick={onClose}>
          <ControlArt name="close" className={size} />
        </button>
      )}
    </span>
  )
}
