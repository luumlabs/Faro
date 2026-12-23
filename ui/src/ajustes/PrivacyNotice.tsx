import { useId, useRef } from 'react'
import { t } from '../i18n/index.ts'
import '../styles/privacy.css'

/** Available before pairing too. No account, network, or running base required. */
export function PrivacyNotice() {
  const title = useId()
  const sheet = useRef<HTMLDialogElement>(null)
  return <>
    <button type="button" className="link" aria-haspopup="dialog" onClick={() => {
      sheet.current?.showModal()
      sheet.current?.scrollTo(0, 0)
    }}>{t('ajustes.privacidadFaro')}</button>
    <dialog ref={sheet} className="over-page privacy-sheet" aria-labelledby={title}
      onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation() }}>
      <header>
        <h2 id={title}>{t('ajustes.privacidadFaro')}</h2>
        <button type="button" className="link" onClick={() => sheet.current?.close()}>{t('ajustes.cerrar')}</button>
      </header>
      <section>
        <h3>{t('ajustes.privacidadBase')}</h3>
        <p>{t('ajustes.privacidadBaseTexto')}</p>
        <h3>{t('ajustes.privacidadModelos')}</h3>
        <p>{t('ajustes.privacidadModelosTexto')}</p>
        <h3>{t('ajustes.privacidadRed')}</h3>
        <p>{t('ajustes.privacidadRedTexto')}</p>
        <h3>{t('ajustes.privacidadAvisos')}</h3>
        <p>{t('ajustes.privacidadAvisosTexto')}</p>
        <h3>{t('ajustes.privacidadControl')}</h3>
        <p>{t('ajustes.privacidadControlTexto')}</p>
      </section>
    </dialog>
  </>
}
