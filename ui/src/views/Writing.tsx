import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Words } from '../ajustes/parts.tsx'
import { FaroWriting, platform, mobileOS } from '../api/platform.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { t } from '../i18n/index.ts'
import { Icon } from '../ui/Icon.tsx'
import { chatRequest, checklist, findPassages, listItems, localAgenda, localThread, type LocalThread, type LocalTurn } from './writing-pad.ts'
import '../styles/ajustes.css'
import '../styles/writing.css'

type Page = 'notes' | 'chat' | 'agenda'
function title(thread: LocalThread) {
  const line = thread.turns[0]?.question || listItems(thread.draft)[0]?.text
  return line ? Array.from(line).slice(0, 38).join('') : t('bienvenida.padSinTitulo') + ' ' + thread.id
}

/** Things to do, each with the ring of the Bitácora before it. */
function Items({ items }: { items: { key: string; text: string; checked: boolean; toggle: () => void }[] }) {
  return <div className="writing-items">{items.map(item => <label key={item.key}>
    <input type="checkbox" checked={item.checked} onChange={item.toggle} />
    <ControlArt name={item.checked ? 'picked' : 'ring'} />
    <span>{item.text}</span>
  </label>)}</div>
}

/** Kept entirely in memory, with no base requests, sync, or account lookup. */
function Pad({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState<boolean>()
  const [threads, setThreads] = useState(() => [localThread(1)])
  const [selected, setSelected] = useState(1)
  const [page, setPage] = useState<Page>('notes')
  const [search, setSearch] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'model' | 'file'>()
  const [confirm, setConfirm] = useState(false)
  const current = useRef(0)
  const thread = threads.find(s => s.id === selected)!
  const { draft, list, turns, previous, request } = thread
  const agenda = localAgenda(threads)
  const model = available && !search
  const prompt = model ? chatRequest(draft, request, turns) : request.trim()
  const desktop = window.faroDesktop?.writing
  const patch = (changes: Partial<LocalThread>, id = selected) =>
    setThreads(all => all.map(s => s.id === id ? { ...s, ...changes } : s))
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    let live = true
    const status = desktop ? desktop(null).then(v => v === 'ready') : FaroWriting.status().then(v => v.available)
    status.then(value => { if (live) setAvailable(value) }, () => { if (live) setAvailable(false) })
    return () => { live = false; current.current++; element.close() }
  }, [desktop])
  useEffect(() => {
    if (page === 'chat' && turns.length) end.current?.scrollIntoView({ block: 'nearest' })
  }, [page, turns])

  const exit = () => {
    if (busy || threads.some(s => s.draft || s.request || s.turns.length || s.previous)) setConfirm(true)
    else close()
  }
  const change = (id: number) => {
    setSelected(id)
    setPage('notes')
    setError(undefined)
    setSearch(false)
  }
  const replace = (text: string) => {
    patch({ previous: draft, draft: text, list: false })
    setPage('notes')
    setError(undefined)
  }
  const read = async (input: File) => {
    if (busy) return
    setBusy(true)
    try {
      if (input.size > 64000) throw Error()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await input.arrayBuffer())
      if (!text.trim() || text.includes('\u0000') || text.length > 16000) throw Error()
      replace(text)
    } catch { setError('file') }
    finally { setBusy(false) }
  }
  const write = async () => {
    if (available === undefined || busy || !prompt || (!model && !draft.trim())) return
    const turn = ++current.current
    setBusy(true)
    setError(undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      let result: LocalTurn
      if (model) {
        const task = desktop ? desktop(prompt) : FaroWriting.write({ prompt }).then(r => r.text)
        const answer = await Promise.race([task, new Promise<never>((_, reject) => { timer = setTimeout(reject, 65000) })])
        if (!answer.trim()) throw Error()
        result = { mode: 'model', question: request, answer }
      } else {
        const answer = findPassages(draft, request).join('\n\n') || t('bienvenida.padSinResultados')
        result = { mode: 'search', question: request, answer }
      }
      if (turn === current.current) patch({ request: '', turns: [...turns, result] })
    } catch {
      if (turn === current.current) setError('model')
    } finally {
      clearTimeout(timer)
      if (turn === current.current) setBusy(false)
    }
  }
  const show = (next: Page) => { setError(undefined); setPage(next) }
  return createPortal(<dialog ref={dialog} className="over-page writing-pad" aria-labelledby="pad-title"
    onCancel={event => { event.preventDefault(); if (confirm) setConfirm(false); else exit() }}>
    <header><h1 id="pad-title">{t('bienvenida.cuaderno')}</h1>
      {!confirm && <button className="link" type="button" onClick={exit}>{t('bienvenida.cerrarPad')}</button>}
    </header>
    {confirm ? <section role="alert">
      <p>{t('bienvenida.descartarPad')}</p>
      <div className="writing-row"><button className="btn primary" onClick={() => setConfirm(false)}>{t('bienvenida.volverPad')}</button>
        <button className="btn" onClick={close}>{t('bienvenida.borrarPad')}</button></div>
    </section> : <section>
      <p>{t('bienvenida.padPrivado')}</p>
      <div className="pad-sessions">
        <span className="pad-choose">
          <select aria-label={t('bienvenida.padSesiones')} value={selected} disabled={busy}
            onChange={e => change(Number(e.target.value))}>
            {threads.map(s => <option key={s.id} value={s.id}>{title(s)}</option>)}
          </select>
          <Icon name="down" size={14} />
        </span>
        <button className="btn" disabled={busy} onClick={() => {
          const s = localThread(threads.length + 1)
          setThreads([...threads, s])
          change(s.id)
        }}>{t('bienvenida.padNueva')}</button>
      </div>
      <div className="pad-tabs">
        <Words label={t('bienvenida.cuaderno')} value={page} onChange={show} options={[
          { value: 'notes', label: t('bienvenida.padNotas') },
          { value: 'chat', label: t('bienvenida.padChat') },
          { value: 'agenda', label: t('bienvenida.padAgenda') },
        ]} />
      </div>
      {page === 'agenda' ? <>
        {!agenda.length ? <p>{t('bienvenida.padVacia')}</p> : <>
          <p>{t('bienvenida.padHechas', { done: agenda.filter(x => x.checked).length, total: agenda.length })}</p>
          <Items items={agenda.map(item => ({ ...item, key: item.id + '-' + item.index, toggle: () => {
            const source = threads.find(s => s.id === item.id)!
            patch({ draft: checklist(source.draft, item.index) }, source.id)
          } }))} />
        </>}
      </> : page === 'notes' ? <>
        {list ? <Items items={listItems(draft).map((item, index) => ({ ...item, key: String(index),
          toggle: () => patch({ draft: checklist(draft, index) }) }))} /> : <textarea aria-label={t('bienvenida.padNotas')} placeholder={t('bienvenida.textoPad')} autoComplete="off"
          value={draft} onChange={e => patch({ draft: e.target.value })} rows={6} disabled={busy} maxLength={16000} />}
        <div className="writing-row">
          <button className="btn" type="button" disabled={busy || !listItems(draft).length}
            onClick={() => patch(list ? { list: false } : { previous: draft, draft: checklist(draft), list: true })}>
            {t(list ? 'bienvenida.editarPad' : 'bienvenida.listaPad')}
          </button>
          {!draft && <button className="link" disabled={busy} onClick={() => replace(t('bienvenida.padMuestra'))}>{t('bienvenida.padEjemplo')}</button>}
          <input type="file" ref={file} hidden accept=".txt,.md,text/plain,text/markdown" onChange={e => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void read(f)
          }} />
          <button type="button" className="link" disabled={busy} onClick={() => file.current?.click()}>{t('bienvenida.padAñadir')}</button>
          {previous !== undefined && <button className="link" type="button" disabled={busy}
            onClick={() => patch({ draft: previous, previous: undefined, list: false })}>{t('bienvenida.deshacerPad')}</button>}
        </div>
        {error === 'file' && <p role="alert">{t('bienvenida.padArchivoError')}</p>}
      </> : <>
        {available === false && <p>{t('bienvenida.sinModeloPad')}</p>}
        {available && <div className="writing-row"><button type="button" className="link" disabled={busy}
          onClick={() => { setSearch(!search); setError(undefined) }}>
          {t(search ? 'bienvenida.padModelo' : 'bienvenida.padBuscar')}</button></div>}
        <div className="pad-transcript" role="log">
          {turns.map((turn, index) => <section key={index}>
            <div className="pad-question">{turn.question}</div>
            <small>{t(turn.mode === 'model' ? 'bienvenida.padModelo' : 'bienvenida.padResultados')}</small>
            <div className="writing-answer">{turn.answer}</div>
            {turn.mode === 'model' && <button className="link" disabled={busy}
              onClick={() => replace(turn.answer)}>{t('bienvenida.usarPad')}</button>}
          </section>)}
          <div ref={end}/>
        </div>
        {!model && !draft.trim() && available !== undefined &&
          <button className="btn" disabled={busy} onClick={() => replace(t('bienvenida.padMuestra'))}>{t('bienvenida.padEjemplo')}</button>}
        <form onSubmit={e => { e.preventDefault(); void write() }}>
          <label htmlFor="writing-request">{t(model ? 'bienvenida.escribePad' : 'bienvenida.padBuscarInfo')}</label>
          <div className="writing-row">
            <input id="writing-request" value={request} autoComplete="off"
              placeholder={t(model ? 'bienvenida.padConversar' : 'bienvenida.padBuscar')} disabled={busy}
              onChange={e => { patch({ request: e.target.value }); setError(undefined) }} maxLength={1500} />
            <button className="btn primary" disabled={busy || available === undefined || !prompt || (!model && !draft.trim())}>
              {t(model ? 'bienvenida.pedirPad' : 'bienvenida.padBusqueda')}</button>
          </div>
          {request.trim() && !prompt && <p role="alert">{t('bienvenida.largoPad')}</p>}
          <div role="status">{busy ? t('bienvenida.escribiendoPad') : error ? t('bienvenida.errorPad') : ''}</div>
        </form>
      </>}
    </section>}
  </dialog>, document.body)
}

/** Only in the App Store's editions, which have to be of use before there is a base: each one says that it is one. */
export function Writing() {
  const [store, setStore] = useState(!!window.faroDesktop?.writing)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (platform === 'mobile' && mobileOS() === 'ios') void FaroWriting.status().then((s) => setStore(s.store), () => undefined)
  }, [])
  if (!store) return null
  return <>
    <button className="link writing-entry" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {t('bienvenida.abrirPad')}
    </button>
    {open && <Pad close={() => setOpen(false)} />}
  </>
}
