import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { answerAsk, LooksSecret, pendingNow } from '../api/asks.ts'
import { choiceOnly, isVaultOption, protectsConversation, vaultReviewRequired } from '../api/ask-policy.ts'
import { ownWords } from '../api/failed.ts'
import { useLink } from '../api/link.ts'
import { haptic } from '../api/platform.ts'
import { useStore, type Message } from '../api/store.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { SheetCoast } from '../art/SheetCoast.tsx'
import { litTone } from '../art/slide-art.ts'
import { placeOf } from '../components/chat/visual/album.ts'
import { chapterWord, formOf, quoteSize, runsAcross, slideSeed, titleSize } from '../components/chat/visual/deck.ts'
import { drawn } from '../components/chat/visual/plot.ts'
import { choiceState, galleryImages, galleryMode, isImageId, linkCards } from '../components/chat/visual/read.ts'
import type { Chart, Slide, StepsChart } from '../components/chat/visual/types.ts'
import { t } from '../i18n/index.ts'
import { Safe } from '../ui/Safe.tsx'
import { useVisualMessage } from './context.ts'
import { Gallery } from './Album.tsx'
import { SheetLinks } from './Links.tsx'
import { Track } from './Outline.tsx'
import { Picture } from './Picture.tsx'
import { PlotContext } from './plot/context.ts'
import { useSay } from './say.ts'
import { useSheet } from './sheet.ts'
import { SlideMark } from './SlideArt.tsx'
import { Agenda, Bullets, Cards, Column, Figures, Kicker, Line, Take, VersusPanel } from './SlideParts.tsx'
import { PictureViewer } from './Viewer.tsx'

/*
 * The slides of a deck (show_slides), each on its sheet: a cover, a chapter, points, two columns, a picture, a quote,
 * figures, a chart or a table, an agenda, a split editorial panel, cards, steps, versus, a statement, a gallery, links,
 * a question she can answer in place (with options or her own words), and a closing. The deck that holds them and lets
 * her pass from one to the next is chat/Deck.tsx; how each is composed, components/chat/visual/deck.ts `formOf`; their
 * look, styles/deck.css; the parts they are made of, chat/SlideParts.tsx; and what they are drawn with, art/.
 *
 * Every sheet of a deck is the same size and has its title in the same place, so passing from one to the next moves
 * nothing but what they say. A chart, a picture or a table takes the room the words leave; what does not fit is written
 * a little smaller before the sheet grows (chat/sheet.ts). Faro's own coast is the art of the deck: at dusk on its
 * cover, at night on its chapters, and the morning after on its closing (art/SheetCoast.tsx).
 *
 * Everything on a slide comes from outside this app's own code: it is plain text (React text nodes, never HTML), its
 * only pictures are the conversation's own by their id, and a slide that breaks on a shape nobody expected is an
 * empty sheet, not a broken deck. Its speaker notes are never drawn here: only the deck seen large shows them.
 */

/**
 * A slide's picture: one of the conversation's, seen large with a tap. It fills the place it is given, to its edges;
 * `whole`: it is shown entire instead, with its own shape (`--shape`, once it is loaded).
 */
function Photo({ image, caption, whole = false }: { image: unknown; caption?: string; whole?: boolean }) {
  const [open, setOpen] = useState(false)
  const [shape, setShape] = useState<number>()
  const place = useRef<HTMLDivElement>(null)
  if (!isImageId(image)) return null
  const picture = { id: image, caption }
  return (
    <div ref={place} className={whole ? 'slide-print' : 'slide-photo'} style={whole && shape ? ({ '--shape': String(placeOf(shape)) } as CSSProperties) : undefined}>
      <Picture image={picture} onOpen={() => setOpen(true)} onShape={whole ? setShape : undefined} />
      {open && <PictureViewer images={[picture]} tile={() => place.current?.querySelector('.pic')} onClose={() => setOpen(false)} />}
    </div>
  )
}

interface ChoiceOption {
  id?: string
  label: string
  detail?: string
  recommended?: boolean
}

/** Words that were private are remembered as an answer with nothing in it: never what they said. */
type LocalReply = { kind: 'option' | 'text'; value: string }

/**
 * Bounded session memory of choice-slide replies so answers survive Deck virtualization (unmounting off-screen
 * slides) and stay synchronized between the inline Strip and the Large presenter view without allowing duplicates.
 */
const MAX_LOCAL_REPLIES = 200
const localReplies = new Map<string, LocalReply>()
const inFlightReplies = new Set<string>()
const replyListeners = new Set<() => void>()

function readLocalReply(key: string): LocalReply | undefined {
  return key ? localReplies.get(key) : undefined
}

function writeLocalReply(key: string, reply: LocalReply): void {
  if (!key) return
  if (localReplies.has(key)) localReplies.delete(key)
  else if (localReplies.size >= MAX_LOCAL_REPLIES) {
    const oldest = localReplies.keys().next().value
    if (oldest !== undefined) localReplies.delete(oldest)
  }
  localReplies.set(key, reply)
  for (const notify of replyListeners) notify()
}

const norm = (v: string) => v.trim().toLowerCase()

/** Whether a message shows a question without a card of its own that offers `label`: another slide she may have answered. */
function offers(m: Message, label: string): boolean {
  const v = m.visual as { kind?: string; deck?: { slides?: unknown } } | undefined
  const slides = v?.kind === 'deck' && Array.isArray(v.deck?.slides) ? (v.deck.slides as Slide[]) : []
  return slides.some((s) => s?.layout === 'choice' && !s.ask && Array.isArray(s.options) && s.options.some((o) => norm(String(o?.label ?? '')) === norm(label)))
}

/**
 * What she answered a question without a card of its own: her first message in the conversation after the one that
 * showed it, when it is one of its options (tapping one sends its words). A reload, or another screen, has no memory of
 * the tap, only the conversation. Her first message decides: if she said something else, she passed the question by,
 * and the same words said later, to something else, are not its answer. A later question that offers those words is
 * the one she answered. A failed message is not an answer: it can be tried again.
 */
function spokenAfter(list: Message[] | undefined, shown: string | undefined, labels: string[]): string | undefined {
  const at = list && shown ? list.findIndex((m) => m.id === shown) : -1
  if (!list || at < 0) return undefined
  const hers = list.findIndex((m, i) => i > at && m.role === 'user' && !m.failed)
  if (hers < 0) return undefined
  const hit = labels.find((l) => norm(l) === norm(list[hers]!.content))
  if (!hit) return undefined
  for (let i = at + 1; i < hers; i++) if (offers(list[i]!, hit)) return undefined
  return hit
}

/**
 * Whether another question of the deck offers the same answers: her words in the conversation cannot say which of the
 * two they answered, so neither is taken from them.
 */
export function sharesAnswers(slides: readonly Slide[], i: number): boolean {
  const own = slides[i]
  if (own?.layout !== 'choice' || own.ask) return false
  const words = (c: Extract<Slide, { layout: 'choice' }>) => (Array.isArray(c.options) ? c.options.map((o) => norm(String(o?.label ?? ''))).sort().join('|') : '')
  return slides.some((o, j) => j !== i && o.layout === 'choice' && !o.ask && words(o) === words(own))
}

/**
 * A question as a slide: the question on one side and, on the other, its options one under another (each with its detail,
 * and a brush of light under the one that is recommended) and a line where she can answer in her own words instead,
 * whether it answers the linked `ask_person` question or goes straight into the conversation.
 */
function ChoiceBlock({ slide, twin }: { slide: Extract<Slide, { layout: 'choice' }>; twin: boolean }) {
  const message = useVisualMessage()
  const ask = useStore((s) => (slide.ask && Array.isArray(s?.asks) ? s.asks.find((a) => a.id === slide.ask) : undefined))
  const owed = !!ask && pendingNow(ask)
  const conversationId = message?.conversationId
  const conversationLocked = useStore((s) => !!conversationId && Array.isArray(s?.asks) && s.asks.some((a) => protectsConversation(a, conversationId)))
  const saved = choiceState(slide)
  const slideOpts: ChoiceOption[] = Array.isArray(slide.options) ? slide.options.filter((o) => !!o && typeof o.label === 'string') : []
  const spoken = useStore((s) => (slide.ask || twin || !conversationId ? undefined : spokenAfter(s.messages[conversationId], message?.id, slideOpts.map((o) => o.label))))
  const replyKey = slide.ask
    ? `ask:${slide.ask}`
    : conversationId
      ? `chat:${conversationId}:${message?.id ?? ''}:${slide.title}:${slideOpts.map((o) => o.label).join('|')}`
      : ''

  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState('')
  const [localReplyState, setLocalReplyState] = useState<LocalReply | undefined>(() => readLocalReply(replyKey))
  const [freeText, setFreeText] = useState('')
  const [error, setError] = useState('')
  const [asWritten, setAsWritten] = useState(false)
  const inFlight = useRef(false)
  const say = useSay()
  // An answer travels to the Mac (her question's card, or a message that is not held as the composer's is): it goes
  // only on a link that is confirmed (api/link.ts). Until then she can read the slide and write; its answers wait.
  const live = useLink() === 'live'

  useEffect(() => {
    setLocalReplyState(readLocalReply(replyKey))
    if (!replyKey) return
    const sync = () => setLocalReplyState(readLocalReply(replyKey))
    replyListeners.add(sync)
    return () => {
      replyListeners.delete(sync)
    }
  }, [replyKey])

  const localReply = (replyKey ? readLocalReply(replyKey) : undefined) ?? localReplyState
  const recordReply = (reply: LocalReply) => {
    if (replyKey) writeLocalReply(replyKey, reply)
    setLocalReplyState(reply)
  }

  const source: ChoiceOption[] =
    slide.ask && ask
      ? ask.options.map((o) => {
          const match = slideOpts.find((s) => (s.id && s.id === o.id) || norm(s.label) === norm(o.label))
          const rawDetail = (o as { detail?: unknown }).detail
          return {
            id: o.id,
            label: o.label,
            detail: (typeof rawDetail === 'string' && rawDetail.trim() ? rawDetail : undefined) || match?.detail,
            recommended: o.recommended ?? match?.recommended,
          }
        })
      : slideOpts
  const options = [...source.filter((o) => o.recommended), ...source.filter((o) => !o.recommended)].slice(0, 4)
  const question = (slide.ask && ask?.question) || slide.title
  const why = slide.ask && ask ? ask.why : slide.subtitle

  // Fail-closed before the canonical ask hydrates: honour vault option hints on the slide and keep free text closed
  // until the hydrated ask confirms neither `vaultReviewRequired` nor `choiceOnly`.
  const slideHasVault = slideOpts.some((o) => typeof o.id === 'string' && isVaultOption(o.id))
  const review = (!!ask && vaultReviewRequired(ask)) || (!!slide.ask && !ask && slideHasVault)
  const openAsk = !!slide.ask && (ask ? pendingNow(ask) : saved?.status === 'open' && !saved.later)
  const status = ask?.status ?? saved?.status
  const freeAnswer = ask?.answer?.text || saved?.text || (localReply?.kind === 'text' ? localReply.value : undefined)
  const chosenOptionId = ask?.answer?.option || saved?.option || undefined
  const chosenLabel =
    (ask?.answer?.option ? ask.answer.label || options.find((o) => o.id === ask.answer!.option)?.label : undefined) ||
    (!saved?.text ? saved?.label : undefined) ||
    (saved?.option ? options.find((o) => o.id === saved.option)?.label : undefined) ||
    (localReply?.kind === 'option' ? localReply.value : undefined) ||
    spoken

  const closed =
    status === 'expired'
      ? t('choiceCard.estaPreguntaCaduco')
      : status === 'withdrawn'
        ? t('chat.preguntaRetirada')
        : (ask ? ask.later : saved?.later) && status === 'open'
          ? t('choiceCard.loDejamosParaMasTarde')
          : freeAnswer
            ? t('visual.respondiste', { text: freeAnswer })
            : chosenLabel
              ? t('chat.elegisteLabel', { label: chosenLabel })
              : localReply
                ? t('visual.respondida')
                : ''

  const directInteractive = !slide.ask && !!conversationId && !conversationLocked && !localReply && !spoken
  const canAnswer = !review && !localReply && (slide.ask ? openAsk : directInteractive)
  const canFreeText = canAnswer && (!slide.ask || (!!ask && !choiceOnly(ask)))

  const isChosen = (o: ChoiceOption) => {
    if (chosenOptionId && o.id === chosenOptionId) return true
    if (chosenLabel && norm(o.label) === norm(chosenLabel)) return true
    return false
  }

  const choose = async (o: ChoiceOption) => {
    if (!canAnswer || busy || !live || inFlight.current || (replyKey && inFlightReplies.has(replyKey))) return
    if (slide.ask && !o.id) return
    const key = o.id ?? o.label
    inFlight.current = true
    if (replyKey) inFlightReplies.add(replyKey)
    setBusy(true)
    setPicking(key)
    setError('')
    try {
      if (slide.ask) {
        await answerAsk(slide.ask, { option: o.id! })
        recordReply({ kind: 'option', value: o.label })
      } else if (conversationId) {
        await say(conversationId, o.label, true)
        recordReply({ kind: 'option', value: o.label })
      }
      void haptic('success')
    } catch (e) {
      setPicking('')
      setError(ownWords(e, 'chat.noPudeResponder'))
    } finally {
      inFlight.current = false
      if (replyKey) inFlightReplies.delete(replyKey)
      setBusy(false)
    }
  }

  /** Her words; `plain`: as she wrote them («Enviar tal cual»), after this slide held them as a password. */
  const replyText = async (e: FormEvent | null, plain = false) => {
    e?.preventDefault()
    const clean = freeText.trim()
    if (!clean || !canFreeText || busy || !live || inFlight.current || (replyKey && inFlightReplies.has(replyKey))) return
    inFlight.current = true
    if (replyKey) inFlightReplies.add(replyKey)
    setBusy(true)
    setError('')
    setAsWritten(false)
    try {
      if (slide.ask) {
        await answerAsk(slide.ask, plain ? { text: clean, plain: true } : { text: clean })
        recordReply({ kind: 'text', value: clean })
      } else if (conversationId) {
        const went = await say(conversationId, clean)
        if (went !== 'held') recordReply({ kind: 'text', value: went === 'sent' ? clean : '' })
      }
      setFreeText('')
      void haptic('success')
    } catch (err) {
      setError(ownWords(err, 'chat.noPudeResponder'))
      // They read as a password and stayed in the field: the sentence that says so can send them as she wrote them.
      setAsWritten(err instanceof LooksSecret && err.asWritten)
    } finally {
      inFlight.current = false
      if (replyKey) inFlightReplies.delete(replyKey)
      setBusy(false)
    }
  }

  const hasChosen = options.some(isChosen)

  return (
    // A question of hers shown here is its own card: while it waits for her, «Te toca» (chat/Needs.tsx) finds it by this mark.
    <div className={`slide-body vis-choice slide-choice${busy ? ' busy' : ''}`} data-needs={owed ? `ask:${slide.ask}` : undefined} tabIndex={owed ? -1 : undefined}>
      <Head kicker={<Kicker lit={canAnswer}>{t('visual.tuEleccion')}</Kicker>} title={question} sub={why} />
      <div className="slide-rest">
        {review ? (
          <p className="vis-sub">{t('choiceCard.vaultOpenFullReview')}</p>
        ) : (
          <>
            {options.length > 0 && (
              <div className="slide-choice-grid" data-n={options.length} role="group" aria-label={question}>
                {options.map((o, i) => {
                  const key = o.id ?? `${i}:${o.label}`
                  const selected = isChosen(o)
                  const activePick = picking === (o.id ?? o.label)
                  const cls = [
                    'slide-choice-opt',
                    o.recommended ? 'is-recommended' : '',
                    selected ? 'is-chosen' : '',
                    activePick ? 'is-picking' : '',
                    !canAnswer && hasChosen && !selected ? 'is-dim' : '',
                    !canAnswer ? 'is-static' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')
                  const content = (
                    <>
                      <span className="slide-choice-mark" aria-hidden="true">
                        <ControlArt name={selected || activePick ? 'picked' : 'ring'} />
                      </span>
                      <span className="slide-choice-body">
                        <span className="slide-choice-head">
                          <span className="slide-choice-label">{o.label}</span>
                          {o.recommended && <span className="slide-choice-rec">{t('visual.recomendada')}</span>}
                        </span>
                        {o.detail && <span className="slide-choice-detail">{o.detail}</span>}
                      </span>
                    </>
                  )
                  return canAnswer ? (
                    <button key={key} type="button" className={cls} style={{ '--i': i } as CSSProperties} disabled={busy || !live || (!!slide.ask && !o.id)} onClick={() => void choose(o)}>
                      {content}
                    </button>
                  ) : (
                    <div key={key} className={cls} style={{ '--i': i } as CSSProperties}>
                      {content}
                    </div>
                  )
                })}
              </div>
            )}
            {canFreeText && (
              <form className="slide-choice-say" onSubmit={(e) => void replyText(e)}>
                <input
                  type="text"
                  className="slide-choice-input"
                  value={freeText}
                  onChange={(e) => {
                    setFreeText(e.target.value)
                    // Changed words are not the ones it held: the offer to send those as written goes with its sentence.
                    if (asWritten) {
                      setAsWritten(false)
                      setError('')
                    }
                  }}
                  placeholder={t('visual.oDiselo')}
                  aria-label={t('visual.oDiselo')}
                  disabled={busy}
                />
                <button type="submit" className="slide-choice-send" aria-label={t('visual.enviarRespuesta')} title={t('visual.enviarRespuesta')} disabled={busy || !live || !freeText.trim()}>
                  <ControlArt name="next" className="ex-24" />
                </button>
              </form>
            )}
            {closed && (
              <p className="vis-closed slide-choice-done" role="status">
                <SlideMark name="stepDone" className="slide-choice-done-mark" />
                <span>{closed}</span>
              </p>
            )}
          </>
        )}
        {error && (
          <p className="ask-error" role="alert">
            {error}
            {asWritten && (
              <>
                {' '}
                <button type="button" className="link" disabled={busy || !live || !freeText.trim()} onClick={() => void replyText(null, true)}>
                  {t('chat.enviarTalCual')}
                </button>
              </>
            )}
          </p>
        )}
      </div>
    </div>
  )
}

/** The words that name a slide: what is over its title, its title and what is under it. */
function Head({ kicker, title, sub }: { kicker?: ReactNode; title?: string; sub?: string }) {
  if (!kicker && !title && !sub) return null
  return (
    <header className="slide-head">
      {kicker}
      {title && (
        <h3 className="slide-title" data-size={titleSize(title)}>
          {title}
        </h3>
      )}
      {sub && <p className="slide-sub">{sub}</p>}
    </header>
  )
}

/** What a sheet holds, by its places (styles/deck.css puts each of them where the slide's form has it). */
interface Places {
  /** Behind the words: Faro's coast. */
  sky?: ReactNode
  /** A picture to the edges of the sheet, or of half of it. */
  photo?: ReactNode
  kicker?: ReactNode
  /** Under the title, when what the slide is about stands at its side: the words that go with it. */
  aside?: ReactNode
  /** What the slide is about. */
  rest?: ReactNode
  /** It takes the room the words leave, and draws itself to fit it: a chart, a picture, a gallery. */
  fills?: boolean
  /** What it comes to. */
  take?: ReactNode
  /** The last line: whose it is, where it comes from, a caption. */
  by?: ReactNode
}

const objects = <T,>(items: unknown, has: (x: T) => boolean): T[] => (Array.isArray(items) ? (items as T[]).filter((x) => !!x && typeof x === 'object' && has(x)) : [])

/** What is drawn but reads as a list: figures, and pairs of values one under another. They take what they need, as words do. */
const LISTED = new Set<Chart['type']>(['kpi', 'range', 'dumbbell'])

/** Whether a chart is drawn to the room it is given. */
function fillsRoom(chart: Chart): boolean {
  try {
    return drawn(chart) && !LISTED.has(chart.type)
  } catch {
    return false
  }
}

type Shown = Exclude<Slide, { layout: 'choice' }>

const words = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** What a sheet is called: its own title or, without one, that of the only chart it holds. */
const titleOf = (slide: Shown): string => words(slide.title) || ('chart' in slide && slide.layout !== 'split' && slide.chart ? words(slide.chart.title) : '')

/** What goes where on a slide. `piece`: a board's own drawing of a chart. */
function placesOf(slide: Shown, locale: string, piece: (chart: Chart) => ReactNode): Places {
  const title = titleOf(slide)
  /** A chart does not say again what the sheet is already called. */
  const drawing = (chart: Chart) => piece(words(chart.title) === title ? { ...chart, title: undefined } : chart)
  switch (slide.layout) {
    case 'title':
      return {
        sky: !isImageId(slide.image) && <SheetCoast hour="dusk" seed={slideSeed(title)} />,
        photo: <Photo image={slide.image} />,
        kicker: slide.kicker && <Kicker>{slide.kicker}</Kicker>,
        by: slide.byline,
      }
    case 'section':
      return {
        sky: <SheetCoast hour="night" seed={slideSeed(title)} />,
        kicker: slide.number && <p className={chapterWord(slide.number) ? 'slide-number word' : 'slide-number'}>{slide.number}</p>,
      }
    case 'closing':
      return { sky: <SheetCoast hour="dawn" seed={slideSeed(title)} />, rest: <Bullets bullets={slide.bullets} />, by: slide.contact }
    case 'bullets':
      return { photo: <Photo image={slide.image} />, rest: <Bullets bullets={slide.bullets} sized /> }
    case 'columns':
      return {
        rest: (
          <div className="slide-columns">
            <Column column={slide.left} />
            <Column column={slide.right} />
          </div>
        ),
      }
    case 'image':
      return slide.fit === 'contain'
        ? { rest: <Photo image={slide.image} caption={slide.caption} whole />, fills: true, aside: <Bullets bullets={slide.bullets} />, by: slide.caption }
        : { photo: <Photo image={slide.image} caption={slide.caption} />, rest: <Bullets bullets={slide.bullets} sized />, by: slide.caption }
    case 'quote':
      return {
        rest: (
          // Her quotation marks are drawn, not typed.
          <blockquote className="slide-quote" data-size={quoteSize(slide.quote)}>
            <ControlArt name="quoteOpen" className="slide-qmark slide-qopen" />
            {slide.quote}
            <ControlArt name="quoteClose" className="slide-qmark slide-qclose" />
          </blockquote>
        ),
        by: (slide.author || slide.role) && (
          <>
            {slide.author && <span className="slide-author">{slide.author}</span>}
            {slide.role && <span className="slide-role">{slide.role}</span>}
          </>
        ),
      }
    case 'metric':
      return { rest: <Figures metrics={slide.metrics} locale={locale} />, by: slide.caption }
    case 'chart':
    case 'table':
    case 'timeline':
    case 'comparison':
      return { rest: slide.chart && typeof slide.chart === 'object' && drawing(slide.chart), fills: fillsRoom(slide.chart), take: slide.takeaway }
    case 'agenda':
      return { rest: <Agenda items={slide.items} current={slide.current} /> }
    case 'split': {
      const chart = 'chart' in slide && slide.chart && typeof slide.chart === 'object' ? slide.chart : undefined
      const beside = (
        <>
          {slide.text && (
            <p className="slide-text">
              <Line text={slide.text} />
            </p>
          )}
          <Figures metrics={slide.metrics} locale={locale} beside={BESIDE} />
          <Bullets bullets={slide.bullets} />
        </>
      )
      const said = { take: slide.takeaway, by: slide.caption }
      return chart ? { rest: drawing(chart), fills: fillsRoom(chart), aside: beside, ...said } : { photo: 'image' in slide && <Photo image={slide.image} caption={slide.caption} />, rest: beside, ...said }
    }
    case 'cards':
      return { rest: <Cards items={objects(slide.items, (c) => typeof c.title === 'string')} locale={locale} />, take: slide.takeaway }
    case 'steps': {
      // A slide's plan is the plan a board draws (chat/Outline.tsx), in the slide's letter: numbered, or a list of what
      // is done and what is not. A «track» is that list running across the sheet, when its stops fit in one line of it.
      const plan: StepsChart = { type: 'steps', style: slide.style === 'checklist' || slide.style === 'track' ? 'checklist' : 'numbered', items: objects(slide.items, (it) => typeof it.title === 'string') }
      return { rest: <Track chart={plan} locale={locale} across={runsAcross(slide)} />, take: slide.takeaway }
    }
    case 'versus':
      return {
        rest: (
          <div className="slide-versus">
            <VersusPanel side={slide.left} index={0} />
            <span className="slide-versus-mid" aria-hidden="true">
              {t('visual.vs')}
            </span>
            <VersusPanel side={slide.right} index={1} />
          </div>
        ),
        take: slide.verdict && <Line text={slide.verdict} />,
      }
    case 'callout':
      return {
        kicker: slide.kicker && <Kicker lit={litTone(slide.tone)}>{slide.kicker}</Kicker>,
        rest: (
          <>
            {slide.body && (
              <p className="slide-body-text">
                <Line text={slide.body} />
              </p>
            )}
            <Figures metrics={slide.metrics} locale={locale} beside={UNDER} />
            <Bullets bullets={slide.bullets} />
          </>
        ),
        by: slide.source,
      }
    case 'gallery': {
      const images = galleryImages(slide.images)
      return { rest: images.length > 0 && <Gallery images={images} mode={galleryMode(slide.mode)} over={slide.over === true} label={title || t('chat.galeria')} sheet />, fills: true, take: slide.takeaway, by: slide.caption }
    }
    case 'links': {
      const cards = linkCards(slide.items)
      return { rest: cards.length > 0 && <SheetLinks items={cards} label={title || t('chat.enlaces')} />, take: slide.takeaway, by: slide.caption }
    }
    default:
      return {}
  }
}

/** What the figures of a slide have, in letters of the sheet: in the column beside a chart, or under a statement. */
const BESIDE = { width: 13, most: 2.4 }
const UNDER = { width: 26, most: 2.8 }

/**
 * One slide, on its sheet. A slide that carries a chart, a table, a timeline or a comparison draws it as a piece of a
 * board does: `piece` is the board's own drawing of it (chat/Visual.tsx), handed in so that the two files do not import
 * each other.
 */
export function SlideBlock({ slide, locale, piece, twin = false }: { slide: Slide; locale: string; piece: (chart: Chart) => ReactNode; twin?: boolean }) {
  const [sheet, env] = useSheet()
  const form = formOf(slide)
  return (
    <article
      ref={sheet}
      className="slide"
      data-layout={slide.layout}
      data-form={form}
      data-side={slide.layout === 'split' ? (slide.side ?? 'right') : undefined}
      data-tone={slide.layout === 'callout' ? (slide.tone ?? 'neutral') : undefined}
      data-night={form === 'whole' || slide.layout === 'section' ? '' : undefined}
    >
      {/* A slide that breaks on a shape nobody expected is an empty sheet: the ones around it go on. */}
      <Safe>
        <PlotContext value={env}>{slide.layout === 'choice' ? <ChoiceBlock slide={slide} twin={twin} /> : <Laid slide={slide} locale={locale} piece={piece} />}</PlotContext>
      </Safe>
    </article>
  )
}

/** The words and the drawings of a slide, each in its place. */
function Laid({ slide, locale, piece }: { slide: Shown; locale: string; piece: (chart: Chart) => ReactNode }) {
  const at = placesOf(slide, locale, piece)
  return (
    <>
      {at.sky && <div className="slide-sky">{at.sky}</div>}
      {at.photo}
      <div className="slide-body">
        <Head kicker={at.kicker} title={titleOf(slide)} sub={words(slide.subtitle)} />
        {at.rest && (
          <div className="slide-rest" data-fills={at.fills ? '' : undefined}>
            {at.rest}
          </div>
        )}
        {at.aside && <div className="slide-aside">{at.aside}</div>}
        {at.take && <Take>{at.take}</Take>}
        {at.by && <p className="slide-by">{at.by}</p>}
      </div>
    </>
  )
}
