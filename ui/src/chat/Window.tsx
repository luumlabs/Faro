import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ControlArt } from '../art/ControlArt.tsx'
import { Mark } from '../art/Marks.tsx'
import { brandOfAddress } from '../art/marks.ts'
import { visible } from '../components/approval-words.ts'
import { stillNow } from '../components/explore/motion.ts'
import { siteParts } from '../components/site.ts'
import { t } from '../i18n/index.ts'
import { useVisualMessage, WindowPlace } from './context.ts'
import '../styles/live.css'

/*
 * The window Faro works in, as the conversation draws it: one frame, with whose page it is (or which app) on a bar along
 * its top and what is in it below. Live while Faro works (chat/Live.tsx); and once Faro shows how it left it, the same
 * window with that picture in it (chat/Album.tsx), which takes the live one's place where it stood. If Faro goes on in it,
 * the live one opens again over that picture: one window for the whole turn, however many times it shows it.
 */

/** Before the name: the site's own mark if it is one Faro draws, else the web; for an app, the Mac's screen. */
export function WindowMark({ site, secure = true, app = false }: { site?: string; secure?: boolean; app?: boolean }) {
  const brand = !app && secure && site ? brandOfAddress(`https://${site}`) : undefined
  return <span className="win-mark">{brand ? <Mark mark={{ kind: 'brand', id: brand }} /> : app ? <Mark mark={{ kind: 'glyph', id: 'screen' }} /> : <ControlArt name="web" />}</span>
}

/**
 * Whose page this is: the host of the window's address, cut on the left when it is long so the part that decides
 * (the registrable domain, in strong ink) is always there. A page with no address says so.
 */
export function SiteName({ at }: { at: { site?: string; blank?: true } }) {
  if (at.blank) return <strong>{t('chat.paginaSinDireccion')}</strong>
  if (!at.site) return <>{t('chat.enElNavegador')}</>
  const { lead, own } = siteParts(at.site)
  return (
    <>
      {lead && <span>{visible(lead)}</span>}
      <strong>{visible(own)}</strong>
    </>
  )
}

/** A live window as it was when it went: what was seen of its picture, and the picture, which may go beyond that. */
interface Gone {
  id: string
  seen: DOMRect
  picture: DOMRect
  src: string
  shape: number
}
/** Only for what is drawn together with its going: the picture is forgotten a moment later. */
let gone: Gone | undefined
const GONE_MS = 300
/** Whose window's place was last taken by a picture, and when: one that opens after it is another window. */
let taken: { id: string; at: number } | undefined
export const windowTaken = (id: string) => taken?.id === id && Date.now() - taken.at < 2000

/** The live window of a conversation is about to go (`live`: it, still in the page). */
export function windowGone(id: string, live: Element | null | undefined) {
  const img = live?.querySelector<HTMLImageElement>('.live-pic > img')
  const stage = img?.closest('.live-stage')
  if (!img?.naturalWidth || !stage) return
  const was = (gone = { id, seen: stage.getBoundingClientRect(), picture: img.getBoundingClientRect(), src: img.src, shape: img.naturalWidth / img.naturalHeight })
  setTimeout(() => {
    if (gone === was) gone = undefined
  }, GONE_MS)
}

/** Two pictures are of the same view when their shapes differ less than this. */
const ALIKE = 0.03

/** It goes from where the live one was to its own place; seen close, its picture draws back until all of it is seen. */
function settle(frame: HTMLElement, was: Gone, alike: boolean) {
  // In a row of steps, the one in sight.
  const pic = frame.querySelector('li:not([inert]) .pic') ?? frame.querySelector('.pic')
  if (!pic) return
  const now = pic.getBoundingClientRect()
  const timing = { duration: 620, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
  const x = was.seen.left + Math.max(0, was.picture.left - was.seen.left) - now.left
  const y = was.seen.top + Math.max(0, was.picture.top - was.seen.top) - now.top
  frame.animate({ transform: [`translate(${x}px, ${y}px)`, 'none'] }, timing)
  if (alike) pic.querySelector('img')?.animate({ transform: [`translate(${was.picture.left - now.left - x}px, ${was.picture.top - now.top - y}px) scale(${was.picture.width / now.width})`, 'none'] }, timing)
}

/**
 * The window with a picture Faro took of it: `site`, whose page it is or which app; `shape`, its picture's width over its
 * height; `n`, how many it has. If the live one has just gone from the same conversation, the newest begins where that was
 * and with what it was showing (`children` is given it, to show until the picture itself has come), and settles in its own
 * place.
 */
export function FaroWindow({ site, shape, n = 1, children }: { site: string; shape: number; n?: number; children: (last?: string) => ReactNode }) {
  const frame = useRef<HTMLDivElement>(null)
  const id = useVisualMessage()?.conversationId
  const place = useContext(WindowPlace)
  const [arrived, setArrived] = useState<{ last?: string }>()
  useLayoutEffect(() => {
    const el = frame.current
    const was = gone?.id === id ? gone : undefined
    if (!el || !was) return
    gone = undefined
    taken = { id: was.id, at: Date.now() }
    const alike = Math.abs(was.shape / shape - 1) < ALIKE
    setArrived(alike ? { last: was.src } : {})
    // In a row of steps it is the last one, and she was already looking at it: nothing slides by.
    const strip = el.querySelector('.turner')
    if (strip) strip.scrollLeft = strip.scrollWidth
    if (stillNow() || typeof ResizeObserver === 'undefined') return
    // Where it stands is known once the thread has gone to its end (chat/follow.ts), which is still before it is seen.
    const placed = new ResizeObserver(() => {
      placed.disconnect()
      settle(el, was, alike)
    })
    placed.observe(el)
    return () => placed.disconnect()
  }, [n])
  // An app's name, or a host: one word with a dot in it.
  const app = !/^[^\s/]+\.[^\s/]+$/.test(site)
  return (
    <div ref={frame} className="win-still" data-arrived={arrived ? '' : undefined}>
      <div className="win-bar">
        <WindowMark site={site} app={app} />
        <p className="live-site">{app ? <strong>{visible(site)}</strong> : <SiteName at={{ site }} />}</p>
      </div>
      {children(arrived?.last)}
      {place && <div ref={place} className="win-live" />}
    </div>
  )
}
