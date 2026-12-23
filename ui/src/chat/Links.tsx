import { useId, useState, type CSSProperties, type MouseEvent } from 'react'
import { openExternal } from '../api/platform.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { Mark } from '../art/Marks.tsx'
import { brandOfAddress } from '../art/marks.ts'
import { StepArt } from '../art/StepArt.tsx'
import { cleanPageDescription, isProduct, opensHere, publisherName, readMinutesOf, shelve, splitEditorialNote, storyPhoto, type Placed, type StoryPhoto } from '../components/chat/articles.ts'
import type { LinkCard } from '../components/chat/visual/types.ts'
import { fresh } from '../components/explore/motion.ts'
import { shopPriceParts } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { useArticleMeta } from './article-meta.ts'
import { asPick, CardTitle, Ring, useCard, type CardPlace } from './Card.tsx'
import { useVisualMessage } from './context.ts'
import { useMedia } from './hooks.ts'
import { pickRange, picksNow, usePicks } from './picks.ts'
import { Products } from './Products.tsx'
import { useReader } from './Reader.tsx'
import '../styles/articulos.css'

/*
 * What Faro found for her, in the chat. Laid out by the code, never by the model, and each thing shown as what it is
 * (components/chat/articles.ts `linkRole`):
 *   · A story is told open on the page, one after another with a thread between them, never a boxed card: its mark
 *     and its headline, what Faro says of it, its picture wide under the words, and a quiet line with what a touch
 *     does (it reads here, and how long), asking about it, and whose it is. One without a picture is its words alone.
 *   · A thing is its picture, its price and what Faro says of it (chat/Products.tsx).
 *   · A plain link (a home page, a tool, a page whose preview could not be read) is one line that opens outside:
 *     it is not dressed up as something to read.
 * A story opens in Faro's reader (chat/Reader.tsx); what she picks is marked with a brush stroke of ink under the
 * title, not with a box of colour, and she can ask about one or several (chat/Card.tsx).
 */

/** What a card says of its page: Faro's words when it wrote some, else the page's own line about itself. */
function useSaid(item: LinkCard) {
  const [meta, note, own] = [useId(), useId(), useId()]
  const editorial = splitEditorialNote(item.note)
  return { ids: { meta, note, own }, rubric: editorial?.rubric, faro: editorial?.body, page: editorial ? undefined : cleanPageDescription(item.description, item.title) }
}

/**
 * A story: open on the page. Its headline, whose it is under it, what Faro says of it, its picture, and a quiet line:
 * what a touch does, asking about it, picking it. `compact` is its headline alone.
 */
function Story({ item, place, photo, compact }: { item: LinkCard; place: CardPlace; photo: StoryPhoto; compact: boolean }) {
  const picture = useMedia(compact ? undefined : item.image, 1440)
  const pictured = !compact && !!item.image && !picture.failed
  const reader = useReader()
  const here = !!reader && opensHere(item, place.message)
  const open = (from?: HTMLElement | null) => {
    if (here) return reader!.open({ message: place.message!, ref: item.ref!, card: item, from: from ?? card.button.current })
    reader?.reserve()
    openExternal(item.url)
  }
  const card = useCard(item, place, open, here)
  const said = useSaid(item)
  const brand = brandOfAddress(item.url)
  const minutes = here ? readMinutesOf(item) : undefined
  // The minutes are said by what a touch does («Leer aquí · 6 min»), not twice.
  const facts = useArticleMeta(item).slice(1, minutes ? -1 : undefined)
  const destination = here ? (minutes ? t('articulos.leerAquiMin', { n: minutes }) : t('articulos.leerAqui')) : t('articulos.abrirEnLaWeb')
  return (
    <li className="ac-item" data-form="story" data-photo={pictured ? photo : undefined} style={{ '--i': place.order } as CSSProperties}>
      <article className="ac-card ac-story" {...card.article}>
        <div className="ac-words">
          <CardTitle card={card} here={here} about={[said.ids.meta, !compact && said.faro && said.ids.note, !compact && said.page && said.ids.own]}>
            {item.title}
          </CardTitle>
          {/* Whose it is, quietly, under the headline: what Faro called it, the house (its own drawing when Faro knows
              it), and when. */}
          <p className="ac-meta" id={said.ids.meta}>
            {said.rubric && <span className="ac-rubric">{said.rubric}</span>}
            {brand && <Mark mark={{ kind: 'brand', id: brand }} className="ac-brand" />}
            <span className="ac-site">{publisherName(item.site)}</span>
            {item.byline && <span className="ac-fact ac-by">{t('articulos.por', { name: item.byline })}</span>}
            {facts.map((part, i) => (
              <span key={i} className="ac-fact">
                {part}
              </span>
            ))}
          </p>
          {!compact && said.faro && (
            <p className="ac-note" id={said.ids.note}>
              {said.faro}
            </p>
          )}
          {!compact && said.page && (
            <p className="ac-about" id={said.ids.own}>
              {said.page}
            </p>
          )}
        </div>
        {pictured && <div className="ac-photo">{picture.url && <img className="ac-img" src={picture.url} alt="" draggable={false} />}</div>}
        <div className="ac-foot">
          <button type="button" className="ac-go" aria-label={`${destination} · ${item.title}`} onClick={(e: MouseEvent<HTMLButtonElement>) => open(e.currentTarget)}>
            {here ? <StepArt kind="read" /> : <ControlArt name="web" />}
            {destination}
          </button>
          {card.ask && (
            <button type="button" className="ac-act" aria-label={`${t('articulos.preguntarSobreEste')} · ${item.title}`} onClick={card.ask}>
              <ControlArt name="ask" />
              {t('articulos.preguntar')}
            </button>
          )}
          <Ring card={card} title={item.title} />
        </div>
      </article>
    </li>
  )
}

/**
 * A plain link: one line that opens outside. Its mark (its small picture when the page gave one, the house's own
 * drawing, or a small globe), its name, where it is, and what Faro says of it; one whose page could not be read says
 * so instead of pretending a preview. `sheet`: a line of a slide, which may also be a story, read here, or a thing.
 */
function PlainLink({ item, place, sheet = false }: { item: LinkCard; place: CardPlace; sheet?: boolean }) {
  const picture = useMedia(item.image, 480)
  const pictured = !!item.image && !picture.failed
  const reader = useReader()
  // A deck seen large is over the reader, which could not be seen behind it: from there the page opens outside.
  const reads = sheet && !!reader && opensHere(item, place.message)
  const card = useCard(
    item,
    place,
    () => {
      if (reads && !card.button.current?.closest('[data-modal]')) return reader!.open({ message: place.message!, ref: item.ref!, card: item, from: card.button.current })
      reader?.reserve()
      openExternal(item.url)
    },
    reads,
  )
  const said = useSaid(item)
  const brand = brandOfAddress(item.url)
  const unread = item.kind === undefined && !item.description && !item.image
  const words = said.faro ?? said.page
  return (
    <li className="ac-item" data-form="link" style={{ '--i': place.order } as CSSProperties}>
      <article className="ac-card ac-link" {...card.article}>
        <span className="ac-link-mark" aria-hidden="true" data-pictured={pictured || undefined}>
          {pictured ? picture.url && <img className="ac-img" src={picture.url} alt="" draggable={false} /> : brand ? <Mark mark={{ kind: 'brand', id: brand }} className="ac-brand" /> : <StepArt kind="web" />}
        </span>
        <div className="ac-words">
          <CardTitle card={card} here={reads} about={[said.ids.meta]}>
            {item.title}
          </CardTitle>
          <p className="ac-meta" id={said.ids.meta}>
            {sheet && item.price && <span className="ac-price">{shopPriceParts(item.price, !!item.offerReadAt).join('')}</span>}
            <span className="ac-site">{publisherName(item.site)}</span>
            {unread && <span className="ac-fact">{t('articulos.sinVistaPrevia')}</span>}
            {words && <span className="ac-fact ac-said">{words}</span>}
          </p>
        </div>
        {!sheet && <Ring card={card} title={item.title} />}
        {!reads && <ControlArt name="web" className="ac-out" />}
      </article>
    </li>
  )
}

/** The most things that stand side by side on a sheet. */
const SIDE_BY_SIDE = 4

/**
 * What a slide holds of what Faro found: a few things, side by side as in the conversation; anything else, a line each.
 * Nothing here slides across: that is how a sheet is turned.
 */
export function SheetLinks({ items, label }: { items: LinkCard[]; label: string }) {
  const message = useVisualMessage()
  const things = items.length <= SIDE_BY_SIDE && items.every(isProduct)
  const place = (i: number): CardPlace => ({ order: i, at: i, of: items.length, message: message?.id, onRange: () => {} })
  return (
    <div className="ac">
      {things ? (
        <Products things={items.map((item, index) => ({ item, index }))} place={(_, i) => place(i)} hidden={false} label={label} />
      ) : (
        <ul className="ac-list ac-links" data-n={items.length} aria-label={label}>
          {items.map((item, i) => (
            <PlainLink key={i} item={item} place={place(i)} sheet />
          ))}
        </ul>
      )}
    </div>
  )
}

const SHELVES = [
  ['articles', 'articulos.articulos'],
  ['products', 'articulos.productos'],
  ['links', 'articulos.enlaces'],
] as const

type Shelf = 'all' | typeof SHELVES[number][0]

export function LinkCards({ items, label }: { items: LinkCard[]; label: string }) {
  const message = useVisualMessage()
  const picking = usePicks().list.length > 0
  // Only what has just arrived comes in one after another; a conversation opened again shows them in their place.
  const [entering] = useState(() => !!message && fresh(`${message.id}:articulos`, message.createdAt))
  const [scope, setScope] = useState<Shelf>('all')
  const [compact, setCompact] = useState(false)
  const articlesId = useId()
  const shelves = shelve(items)
  const { articles, products, links } = shelves
  const available = SHELVES.filter(([shelf]) => shelves[shelf].length > 0)
  const active = scope !== 'all' && shelves[scope].length > 0 ? scope : 'all'
  const visible = (shelf: Exclude<Shelf, 'all'>) => active === 'all' || active === shelf
  const ordered = active === 'all' ? [...articles, ...products, ...links] : shelves[active]
  const canCompact = articles.length >= 3 && visible('articles')
  /** ⇧-click: from the last thing of this answer she picked (or this one) to this one, all picked. */
  const range = (to: LinkCard) => {
    if (!message) return
    const order = ordered.map(p => p.item)
    const last = picksNow().list.filter((p) => p.message === message.id).at(-1)
    const end = order.indexOf(to)
    const from = last ? order.findIndex((it) => it.ref === last.ref) : end
    const [a, b] = from < 0 ? [end, end] : from < end ? [from, end] : [end, from]
    pickRange(order.slice(a, b + 1).flatMap((it) => (it.ref === undefined ? [] : [asPick(it, message.id)])))
  }
  /** Where each card is, by its place in its own list: the lists are read one after another. */
  const placer = (before: number) => (p: Placed, i: number): CardPlace => ({ order: p.index, at: active === 'all' ? before + i : i, of: ordered.length, message: message?.id, onRange: range })
  const [story, thing, link] = [placer(0), placer(articles.length), placer(articles.length + products.length)]
  const mixed = articles.length + products.length > 0
  return (
    <div className="ac" data-fresh={entering || undefined} data-picking={picking || undefined} data-compact={(canCompact && compact) || undefined}>
      {(available.length > 1 || canCompact) && (
        <div className="ac-view">
          {available.length > 1 && (
            <div className="ac-filters" role="group" aria-label={t('articulos.filtrarPiezas')}>
              <button type="button" aria-pressed={active === 'all'} onClick={() => setScope('all')}>{t('articulos.todos')}</button>
              {available.map(([shelf, key]) => (
                <button type="button" key={shelf} aria-pressed={active === shelf} onClick={() => setScope(shelf)}>{t(key)}</button>
              ))}
            </div>
          )}
          {canCompact && (
            <button type="button" className="ac-density" aria-pressed={compact} aria-controls={articlesId} onClick={() => setCompact(value => !value)}>
              {t('articulos.vistaTitulares')}
            </button>
          )}
        </div>
      )}
      {articles.length > 0 && (
        <ul className="ac-list ac-articles" id={articlesId} hidden={!visible('articles')} data-n={articles.length} aria-label={label}>
          {articles.map((p, i) => (
            <Story key={p.index} item={p.item} place={story(p, i)} photo={storyPhoto(i, articles.length)} compact={canCompact && compact} />
          ))}
        </ul>
      )}
      {products.length > 0 && <Products things={products} place={thing} hidden={!visible('products')} label={articles.length ? t('articulos.productos') : label} />}
      {links.length > 0 && (
        <>
          {mixed && active === 'all' && <p className="ac-more">{t('articulos.masEnlaces')}</p>}
          <ul className="ac-list ac-links" hidden={!visible('links')} data-n={links.length} aria-label={mixed ? t('articulos.masEnlaces') : label}>
            {links.map((p, i) => (
              <PlainLink key={p.index} item={p.item} place={link(p, i)} />
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
