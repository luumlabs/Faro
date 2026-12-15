import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FaroWriting, platform, mobileOS } from '../api/platform.ts'
import { t } from '../i18n/index.ts'
import { checklist, listItems, writingRequest } from './writing-pad.ts'
import '../styles/writing.css'

function Pad({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [available, setAvailable] = useState<boolean>()
  const [draft, setDraft] = useState('')
  const [list, setList] = useState(false)
  const [request, setRequest] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [previous, setPrevious] = useState<string>()
  const current = useRef(0)
  const prompt = writingRequest(draft, request)
  const items = listItems(draft)
  const desktop = window.faroDesktop?.writing
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    let live = true
    const status = desktop ? desktop(null).then(v => v === 'ready') : FaroWriting.status().then(v => v.available)
    status.then(value => { if (live) setAvailable(value) }, () => { if (live) setAvailable(false) })
    return () => { live = false; current.current++; element.close() }
  }, [desktop])

  const exit = () => {
    if (draft || request || answer || busy) setConfirm(true)
    else close()
  }
  const replace = (value: string) => {
    setPrevious(draft)
    setDraft(value)
    setList(false)
    setAnswer('')
    setRequest('')
  }
  const write = async () => {
    if (!available || busy || !prompt) return
    const turn = ++current.current
    setBusy(true)
    setError(false)
    setAnswer('')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const task = desktop ? desktop(prompt) : FaroWriting.write({ prompt }).then(r => r.text)
      const result = await Promise.race([task, new Promise<never>((_, reject) => { timer = setTimeout(reject, 65000) })])
      if (!result.trim()) throw new Error()
      if (turn === current.current) setAnswer(result)
    } catch {
      if (turn === current.current) setError(true)
    } finally {
      clearTimeout(timer)
      if (turn === current.current) setBusy(false)
    }
  }

  return createPortal(<dialog ref={dialog} className="writing-pad" aria-labelledby="pad-title"
    onCancel={event => { event.preventDefault(); if (confirm) setConfirm(false); else exit() }}>
    <header><h1 id="pad-title">{t('bienvenida.cuaderno')}</h1>
      <button className="btn" type="button" onClick={exit}>{t('bienvenida.cerrarPad')}</button>
    </header>
    {confirm ? <div role="alert">
      <p>{t('bienvenida.descartarPad')}</p>
      <div className="writing-row"><button className="btn primary" onClick={() => setConfirm(false)}>{t('bienvenida.volverPad')}</button>
        <button className="btn" onClick={close}>{t('bienvenida.borrarPad')}</button></div>
    </div> : <>
      <p>{t('bienvenida.padPrivado')}</p>
      {list ? <div className="writing-items">
        {items.map((item, index) => <label key={index}>
          <input type="checkbox" checked={item.checked} onChange={() => setDraft(checklist(draft, index))} />
          <span>{item.text}</span>
        </label>)}
      </div> : <textarea aria-label={t('bienvenida.cuaderno')} placeholder={t('bienvenida.textoPad')}
        value={draft} onChange={e => setDraft(e.target.value)} rows={6} disabled={busy} maxLength={16000} />}
      <div className="writing-row">
        <button className="btn" type="button" disabled={busy || !items.length}
          onClick={() => { if (!list) { setPrevious(draft); setDraft(checklist(draft)) }; setList(!list) }}>
          {t(list ? 'bienvenida.editarPad' : 'bienvenida.listaPad')}
        </button>
        {previous !== undefined && <button className="link" type="button" disabled={busy}
          onClick={() => { setDraft(previous); setPrevious(undefined); setList(false) }}>{t('bienvenida.deshacerPad')}</button>}
      </div>
      {available === false && <p>{t('bienvenida.sinModeloPad')}</p>}
      {available && !list && <form onSubmit={e => { e.preventDefault(); void write() }}>
        <label htmlFor="writing-request">{t('bienvenida.escribePad')}</label>
        <div className="writing-row">
          <input id="writing-request" value={request} placeholder={t('bienvenida.ejemploPad')} disabled={busy}
            onChange={e => { setRequest(e.target.value); setError(false) }} maxLength={1500} />
          <button className="btn primary" disabled={busy || !prompt}>{t('bienvenida.pedirPad')}</button>
        </div>
        {request.trim() && !prompt && <p role="alert">{t('bienvenida.largoPad')}</p>}
        <div role="status">{busy ? t('bienvenida.escribiendoPad') : error ? t('bienvenida.errorPad') : ''}</div>
        {answer && <section><div className="writing-answer">{answer}</div>
          <button className="btn" type="button" onClick={() => replace(answer)}>{t('bienvenida.usarPad')}</button>
        </section>}
      </form>}
    </>}
  </dialog>, document.body)
}

/** Public, account-free writing surface, distinct from pairing a full assistant. */
export function Writing() {
  const [open, setOpen] = useState(false)
  if (!(platform === 'mobile' && mobileOS() === 'ios') && !window.faroDesktop?.writing) return null
  return <>
    <button className="link writing-entry" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {t('bienvenida.abrirPad')}
    </button>
    {open && <Pad close={() => setOpen(false)} />}
  </>
}
