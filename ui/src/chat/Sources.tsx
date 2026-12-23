import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { openExternal } from '../api/platform.ts'
import { SiteIcon } from './SiteIcon.tsx'
import type { Source } from '../components/chat/thread.ts'
import { holdInertOutside, topModal } from '../components/inert.ts'
import { t } from '../i18n/index.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import { anchoredPopover } from './anchored-popover.ts'
import { useReader, type ReaderRequest } from './Reader.tsx'

/** A source as Faro's reader opens it. */
export const readable = (s: Source): ReaderRequest => ({ message: s.from!, ref: -1, source: s.url, card: { url: s.url, site: s.site, title: s.title || s.site } })

function placement(button: HTMLElement) {
  const view = window.visualViewport
  return anchoredPopover(button.getBoundingClientRect(), {
    left: view?.offsetLeft ?? 0, top: view?.offsetTop ?? 0,
    width: view?.width ?? window.innerWidth, height: view?.height ?? window.innerHeight,
  }, window.innerHeight)
}

function SourcePanel({ sources, anchor, id, close }: {
  sources: Source[]; anchor: HTMLButtonElement; id: string; close: () => void
}) {
  const reader = useReader()
  const panel = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(() => placement(anchor))
  useLayoutEffect(() => {
    const place = () => setPosition(placement(anchor))
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('scroll', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor])
  useEffect(() => {
    const el = panel.current
    if (!el) return
    const release = holdInertOutside(el.parentElement!)
    el.focus({ preventScroll: true })
    return () => { release(); if (anchor.isConnected) anchor.focus({ preventScroll: true }) }
  }, [anchor])
  return createPortal(<div className="source-layer" onPointerDown={e => { if (e.target === e.currentTarget) close() }}>
    <div id={id} className="source-panel" style={position} ref={panel} role="dialog" aria-modal="true"
      aria-labelledby={id + '-title'} data-modal tabIndex={-1} onKeyDown={e => {
        if (!topModal(panel.current)) return
        if (e.key === 'Escape') { e.preventDefault(); close() }
        if (e.key !== 'Tab') return
        const targets = panel.current?.querySelectorAll<HTMLElement>('button, a[href]')
        if (!targets?.length) return
        if (e.shiftKey && (document.activeElement === targets[0] || document.activeElement === panel.current)) {
          e.preventDefault(); targets[targets.length - 1]!.focus()
        } else if (!e.shiftKey && document.activeElement === targets[targets.length - 1]) {
          e.preventDefault(); targets[0]!.focus()
        }
      }}>
      <header><h3 id={id + '-title'}>{t('articulos.listaFuentes')}</h3>
        <button type="button" onClick={close} aria-label={t('chat.cerrar')}><ChatIcon name="close" /></button></header>
      <ul>{sources.map(s => <li key={s.url}>
        <a href={s.url} target="_blank" rel="noopener noreferrer" onClick={e => {
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
          e.preventDefault(); openExternal(s.url)
        }}>
          <SiteIcon source={s} />
          <span><strong>{s.title || s.section || s.site}</strong><small>{s.url}</small></span>
        </a>
        {reader && s.from && <button type="button" className="source-read" title={t('articulos.abrirLectorFuente')}
          aria-label={t('articulos.abrirLectorFuente') + ' · ' + (s.title || s.site)} onClick={() => {
            flushSync(close)
            reader.open({ ...readable(s), from: anchor })
          }}><ChatIcon name="doc" /></button>}
      </li>)}</ul>
    </div></div>, document.body)
}

export function Sources({ sources }: { sources: Source[] }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const id = useId()
  if (!sources.length) return null
  const sites = [...new Map(sources.map(s => [s.site, s])).values()].slice(0, 4)
  return <div className="sources source-line">
    <button type="button" className="source-trigger" aria-haspopup="dialog" aria-expanded={!!anchor}
      aria-controls={anchor ? id : undefined} aria-label={t('articulos.abrirFuentes', { n: sources.length })}
      onClick={e => setAnchor(e.currentTarget)}>
      <span className="source-icons" aria-hidden="true">{sites.map(s => <SiteIcon key={s.site} source={s} />)}</span>
      <span>{t('articulos.listaFuentes')}</span><span aria-hidden="true" className="source-count">{sources.length}</span>
    </button>
    {anchor && <SourcePanel sources={sources} anchor={anchor} id={id} close={() => setAnchor(null)} />}
  </div>
}
