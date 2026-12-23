import { useContext, useEffect, useId, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { articleDates } from '../../../shared/article-dates.ts'
import { haptic, openExternal } from '../api/platform.ts'
import { toast } from '../api/store.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { nextInShelf } from '../components/chat/articles.ts'
import { refsFrom } from '../components/chat/refs.ts'
import type { LinkCard } from '../components/chat/visual/types.ts'
import { GESTURE } from '../components/explore/gesture.ts'
import { copyText } from '../components/take.ts'
import { t } from '../i18n/index.ts'
import { pickedIn, togglePick, usePicks, type Pick } from './picks.ts'
import { desktopMenu, TrayContext } from './Tray.tsx'

/*
 * What every card of the chat does, whatever it shows (a story, a thing, a plain link): a touch opens it; its ring, a
 * long press or ⌘ picks it, ⇧ picks the stretch, and while something is picked a touch picks too; the arrows go from
 * one to the next in the order they are read; on the Mac, the system's own menu. How each one looks is its own
 * (chat/Links.tsx, chat/Products.tsx).
 */

/** Where a card is in its answer. */
export interface CardPlace {
  /** Its place as the model wrote it: the order it comes in. */
  order: number
  /** Its place among the cards as they are read, and how many there are. */
  at: number
  of: number
  /** The message they belong to: with it a card can be named, picked and asked about. */
  message: string | undefined
  /** ⇧-click: from the last one she picked to this one. */
  onRange: (item: LinkCard) => void
}

/** A card as a pick: how the Mac names it, and what the tray's thumbnail and the chip show. */
export const asPick = (item: LinkCard, message: string): Pick => ({
  message,
  ref: item.ref!,
  url: item.url,
  site: item.site,
  title: item.title,
  ...articleDates(item),
  ...(item.image ? { image: item.image } : {}),
})

/** A title within a line of the Mac's menu (its labels are at most 60 characters). */
const short = (title: string) => (title.length > 36 ? `${title.slice(0, 35).trimEnd()}…` : title)

/** Whether she has selected words inside this card (on the Mac a card's words can be copied): a click is not a tap then. */
function selectingIn(el: Element): boolean {
  const s = typeof getSelection === 'function' ? getSelection() : null
  return !!s && !s.isCollapsed && !!s.anchorNode && el.contains(s.anchorNode)
}

export interface CardWays {
  picked: boolean
  /** Picks it or lets it go; nothing when it cannot be named. */
  toggle?: () => void
  /** Puts it in her field, to ask about it; nothing when there is no field to put it in. */
  ask?: () => void
  /** Its title is the button that opens it: this is where the focus comes back to. */
  button: RefObject<HTMLButtonElement | null>
  titleId: string
  tap: (e: MouseEvent) => void
  arrows: (e: KeyboardEvent<HTMLButtonElement>) => void
  /** For its <article>. */
  article: {
    'data-picked': true | undefined
    'aria-labelledby': string
    lang?: string
    dir?: 'ltr' | 'rtl'
    onClick: (e: MouseEvent<HTMLElement>) => void
    onPointerDown: (e: PointerEvent) => void
    onPointerMove: (e: PointerEvent) => void
    onPointerUp: () => void
    onPointerCancel: () => void
    onContextMenu: (e: MouseEvent) => void
  }
}

/** `open` is what a touch does; `reads` says it opens here to be read (the Mac's menu says so). */
export function useCard(item: LinkCard, { at, of, message, onRange }: CardPlace, open: () => void, reads = false): CardWays {
  const tray = useContext(TrayContext)
  const { list } = usePicks()
  const button = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const pickable = item.ref !== undefined && !!message
  const picked = pickable && pickedIn(list, message!, item.ref!)
  /** A long press just picked it: the click that ends the press is not a tap. */
  const held = useRef(false)
  const press = useRef<{ x: number; y: number; timer: number } | null>(null)
  const up = () => {
    if (press.current) clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => up, [])

  const toggle = () => {
    if (togglePick(asPick(item, message!)) === 1) void haptic('selection')
  }
  const ask = pickable && tray ? () => tray.ask(refsFrom([asPick(item, message!)])) : undefined
  const tap = (e: MouseEvent) => {
    if (held.current) {
      held.current = false
      return
    }
    if (pickable && (e.metaKey || e.ctrlKey)) toggle()
    else if (pickable && e.shiftKey) onRange(item)
    // From the keyboard (no pointer: `detail` 0) the title always opens, also while she picks.
    else if (pickable && list.length > 0 && e.detail > 0) toggle()
    else open()
  }
  const arrows = (e: KeyboardEvent<HTMLButtonElement>) => {
    const to = nextInShelf(e.key, at, of)
    if (to === undefined || to === at) return
    const next = [...(e.currentTarget.closest('.ac')?.querySelectorAll<HTMLButtonElement>('.ac-open') ?? [])].filter((b) => !b.closest('[hidden]'))[to]
    if (!next) return
    e.preventDefault()
    next.focus({ preventScroll: true })
    next.closest('.ac-card')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  // On the Mac, the system's own menu for the card.
  const menu = (e: MouseEvent) => {
    const show = desktopMenu()
    if (!show) return
    e.preventDefault()
    const title = short(item.title)
    void show([
      ...(reads ? [{ id: 'm-read', label: t('articulos.leer') }] : []),
      ...(pickable ? [{ id: 'm-pick', label: t(picked ? 'articulos.quitarDeLoElegido' : 'articulos.elegir', { title }) }, { id: 'm-ask', label: t('articulos.preguntarSobreEste') }] : []),
      { separator: true as const },
      { id: 'm-out', label: t('articulos.abrirEnNavegador') },
      { id: 'm-copy', label: t('articulos.copiarEnlace') },
    ]).then((id) => {
      if (id === 'm-read') open()
      else if (id === 'm-pick') toggle()
      else if (id === 'm-ask') ask?.()
      else if (id === 'm-out') openExternal(item.url)
      else if (id === 'm-copy') void copyText(item.url).then((went) => went || toast(t('chat.noPudeCopiar')))
    })
  }
  return {
    picked,
    toggle: pickable ? toggle : undefined,
    ask,
    button,
    titleId,
    tap,
    arrows,
    article: {
      'data-picked': picked || undefined,
      'aria-labelledby': titleId,
      lang: item.lang,
      dir: item.dir,
      onClick: (e) => {
        // Its own buttons answer for themselves; words she is selecting are not a tap.
        if (e.defaultPrevented || (e.target as Element).closest('button, a') || selectingIn(e.currentTarget)) return
        tap(e)
      },
      // The long press of the finger picks it (the mouse has the ring and ⌘).
      onPointerDown: (e) => {
        held.current = false
        if (!pickable || e.pointerType === 'mouse' || !e.isPrimary || (e.target as Element | null)?.closest('button, a')) return
        const timer = window.setTimeout(() => {
          press.current = null
          held.current = true
          toggle()
        }, GESTURE.pressMs)
        press.current = { x: e.clientX, y: e.clientY, timer }
      },
      onPointerMove: (e) => {
        const p = press.current
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > GESTURE.slop) up()
      },
      onPointerUp: up,
      onPointerCancel: up,
      onContextMenu: menu,
    },
  }
}

/** A card's title, which is the button that opens it. `about`: the lines that describe it. */
export function CardTitle({ card, about, dialog = false, here = false, full, children }: { card: CardWays; about: (string | false | undefined)[]; dialog?: boolean; here?: boolean; full?: string; children: ReactNode }) {
  return (
    <h3 className="ac-title">
      <button
        ref={card.button}
        type="button"
        className="ac-open"
        data-article-open={here ? '' : undefined}
        id={card.titleId}
        title={full}
        aria-describedby={about.filter(Boolean).join(' ') || undefined}
        aria-haspopup={dialog ? 'dialog' : undefined}
        aria-description={here || dialog ? undefined : t('articulos.seAbreFuera')}
        onClick={card.tap}
        onKeyDown={card.arrows}
      >
        {children}
      </button>
    </h3>
  )
}

/** The ring that picks a card, drawn by hand; nothing when the card cannot be named. */
export function Ring({ card, title }: { card: CardWays; title: string }) {
  if (!card.toggle) return null
  const label = t(card.picked ? 'articulos.quitarDeLoElegido' : 'articulos.elegir', { title })
  return (
    <button type="button" className="ac-ring" aria-pressed={card.picked} aria-label={label} title={label} onClick={card.toggle}>
      <ControlArt name={card.picked ? 'picked' : 'ring'} />
    </button>
  )
}
