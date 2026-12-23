import { ControlArt } from '../../art/ControlArt.tsx'
import { t } from '../../i18n/index.ts'
import { openFromButton } from './Large.tsx'

/**
 * What a chart lets her do besides reading it, as two small drawings at the end of its title: its numbers (pressed, the
 * chart is its numbers; again, the drawing is back) and seeing it large. Large, the cross that puts it away.
 */
export function Controls({ numbers, onLarge, onClose }: { numbers?: { open: boolean; id?: string; plotId: string; onChange: (open: boolean) => void }; onLarge?: () => void; onClose?: () => void }) {
  if (!numbers && !onLarge && !onClose) return null
  // Seen large (where there is a way out) they are drawn at 24 points, like the deck's: the corner of a whole window is far.
  const size = onClose ? 'ex-24' : undefined
  const shows = t(numbers?.open ? 'visual.verGrafica' : 'visual.verDatos')
  return (
    <span className="pl-controls">
      {numbers && (
        <button type="button" className="pl-ctl" aria-pressed={numbers.open} aria-controls={numbers.open ? numbers.plotId : numbers.id} aria-label={t('visual.verDatos')} title={shows} onClick={() => numbers.onChange(!numbers.open)}>
          <ControlArt name="numbers" className={size} />
        </button>
      )}
      {onLarge && (
        <button type="button" className="pl-ctl" aria-haspopup="dialog" aria-label={t('visual.ampliarGrafica')} title={t('visual.ampliarGrafica')} onClick={openFromButton(onLarge)}>
          <ControlArt name="large" />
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
