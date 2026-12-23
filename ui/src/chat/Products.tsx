import { Fragment, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { discount, offerDeadline } from '../../../shared/product-offer.ts'
import { openExternal } from '../api/platform.ts'
import { blotStrokes } from '../art/blot.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { Mark } from '../art/Marks.tsx'
import { brandOfAddress } from '../art/marks.ts'
import { Sketch } from '../art/Sketch.tsx'
import { cleanPageDescription, splitEditorialNote, type Placed } from '../components/chat/articles.ts'
import { pageAt, pageForKey } from '../components/chat/carousel.ts'
import type { LinkCard } from '../components/chat/visual/types.ts'
import { stillNow } from '../components/explore/motion.ts'
import { dayShort, daysAgo, num, pct, shopPriceParts } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { CardTitle, Ring, useCard, type CardPlace, type CardWays } from './Card.tsx'
import { useMedia } from './hooks.ts'
import { useLayer, useSheetDrag } from './layer.ts'
import { PictureViewer } from './Media.tsx'
import { useGround, useNear } from './print.ts'
import { Shelf } from './Shelf.tsx'
import { dragSideways } from './sideways.ts'
import '../styles/productos.css'

/*
 * The things Faro shows her: a product it recommends, several to choose from, a place, a book, a listing. Each is its
 * picture, its name, what it costs and whose it is, and Faro's own line about it; how they are laid out follows from
 * how many there are, never from the model:
 *   · One is told whole: its pictures large, turned with a finger or by the small ones under them, and its words
 *     beside, with the shop one touch away.
 *   · Two or three stand side by side (one under another on the phone), so they are compared at a glance.
 *   · Four or more go on a shelf that slides (chat/Shelf.tsx).
 * The one Faro would choose says so: the only warm light there is. A touch opens the thing's sheet, with everything
 * that is known of it: no page is opened until she asks for the shop.
 */

/**
 * A picture of a thing, printed as its ground asks (chat/print.ts). Without one, a drawing of Faro's: the box of a thing
 * that is sold, or the wash painted from the name (art/blot.ts) of what is not (a place, a book).
 */
function Print({ id, row, name }: { id?: string; row?: string; name?: string }) {
  const frame = useRef<HTMLSpanElement>(null)
  const near = useNear(frame, row)
  const { url, failed } = useMedia(near ? id : undefined)
  const [cut, read] = useGround(id)
  const none = !id || failed
  return (
    <span ref={frame} className="pr-print" {...(none ? { 'data-none': '' } : cut)}>
      {none ? name ? <Sketch strokes={blotStrokes(name)} className="pr-blot" /> : <ControlArt name="thing" /> : url && <img src={url} alt="" draggable={false} decoding="async" onLoad={(e) => read(e.currentTarget)} />}
    </span>
  )
}

/** A thing's pictures, one at a time: turned with a finger, the trackpad or the mouse, or by touching a small one. */
function Photos({ ids, at, onTurn, onOpen }: { ids: string[]; at: number; onTurn: (i: number) => void; onOpen?: () => void }) {
  const strip = useRef<HTMLOListElement>(null)
  useEffect(() => (strip.current ? dragSideways(strip.current) : undefined), [])
  // Turned from outside (a small picture, an arrow key): the strip goes there. While it slides by itself it is there already.
  const seen = useRef(at)
  useEffect(() => {
    const el = strip.current
    if (!el || seen.current === at) return
    seen.current = at
    el.scrollTo({ left: at * el.clientWidth, behavior: stillNow() ? 'instant' : 'smooth' })
  }, [at])
  return (
    <div className="pr-photos">
      <ol
        ref={strip}
        className="pr-strip"
        onScroll={(e) => {
          const now = pageAt(e.currentTarget.scrollLeft, e.currentTarget.clientWidth, ids.length)
          // On its way to where it was sent, it passes over others: they are not where she is.
          if (now === seen.current || (seen.current === at && Math.abs(now * e.currentTarget.clientWidth - e.currentTarget.scrollLeft) > 2)) return
          seen.current = now
          onTurn(now)
        }}
      >
        {ids.map((id, i) => (
          <li key={id} aria-hidden={i !== at || undefined} onClick={onOpen}>
            <Print id={id} row=".pr-strip" />
          </li>
        ))}
      </ol>
      {ids.length > 1 && (
        <div className="pr-minis">
          {ids.map((id, i) => (
            <button key={id} type="button" aria-label={t('chat.imagenDe', { n: i + 1, total: ids.length })} aria-pressed={i === at} onClick={() => onTurn(i)}>
              <Print id={id} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Its stars: one and the figure where there is little room, the five of them where there is more. */
function Stars({ item, five = false }: { item: LinkCard; five?: boolean }) {
  if (!item.rating) return null
  const rating = num(item.rating, 1)
  return (
    <p className="pr-stars">
      <span className="sr">{item.ratings ? t('articulos.estrellas', { rating, n: item.ratings }) : t('articulos.estrellasSolas', { rating })}</span>
      <span className="pr-stars-ink" aria-hidden="true">
        {five ? (
          <span className="pr-five" style={{ '--of': (item.rating / 5).toFixed(2) } as CSSProperties}>
            {(['star', 'starFull'] as const).map((star) => (
              <span key={star}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <ControlArt key={i} name={star} />
                ))}
              </span>
            ))}
          </span>
        ) : (
          <ControlArt name="starFull" />
        )}
        <span className="pr-rating">{rating}</span>
        {!!item.ratings && <span className="pr-ratings">{five ? t('articulos.opiniones', { n: item.ratings }) : `(${num(item.ratings, 0)})`}</span>}
      </span>
    </p>
  )
}

/** An amount as a shop writes it; a very long one may wrap between its thousands. */
const Amount = ({ of, read }: { of: string; read: boolean }) =>
  shopPriceParts(of, read).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ))

/** Whether the shop's own deadline has passed; a conversation left open hears it pass. */
function useExpired(until: string | undefined): boolean {
  const deadline = offerDeadline(until)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!deadline || deadline <= Date.now()) return
    let timer: ReturnType<typeof setTimeout>
    const look = () => {
      clearTimeout(timer)
      const left = deadline - Date.now()
      if (left <= 0) tick((n) => n + 1)
      else timer = setTimeout(look, Math.min(left, 2_147_483_647))
    }
    look()
    document.addEventListener('visibilitychange', look)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [deadline])
  return deadline !== undefined && Date.now() >= deadline
}

/** The one Faro would choose, said over its picture in the light of the lighthouse. */
const Best = ({ id }: { id?: string }) => (
  <span className="pr-best" id={id}>
    {t('articulos.miEleccion')}
  </span>
)

/** The day a thing's price was read; nothing to say (an empty word) when it was today, undefined when none was read. */
function dayRead(item: LinkCard): string | undefined {
  const at = item.offerReadAt && (item.price || item.availability) ? new Date(item.offerReadAt) : undefined
  return at && Number.isFinite(at.getTime()) ? (daysAgo(at) === 0 ? '' : dayShort(at)) : undefined
}

/**
 * What it costs and whose it is, and of the rest only what is out of the ordinary: what the shop strikes out, that it
 * cannot be had, that the offer ended, the day the price was read (`dated`: the row says it once for all of them).
 */
function Offer({ item, id, dated = false }: { item: LinkCard; id?: string; dated?: boolean }) {
  const expired = useExpired(item.priceValidUntil)
  const less = expired ? undefined : discount(item)
  const read = !!item.offerReadAt
  const state = expired ? t('articulos.ofertaCaducada') : item.availability && item.availability !== 'InStock' ? t(`articulos.${item.availability}`) : undefined
  const day = dated ? undefined : dayRead(item)
  const brand = brandOfAddress(item.url)
  // A shop that sells its own things is named once: «amazon.es», not «Amazon · amazon.es».
  const seller = item.seller && !item.site.startsWith(item.seller.toLowerCase().replace(/[^a-z0-9]+/g, '') || item.site) ? item.seller : undefined
  return (
    <div className="pr-offer" id={id}>
      {!expired && item.price ? (
        <p className="pr-cost">
          {item.priceFrom && <span className="pr-from">{t('articulos.desde')} </span>}
          <span className="pr-price">
            <Amount of={item.price} read={read} />
          </span>
          {less !== undefined && (
            <span className="pr-cut">
              <s>
                <span className="sr">{t('articulos.antes')} </span>
                <Amount of={item.priceWas!} read={read} />
              </s>{' '}
              <span className="pr-less">{pct(-less / 100).replace('-', '−')}</span>
            </span>
          )}
        </p>
      ) : (
        // Only of what a shop sells is a price missed: a place or a book Faro talks about has none to look for.
        !expired && item.kind === 'product' && <p className="pr-unpriced">{t('articulos.precioEnLaTienda')}</p>
      )}
      {state && <p className="pr-state">{state}</p>}
      <p className="pr-shop">
        {brand && <Mark mark={{ kind: 'brand', id: brand }} className="ac-brand" />}
        <span>
          {seller && `${seller} · `}
          {item.site}
        </span>
      </p>
      {day && <p className="pr-seen">{t('articulos.consultado', { date: day })}</p>}
    </div>
  )
}

const photosOf = (item: LinkCard): string[] => item.photos ?? (item.image ? [item.image] : [])
/** Where its page is: a shop when it sells it, the web when it is anything else. */
const pageWords = (item: LinkCard) => t(item.kind === 'product' ? 'articulos.verEnTienda' : 'articulos.abrirEnLaWeb')

/** Everything that is known of a thing: a sheet that comes up on the phone, a wide one on the Mac with its pictures at one side. */
function Detail({ item, card, onClose }: { item: LinkCard; card: CardWays; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const held = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(0)
  const [large, setLarge] = useState(false)
  const heading = useId()
  const photos = photosOf(item)
  const note = splitEditorialNote(item.note)?.body
  const points = item.points ?? []
  const own = points.length ? undefined : cleanPageDescription(item.description, item.title)
  /** It goes as it came; what she asked for on her way out does not wait for it. */
  const leave = () => {
    const el = layer.current
    if (!el || el.hasAttribute('data-leaving')) return
    if (stillNow()) return onClose()
    el.setAttribute('data-leaving', '')
    setTimeout(onClose, 190)
  }
  // The page behind is out of reach until the sheet has gone. It goes in this same touch: the iPhone lets a field take
  // the caret, and its keyboard come up, only while it answers a finger.
  const then = (act: () => void) => () => {
    flushSync(onClose)
    act()
  }
  useLayer(layer, leave, {
    focus: '.pd-close',
    keys: (key) => {
      const to = pageForKey(key, at, photos.length)
      if (to === undefined || photos.length < 2 || !key.startsWith('Arrow')) return false
      setAt(to)
      return true
    },
  })
  useSheetDrag(sheet, held, leave, { head: '.pd-handle' })
  return createPortal(
    <div ref={layer} className="pd-layer" role="dialog" aria-modal="true" aria-labelledby={heading} data-modal>
      <div className="pd-veil" aria-hidden="true" onClick={leave} />
      <div ref={sheet} className="pd" data-bare={photos.length ? undefined : ''}>
        <span className="pd-handle" aria-hidden="true">
          <ControlArt name="handle" className="ex-24" />
        </span>
        <button type="button" className="pd-close" aria-label={t('chat.cerrar')} onClick={leave}>
          <ControlArt name="close" />
        </button>
        <div ref={held} className="pd-held" lang={item.lang} dir={item.dir}>
          {photos.length > 0 && <Photos ids={photos} at={at} onTurn={setAt} onOpen={() => setLarge(true)} />}
          <div className="pd-words selectable">
            {item.best && <Best />}
            <h3 className="pd-name" id={heading}>
              {item.title}
            </h3>
            <Stars item={item} five />
            <Offer item={item} />
            {note && <p className="pr-note">{note}</p>}
            {(points.length > 0 || own) && (
              <div className="pd-shop-says">
                <p className="pd-label">{t(item.kind === 'product' ? 'articulos.diceLaTienda' : 'articulos.diceSuPagina')}</p>
                {points.length > 0 ? (
                  <ul>
                    {points.map((point, i) => (
                      <li key={i}>{point}</li>
                    ))}
                  </ul>
                ) : (
                  <p>{own}</p>
                )}
              </div>
            )}
            {item.name && <p className="pd-whole">{item.name}</p>}
          </div>
        </div>
        <div className="pd-foot">
          <button type="button" className="pd-go" onClick={then(() => openExternal(item.url))}>
            <ControlArt name="web" />
            {pageWords(item)}
          </button>
          {card.ask && (
            <button type="button" className="pd-ask" onClick={then(card.ask)}>
              <ControlArt name="ask" />
              {t('articulos.preguntar')}
            </button>
          )}
          <Ring card={{ ...card, toggle: card.toggle && then(card.toggle) }} title={item.title} />
        </div>
      </div>
      {large && <PictureViewer images={photos.map((id) => ({ id, mime: '', caption: item.title, site: item.site }))} start={at} onClose={() => setLarge(false)} />}
    </div>,
    document.body,
  )
}

function Thing({ item, place, n, dated }: { item: LinkCard; place: CardPlace; n: number; dated: boolean }) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const card: CardWays = useCard(item, place, () => {
    // The sheet gives the focus back to where it was taken from: the thing's own name.
    card.button.current?.focus({ preventScroll: true })
    setOpen(true)
  })
  const offer = useId()
  const best = useId()
  const says = useId()
  const alone = n === 1
  const photos = photosOf(item)
  const note = splitEditorialNote(item.note)?.body
  const chosen = item.best && !alone
  let foot: ReactNode
  if (alone)
    foot = (
      <div className="ac-foot">
        <button type="button" className="ac-go" aria-label={`${pageWords(item)} · ${item.title}`} onClick={() => openExternal(item.url)}>
          <ControlArt name="web" />
          {pageWords(item)}
        </button>
        {card.ask && (
          <button type="button" className="ac-act" aria-label={`${t('articulos.preguntarSobreEste')} · ${item.title}`} onClick={card.ask}>
            <ControlArt name="ask" />
            {t('articulos.preguntar')}
          </button>
        )}
        <Ring card={card} title={item.title} />
      </div>
    )
  return (
    <li className="ac-item" data-form="product" data-best={chosen || undefined} data-bare={photos.length ? undefined : ''} style={{ '--i': place.order } as CSSProperties}>
      <article className="ac-card pr-card" {...card.article}>
        <div className="pr-photo">
          {alone && photos.length > 1 ? <Photos ids={photos} at={at} onTurn={setAt} /> : <Print id={photos[0]} row={alone ? undefined : '.shelf-row'} name={item.kind === 'product' ? undefined : item.title} />}
          {chosen && <Best id={best} />}
        </div>
        <div className="pr-words">
          <CardTitle card={card} dialog full={item.name} about={[chosen && best, offer, note && says]}>
            {item.title}
          </CardTitle>
          <Stars item={item} five={alone} />
          <Offer item={item} id={offer} dated={dated} />
          {note && (
            <p className="pr-note" id={says}>
              {note}
            </p>
          )}
          {foot ?? <Ring card={card} title={item.title} />}
        </div>
      </article>
      {open && <Detail item={item} card={card} onClose={() => setOpen(false)} />}
    </li>
  )
}

/** The things of an answer. `place` says where each one is among everything the answer shows. */
export function Products({ things, label, hidden, place }: { things: Placed[]; label: string; hidden: boolean; place: (p: Placed, i: number) => CardPlace }) {
  const days = new Set(things.map((p) => dayRead(p.item)).filter((d) => d !== undefined))
  const day = things.length > 1 && days.size === 1 ? [...days][0] : undefined
  return (
    <>
      <Shelf className="ac-list pr-list" label={label} hidden={hidden} n={things.length} grip=".pr-photo">
        {things.map((p, i) => (
          <Thing key={p.index} item={p.item} place={place(p, i)} n={things.length} dated={!!day} />
        ))}
      </Shelf>
      {day && !hidden && <p className="pr-seen">{t('articulos.preciosDel', { date: day })}</p>}
    </>
  )
}
