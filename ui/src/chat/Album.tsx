import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { ControlArt } from '../art/ControlArt.tsx'
import { albumLayout, labelOf, ofWindow, placeOf, ratioOf, wordsUnder } from '../components/chat/visual/album.ts'
import type { GalleryImage, GalleryMode } from '../components/chat/visual/types.ts'
import { useWidth } from '../explore/useWidth.ts'
import { t } from '../i18n/index.ts'
import { Picture, usePicture, type PictureRef } from './Picture.tsx'
import { usePlotEnv } from './plot/context.ts'
import { Shelf } from './Shelf.tsx'
import { Minis, Turner } from './Turner.tsx'
import { PictureViewer } from './Viewer.tsx'
import { FaroWindow } from './Window.tsx'

/*
 * Pictures in the conversation, together. Each is seen whole, with its own shape, on the paper and without a frame, and
 * what is said of it goes under it. How they stand follows from how many there are and what they are for:
 *   · One, as wide as the column lets it and never larger than it is; one that stands upright has its words beside it.
 *   · Two to four, in rows that fill the column (components/chat/visual/album.ts).
 *   · Five or more, on a shelf that slides (chat/Shelf.tsx).
 *   · How something was done (`proof`): how it was left, large, with the steps before it one touch away. What Faro took of
 *     its browser or of an app is that window still, with whose it is on top (chat/Window.tsx).
 *   · A before and an after (`compare`): one over the other, with a line to drag, when they are the same view; side by
 *     side when they are not.
 * A touch opens the one touched over the conversation, and from there the others (chat/Viewer.tsx).
 */

/** Pictures whose size nobody said (a message kept before it was): their shape, learnt once they have been seen. */
const learnt = new Map<string, number>()

/** The shape of each picture's place, and how one is learnt. */
function useShapes(images: PictureRef[]): [shapes: number[], learn: (image: PictureRef) => ((ratio: number) => void) | undefined] {
  const [, seen] = useState(0)
  const learn = (image: PictureRef) =>
    image.px
      ? undefined
      : (ratio: number) => {
          if (learnt.get(image.id) === ratio) return
          if (learnt.size > 400) learnt.delete(learnt.keys().next().value!)
          learnt.set(image.id, ratio)
          seen((n) => n + 1)
        }
  return [images.map((image) => placeOf(ratioOf(image.px) ?? learnt.get(image.id))), learn]
}

/** What is said of a picture: the word that names it, what it shows and a little more; `n`, which step it is. */
function Words({ image, n }: { image: PictureRef; n?: number }) {
  if (n === undefined && !image.label && !image.caption && !image.detail) return null
  return (
    <>
      {n !== undefined && (
        <span className="al-n">
          <span className="sr">{t('visual.pasoN', { n })}</span>
          <span aria-hidden="true">{n}</span>
        </span>
      )}
      <span className="al-words">
        {(image.label || image.caption) && (
          <span className="al-caption">
            {image.label && <span className="al-label">{image.label}</span>} {image.caption}
          </span>
        )}
        {image.detail && <span className="al-detail">{image.detail}</span>}
      </span>
    </>
  )
}
const worded = (image: PictureRef) => !!(image.label || image.caption || image.detail)
/** The same picture, with what its window was last showing until it comes. */
const after = (image: PictureRef, last?: string): PictureRef => (last ? { ...image, preview: last } : image)

interface AlbumWays {
  images: PictureRef[]
  label: string
  /** They are steps, in order. */
  numbered?: boolean
  /** On a sheet of a deck, where a finger to the side turns the sheet: nothing slides across it. */
  sheet?: boolean
  /** What goes with each one besides its words: a file's name and how to keep it. */
  foot?: (i: number) => ReactNode
}

/** Pictures with their own shapes, however many they are. */
export function Album({ images, label, numbered = false, sheet = false, foot }: AlbumWays) {
  const [open, setOpen] = useState<number>()
  // A wide sheet gives them a height too: they take what there is, and their words fit under them.
  const { fill, scale } = usePlotEnv()
  const [box, width, height] = useWidth(sheet && fill)
  const [shapes, learn] = useShapes(images)
  if (!images.length) return null
  const says = !!foot || numbered || images.some(worded)
  const picture = (i: number, row?: string, last?: string) => <Picture image={after(images[i]!, last)} row={row} onOpen={() => setOpen(i)} onShape={learn(images[i]!)} />
  const framed = images.length === 1 && !sheet && ofWindow(images[0]!)
  const figure = (i: number, row?: string) => (
    <figure>
      {framed ? (
        <FaroWindow site={images[i]!.site!} shape={shapes[i]!}>
          {(last) => picture(i, row, last)}
        </FaroWindow>
      ) : (
        picture(i, row)
      )}
      {(numbered || worded(images[i]!)) && (
        <figcaption>
          <Words image={images[i]!} n={numbered ? i + 1 : undefined} />
        </figcaption>
      )}
      {foot?.(i)}
    </figure>
  )
  const shaped = (i: number, more?: CSSProperties) => ({ '--shape': shapes[i]!.toFixed(3), ...more }) as CSSProperties
  const one = images.length === 1
  let laid: ReactNode
  if (one)
    laid = (
      <div className="al-one" data-window={framed || undefined} data-tall={shapes[0]! < 0.85 ? '' : undefined} data-says={says || undefined} style={shaped(0, images[0]!.px && ({ '--own': `${images[0]!.px[0]}px` } as CSSProperties))}>
        {figure(0)}
      </div>
    )
  else if (images.length > 4 && !sheet)
    laid = (
      <Shelf className="al-shelf" label={label} n={images.length} grip=".pic">
        {images.map((_, i) => (
          <li key={i} style={shaped(i)}>
            {figure(i, '.shelf-row')}
          </li>
        ))}
      </Shelf>
    )
  else {
    const across = width || 640
    const narrow = across < 480
    const gap = says ? 14 : narrow ? 4 : 6
    const room = height ? { tallest: height, under: says ? wordsUnder(images) * scale : 0 } : { tallest: narrow ? across * 1.4 : 440 }
    const { rows, lead, ...size } = albumLayout(shapes, { width: across, gap, worded: says, ...room })
    const place = (i: number, style: CSSProperties) => (
      <li key={i} style={style}>
        {figure(i)}
      </li>
    )
    laid = (
      <ul
        className={rows ? 'al-rows' : 'al-lead'}
        data-says={says || undefined}
        aria-label={label}
        style={{
          '--gap': `${gap}px`,
          ...(size.width < across - 1 ? { width: size.width } : {}),
          ...(lead ? { aspectRatio: `${size.width} / ${size.height}`, gridTemplateColumns: `${(lead * 100).toFixed(2)}fr ${((1 - lead) * 100).toFixed(2)}fr`, gridTemplateRows: shapes.slice(1).map((s) => `${(100 / s).toFixed(2)}fr`).join(' ') } : {}),
        } as CSSProperties}
      >
        {rows
          ? rows.flatMap((row) => {
              const sum = row.reduce((a, i) => a + shapes[i]!, 0)
              return row.map((i) => place(i, shaped(i, { flex: `${shapes[i]!.toFixed(3)} 1 calc((100% - ${gap * (row.length - 1)}px) * ${(shapes[i]! / sum).toFixed(4)} - 1px)` })))
            })
          : images.map((_, i) => place(i, shaped(i)))}
      </ul>
    )
  }
  return (
    <div ref={box} className="album" role={one ? undefined : 'group'} aria-label={one ? undefined : label}>
      {laid}
      {open !== undefined && <PictureViewer images={images} start={open} tile={(i) => box.current?.querySelectorAll('.pic')[i]} onClose={() => setOpen(undefined)} />}
    </div>
  )
}

/** Up to these, the words of every step are read at once under the picture, where the column is wide. */
const FEW = 4

/**
 * How something was done, a picture at a time, with the words of each step. What Faro did itself is shown as it was
 * left; pictures brought from elsewhere are steps to follow, and start at the first.
 */
function Steps({ images, label }: { images: PictureRef[]; label: string }) {
  const [at, setAt] = useState(() => (images.some((image) => image.shot || !image.site) ? images.length - 1 : 0))
  // One more while Faro works: who was looking at the last goes on to it; who went back to another stays there.
  const [known, setKnown] = useState(images.length)
  if (images.length !== known) {
    setKnown(images.length)
    if (at >= known - 1) setAt(images.length - 1)
  }
  const [open, setOpen] = useState<number>()
  const box = useRef<HTMLDivElement>(null)
  /** Faro is at work in that window, over them: a step is then looked at large, and stays where it was here. */
  const covered = () => !!box.current?.querySelector('[data-in-sight]')
  const [shapes, learn] = useShapes(images)
  // One place for all of them, so that turning them moves nothing: as wide as the widest of them asks for.
  const shape = Math.max(1.2, Math.min(1.9, Math.max(...shapes)))
  const turn = (i: number) => (covered() ? setOpen(i) : setAt(i))
  const turner = (last?: string) => (
    <Turner n={images.length} at={at} onTurn={setAt}>
      {(i) => <Picture image={after(images[i]!, i === images.length - 1 ? last : undefined)} row=".turner" onOpen={() => setOpen(i)} onShape={learn(images[i]!)} />}
    </Turner>
  )
  return (
    <div ref={box} className="album al-steps" role="group" aria-label={label} data-few={images.length <= FEW && images.some(worded) ? images.length : undefined} style={{ '--shape': shape.toFixed(3) } as CSSProperties}>
      {images.every(ofWindow) ? (
        <FaroWindow site={images[at]!.site!} shape={shapes.at(-1)!} n={images.length}>
          {turner}
        </FaroWindow>
      ) : (
        turner()
      )}
      <Minis n={images.length} at={at} onTurn={turn}>
        {(i) => <Small image={images[i]!} />}
      </Minis>
      <ol className="al-said">
        {images.map((image, i) => (
          <li key={i} data-at={i === at || undefined}>
            <button type="button" aria-current={i === at ? 'step' : undefined} onClick={() => turn(i)}>
              <Words image={image} n={i + 1} />
            </button>
          </li>
        ))}
      </ol>
      {open !== undefined && <PictureViewer images={images} start={open} onTurn={covered() ? undefined : setAt} tile={(i) => box.current?.querySelectorAll('.turner .pic')[i]} onClose={() => setOpen(undefined)} />}
    </div>
  )
}

/** One of the small ones below a picture. */
function Small({ image }: { image: PictureRef }) {
  const { url } = usePicture(image, 480)
  return url ? <img src={url} alt="" draggable={false} decoding="async" /> : null
}

/** Less than this is a hand that is not quite still, not a drag. */
const HOLDS = 4

/**
 * The same view before and after: one laid over the other, and a line between them that is dragged to one side or the
 * other from anywhere on the picture, or moved with the arrows. A touch opens the side it falls on.
 */
function Over({ images, label }: { images: PictureRef[]; label: string }) {
  const frame = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(50)
  const [open, setOpen] = useState<number>()
  /** Where the hand went down; once it has set off, where the line is. */
  const hand = useRef<{ x: number; at?: number } | undefined>(undefined)
  const dragged = useRef(false)
  /** The line goes with the hand without drawing the piece again; where it is left is kept when it is let go. */
  const move = (e: PointerEvent) => {
    const held = hand.current
    const el = frame.current
    if (!held || !el || (held.at === undefined && Math.abs(e.clientX - held.x) < HOLDS)) return
    if (held.at === undefined) {
      dragged.current = true
      el.setPointerCapture(e.pointerId)
      // From wherever it was taken, the line comes to the hand, and from there it goes with it.
      el.setAttribute('data-goes', '')
      setTimeout(() => el.removeAttribute('data-goes'), 160)
    }
    const { left, width } = el.getBoundingClientRect()
    held.at = Math.max(0, Math.min(100, ((e.clientX - left) / width) * 100))
    el.style.setProperty('--split', `${held.at.toFixed(2)}%`)
  }
  const up = () => {
    if (hand.current?.at !== undefined) setAt(hand.current.at)
    hand.current = undefined
  }
  const keys = (e: KeyboardEvent) => {
    const to = { ArrowLeft: at - 5, ArrowDown: at - 5, ArrowRight: at + 5, ArrowUp: at + 5, Home: 0, End: 100 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    e.stopPropagation()
    setAt(Math.max(0, Math.min(100, to)))
  }
  return (
    <figure className="album al-over" aria-label={label}>
      <div
        ref={frame}
        className="al-frame"
        style={{ '--shape': placeOf(ratioOf(images[1]!.px)).toFixed(3), '--own': `${Math.max(...images.map((image) => image.px?.[0] ?? 0)) || 4000}px`, '--split': `${at.toFixed(2)}%` } as CSSProperties}
        onPointerDown={(e) => {
          dragged.current = false
          if (e.button === 0) hand.current = { x: e.clientX }
          // The deck or the row it may be in does not take this drag for its own.
          e.stopPropagation()
        }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onClickCapture={(e) => dragged.current && e.stopPropagation()}
      >
        {/* What is now, and over it what was, up to the line. */}
        {[1, 0].map((i) => (
          <Picture key={i} image={images[i]!} onOpen={() => setOpen(i)} />
        ))}
        <button type="button" role="slider" className="al-line" aria-label={t('visual.cuantoAntes')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at)} aria-valuetext={`${images[0]!.label}: ${Math.round(at)} %`} onKeyDown={keys}>
          <span className="al-knob">
            <ControlArt name="slide" />
          </span>
        </button>
      </div>
      <figcaption>
        {images.map((image, i) => (
          <Words key={i} image={image} />
        ))}
      </figcaption>
      {open !== undefined && <PictureViewer images={images} start={open} tile={(i) => frame.current?.querySelectorAll('.pic')[1 - i]} onClose={() => setOpen(undefined)} />}
    </figure>
  )
}

/** The pictures Faro shows her, by what they are for (`mode`). `over`: a before and an after are the same view. */
export function Gallery({ images, label, mode = 'resource', over = false, sheet = false }: { images: GalleryImage[]; label: string; mode?: GalleryMode; over?: boolean; sheet?: boolean }) {
  const pictures = images.map(({ image, label: name, ...said }): PictureRef => ({ id: image, label: labelOf(name), ...said }))
  const several = mode === 'proof' && pictures.length > 1
  // A few pictures of a phone, or on a sheet, are seen all at once.
  const together = sheet || (pictures.length <= FEW && pictures.every((p) => (ratioOf(p.px) ?? 1) < 0.85))
  if (several && !together) return <Steps images={pictures} label={label} />
  if (mode !== 'compare') return <Album images={pictures} label={label} numbered={several} sheet={sheet} />
  const named = pictures.map((p, i) => ({ ...p, label: p.label ?? t(i ? 'visual.despues' : 'visual.antes') }))
  return over && named.length === 2 ? <Over images={named} label={label} /> : <Album images={named} label={label} sheet={sheet} />
}
