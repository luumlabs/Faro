import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { PictureSide } from '../../../shared/picture-sides.ts'
import { placeOf, ratioOf } from '../components/chat/visual/album.ts'
import { t } from '../i18n/index.ts'
import { useMedia } from './hooks.ts'
import { useNear } from './print.ts'
import { PictureViewer } from './Viewer.tsx'
import '../styles/pictures.css'

/*
 * A picture in the conversation. The Mac's images need the auth header, so they are never an <img src> to the
 * server: they are fetched and shown as object URLs, held while on screen and released after (api/media-cache.ts).
 * On the page it is a copy as large as it is shown; the picture itself comes when it is seen large (chat/Viewer.tsx).
 * One she has just attached is shown from its own data until the server has it.
 *
 * Its place is kept from the start, so a picture that arrives late moves nothing below it.
 *
 * Every picture here is one of the conversation's own, by its id: a picture from the web was fetched, checked and
 * kept by the Mac (server/src/services/link-preview.ts) before it got one. Nothing is ever asked of another site.
 */

export interface PictureRef {
  id: string
  /** Its width and height in pixels, when it is known before it arrives. */
  px?: [width: number, height: number]
  /** Hers, before the server has it: the picture's own data. */
  preview?: string
  /** Which one it is of those beside it ("Antes", "Después", "2"). */
  label?: string
  /** What is said under it. */
  caption?: string
  /** Brief editorial explanation shown alongside the caption. */
  detail?: string
  /** Where it comes from: the site of a picture of the web or of a page Faro pictured, or the app of its window. */
  site?: string
  /** Faro took it of what it had in front of it. */
  shot?: boolean
  /** A photo Faro handed her: the name it leaves with when she keeps it. */
  name?: string
}

/** A picture's address on this device while it is on screen: hers from its own data until the Mac's copy arrives. */
export function usePicture(image: PictureRef | undefined, side?: PictureSide, on = true): { url?: string; failed: boolean } {
  // Hers before the server has it has no id to fetch (`local:…`). Once it has, the picture she attached stays on
  // screen until the Mac's copy arrives: the thumbnail never blinks when her bubble becomes the stored one.
  const media = useMedia(!on || image?.id.startsWith('local:') ? undefined : image?.id, side)
  return { url: media.url ?? image?.preview, failed: media.failed }
}

/** The edge of a square of 100 with corners of `round`, drawn from its top left corner clockwise. */
const edgeOf = (round: number) => {
  const a = 2
  const b = 98
  const r = Math.max(0, Math.min(48, round))
  const turn = (x: number, y: number) => ['A', r, r, 0, 0, 1, x, y]
  return ['M', a + r, a, 'H', b - r, ...turn(b, a + r), 'V', b - r, ...turn(b - r, b), 'H', a + r, ...turn(a, b - r), 'V', a + r, ...turn(a + r, a), 'Z'].join(' ')
}

/**
 * A picture on its way to the Mac: a point of the lamp's light going round its edge, with a wake fading behind it. It
 * is the only colour there; the picture itself waits in ink and takes its colours when it has arrived (pictures.css
 * `.pic-way`). `round`: its corners, in hundredths of its side.
 */
export function PictureWay({ round = 12.5 }: { round?: number }) {
  const edge = edgeOf(round)
  return (
    <svg className="pic-way" viewBox="0 0 100 100" aria-hidden="true">
      <path className="pic-way-far" d={edge} pathLength={100} />
      <path className="pic-way-wake" d={edge} pathLength={100} />
      <path className="pic-way-near" d={edge} pathLength={100} />
      <path className="pic-way-light" d={edge} pathLength={100} />
    </svg>
  )
}

/** True once `on` has lasted `ms`: what is over in a moment is never drawn as waiting. */
function useLasting(on: boolean, ms: number): boolean {
  const [lasting, setLasting] = useState(false)
  useEffect(() => {
    if (!on) return setLasting(false)
    const timer = setTimeout(() => setLasting(true), ms)
    return () => clearTimeout(timer)
  }, [on, ms])
  return on && lasting
}

/** How long her message may be on its way before its pictures are drawn as travelling. */
const TRAVELS_AFTER_MS = 320

/**
 * A picture in its place on the page, and a touch to see it large. `side`: how large a copy it needs. `row`: the row
 * that slides it in, when it is in one. `travelling`: hers, in a message that has not reached the Mac yet.
 */
export function Picture({ image, side = 1440, row, hers = false, travelling = false, onOpen, onShape }: { image: PictureRef; side?: PictureSide; row?: string; hers?: boolean; travelling?: boolean; onOpen?: () => void; onShape?: (ratio: number) => void }) {
  const tile = useRef<HTMLButtonElement>(null)
  const { url, failed } = usePicture(image, side, useNear(tile, row))
  const label = [image.label, image.caption].filter(Boolean).join(': ') || t('chat.verImagen')
  // A message that only names its pictures crosses in a moment; one that carries them takes as long as they do. Past
  // that moment they wait in ink with the light going round them, and take their colours when the Mac has them.
  const travels = useLasting(travelling, TRAVELS_AFTER_MS)
  return (
    <button ref={tile} type="button" className={`pic${hers ? ' hers' : ''}${url ? ' ready' : ''}${travels ? ' travels' : ''}`} disabled={!url} onClick={onOpen} aria-label={label} aria-busy={travels || undefined}>
      {url ? (
        <img
          src={url}
          decoding="async"
          alt=""
          draggable={false}
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget
            if (w > 0 && h > 0) onShape?.(w / h)
          }}
        />
      ) : (
        failed && <span className="pic-none">{t('chat.imagenNoDisponible')}</span>
      )}
      {travels && <PictureWay />}
    </button>
  )
}

/**
 * The pictures of one of her messages, small, and the viewer for the one she opens. One she sends alone is seen whole,
 * with its shape.
 */
export function HerPictures({ images, travelling = false }: { images: PictureRef[]; travelling?: boolean }) {
  const [open, setOpen] = useState<number>()
  const [seen, setSeen] = useState<number>()
  const box = useRef<HTMLDivElement>(null)
  if (!images.length) return null
  const shape = images.length === 1 ? (ratioOf(images[0]!.px) ?? seen) : undefined
  return (
    <div ref={box} className="pics hers" style={shape ? ({ '--shape': placeOf(shape).toFixed(3) } as CSSProperties) : undefined} data-alone={shape ? '' : undefined}>
      {images.map((image, i) => (
        <Picture key={i} image={image} side={shape ? 1440 : 480} hers travelling={travelling} onOpen={() => setOpen(i)} onShape={images.length === 1 ? setSeen : undefined} />
      ))}
      {open !== undefined && <PictureViewer images={images} start={open} tile={(i) => box.current?.querySelectorAll('.pic')[i]} onClose={() => setOpen(undefined)} />}
    </div>
  )
}
