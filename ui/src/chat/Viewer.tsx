import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api/store.ts'
import { nativeSaves } from '../api/keep-file.ts'
import { platform } from '../api/platform.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { keptName } from '../components/chat/attach.ts'
import { pageAt, pageForKey } from '../components/chat/carousel.ts'
import { ratioOf } from '../components/chat/visual/album.ts'
import { atRest, bound, pinched, REST, zoomAt, ZOOM_TAP, type Pinch, type View } from '../components/chat/zoom.ts'
import { stillNow } from '../components/explore/motion.ts'
import { t } from '../i18n/index.ts'
import { useLayer } from './layer.ts'
import { usePicture, type PictureRef } from './Picture.tsx'
import { sendOut, sharesFiles } from './send-out.ts'
import '../styles/viewer.css'

/*
 * The pictures seen large, over the conversation. The one she touches comes up from its place on the page and goes back
 * to it; from there she slides to the others with a finger (the browser's own scrolling, with its inertia), with the
 * arrows, or by the small ones below. Each can be magnified. A finger that takes it away, Esc, the cross or a touch
 * outside the picture puts it back.
 */

const distance = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)

/** How far, or how fast (px a ms), a picture is taken for it to go. */
const PULLED = 110
const FLICKED = 0.55

interface Pull {
  /** It follows the finger: how far it has been taken. */
  move: (dx: number, dy: number) => void
  /** Let go: it leaves, or goes back to its place. */
  end: (leaves: boolean) => void
}

/**
 * One picture of the viewer, magnified and moved by her fingers: two fingers pinch it, one drags it while it is
 * magnified and takes it away while it is not, two taps (or two clicks, or the trackpad's pinch) bring it close and put
 * it back. The numbers are components/chat/zoom.ts; here touches become those numbers and those numbers a transform.
 */
function Zoomable({ image, active, pull, onZoom, onUrl, onSeen }: { image: PictureRef; active: boolean; pull: Pull; onZoom: (zoomed: boolean) => void; onUrl: (url: string | undefined) => void; onSeen: () => void }) {
  // The copy of the page is here at once; the picture itself takes its place when it arrives.
  const copy = usePicture(image, 1440)
  const whole = usePicture(image)
  const url = whole.url ?? copy.url
  const shape = ratioOf(image.px)
  const box = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const view = useRef<View>(REST)
  const ways = useRef({ pull, onZoom })
  ways.current = { pull, onZoom }

  const show = (next: View, gently: boolean) => {
    const el = img.current
    const frame = box.current
    if (!el || !frame) return
    const v = bound(next, { w: frame.clientWidth, h: frame.clientHeight }, { w: el.offsetWidth, h: el.offsetHeight })
    const was = view.current.scale > 1
    view.current = v
    el.classList.toggle('gently', gently)
    el.style.transform = v.scale === 1 ? '' : `translate(${v.x}px, ${v.y}px) scale(${v.scale})`
    if (v.scale > 1 !== was) ways.current.onZoom(v.scale > 1)
  }
  // The one being looked at says where it is, once it is the picture itself; one she slid away from goes back to rest.
  useEffect(() => {
    if (active) onUrl(whole.url)
    else show(REST, false)
  }, [active, whole.url])

  useEffect(() => {
    const frame = box.current
    if (!frame) return
    /** A point of the screen, measured from the centre of the box. */
    const from = (x: number, y: number) => {
      const r = frame.getBoundingClientRect()
      return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 }
    }
    const toggle = (x: number, y: number) => {
      const p = from(x, y)
      show(view.current.scale > 1 ? REST : zoomAt(view.current, ZOOM_TAP, p.x, p.y), true)
    }
    let pinch: Pinch | undefined
    let drag: { x: number; y: number; view: View } | undefined
    /** A finger on a picture at rest: up or down, it takes it away; to the side, the browser slides the strip. */
    let away: { x: number; y: number; at: number; last: number; speed: number; on: boolean } | undefined
    let tapped = 0
    let moved = false
    let touched = 0
    const letGo = () => {
      if (away?.on) ways.current.pull.end(false)
      away = undefined
    }
    const onStart = (e: TouchEvent) => {
      moved = e.touches.length > 1
      if (e.touches.length === 2) {
        letGo()
        const [a, b] = [e.touches[0]!, e.touches[1]!]
        const c = from((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
        pinch = { view: view.current, distance: distance(a, b), cx: c.x, cy: c.y }
        drag = undefined
        e.preventDefault()
      } else if (e.touches.length === 1) {
        const { clientX: x, clientY: y } = e.touches[0]!
        if (view.current.scale > 1) drag = { x, y, view: view.current }
        else away = { x, y, at: e.timeStamp, last: 0, speed: 0, on: false }
      }
    }
    const onMove = (e: TouchEvent) => {
      if (pinch && e.touches.length === 2) {
        const [a, b] = [e.touches[0]!, e.touches[1]!]
        const c = from((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
        e.preventDefault()
        show(pinched(pinch, distance(a, b), c.x, c.y), false)
      } else if (drag && e.touches.length === 1) {
        const dx = e.touches[0]!.clientX - drag.x
        const dy = e.touches[0]!.clientY - drag.y
        if (Math.abs(dx) + Math.abs(dy) > 6) moved = true
        e.preventDefault()
        show({ ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy }, false)
      } else {
        moved = true
        if (!away || e.touches.length !== 1) return
        const dx = e.touches[0]!.clientX - away.x
        const dy = e.touches[0]!.clientY - away.y
        if (!away.on) {
          if (Math.hypot(dx, dy) < 8) return
          if (Math.abs(dx) > Math.abs(dy)) {
            away = undefined
            return
          }
          away.on = true
        }
        away.speed = (dy - away.last) / Math.max(1, e.timeStamp - away.at)
        away.last = dy
        away.at = e.timeStamp
        e.preventDefault()
        ways.current.pull.move(dx, dy)
      }
    }
    const onEnd = (e: TouchEvent) => {
      touched = e.timeStamp
      pinch = undefined
      if (away?.on && !e.touches.length) ways.current.pull.end(Math.abs(away.last) > PULLED || (Math.abs(away.speed) > FLICKED && away.speed * away.last > 0))
      away = undefined
      // One finger left of two goes on dragging from where it is.
      drag = e.touches.length === 1 && view.current.scale > 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, view: view.current } : undefined
      if (e.touches.length) return
      if (atRest(view.current) && view.current.scale !== 1) show(REST, true)
      if (moved || e.changedTouches.length !== 1) return
      if (e.timeStamp - tapped < 320) {
        tapped = 0
        e.preventDefault()
        toggle(e.changedTouches[0]!.clientX, e.changedTouches[0]!.clientY)
      } else tapped = e.timeStamp
    }
    // The browser took the finger to slide the strip: the picture stays where it was.
    const onCancel = () => {
      letGo()
      pinch = undefined
      drag = undefined
    }
    // A mouse: two clicks bring it close, a drag moves it, the trackpad's pinch (a wheel with ctrl) magnifies it.
    const onDouble = (e: MouseEvent) => {
      if (e.timeStamp - touched > 600) toggle(e.clientX, e.clientY)
    }
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const p = from(e.clientX, e.clientY)
      show(zoomAt(view.current, view.current.scale * Math.exp(-e.deltaY / 100), p.x, p.y), false)
    }
    let held: { x: number; y: number; view: View } | undefined
    const onDown = (e: MouseEvent) => {
      if (e.button === 0 && view.current.scale > 1) held = { x: e.clientX, y: e.clientY, view: view.current }
    }
    const onDrag = (e: MouseEvent) => {
      if (held) show({ ...held.view, x: held.view.x + e.clientX - held.x, y: held.view.y + e.clientY - held.y }, false)
    }
    const onUp = () => (held = undefined)
    frame.addEventListener('touchstart', onStart, { passive: false })
    frame.addEventListener('touchmove', onMove, { passive: false })
    frame.addEventListener('touchend', onEnd, { passive: false })
    frame.addEventListener('touchcancel', onCancel)
    frame.addEventListener('dblclick', onDouble)
    frame.addEventListener('wheel', onWheel, { passive: false })
    frame.addEventListener('mousedown', onDown)
    window.addEventListener('mousemove', onDrag)
    window.addEventListener('mouseup', onUp)
    return () => {
      frame.removeEventListener('touchstart', onStart)
      frame.removeEventListener('touchmove', onMove)
      frame.removeEventListener('touchend', onEnd)
      frame.removeEventListener('touchcancel', onCancel)
      frame.removeEventListener('dblclick', onDouble)
      frame.removeEventListener('wheel', onWheel)
      frame.removeEventListener('mousedown', onDown)
      window.removeEventListener('mousemove', onDrag)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  return (
    <div ref={box} className="pv-box" data-shaped={shape ? '' : undefined} style={shape ? ({ '--shape': shape.toFixed(4), '--own': `${image.px![0]}px` } as CSSProperties) : undefined}>
      {url ? (
        <img ref={img} src={url} alt="" draggable={false} onLoad={active ? onSeen : undefined} onClick={(e) => e.stopPropagation()} />
      ) : (
        copy.failed && whole.failed && <span className="pic-none">{t('chat.imagenNoDisponible')}</span>
      )}
    </div>
  )
}

/** One of the small ones below, to go to it. */
function Mini({ image, at, n, total, onGo }: { image: PictureRef; at: boolean; n: number; total: number; onGo: () => void }) {
  const { url } = usePicture(image, 480)
  return (
    <button type="button" aria-label={t('chat.imagenDe', { n, total })} aria-pressed={at} onClick={onGo}>
      {url && <img src={url} alt="" draggable={false} />}
    </button>
  )
}

/** Past these the small ones below would be a second gallery to look through. */
const MINIS_MAX = 24

/** «faro-imagen.jpg»: a name for a picture that leaves the app. */
const fileName = (type: string) => `faro-${t('chat.imagen').toLowerCase()}.${{ 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }[type] ?? 'jpg'}`

/**
 * A picture's bytes from its address on this device: one of the Mac's from where it is held (api/media-cache.ts), hers
 * before the server has it from her own data. Never fetched back: the page's rules refuse it (connect-src), and the
 * share sheet must be asked for within the tap.
 */
function pictureBytes(url: string): Blob | undefined {
  let held: Blob | undefined
  try {
    held = api().mediaBlob(url)
  } catch {}
  if (held) return held
  const data = /^data:([^;,]+);base64,(.*)$/.exec(url)
  return data ? new Blob([Uint8Array.from(atob(data[2]!), (c) => c.charCodeAt(0))], { type: data[1] }) : undefined
}

/** A picture on screen, handed on (sendOut); it fails when its bytes are not here or it could not leave. */
const sendPicture = (url: string, name?: string): Promise<void> => {
  const blob = pictureBytes(url)
  // Never shown: the button says it in the person's language.
  return blob ? sendOut(blob, name ? keptName(name, blob.type) : fileName(blob.type)) : Promise.reject(new Error(''))
}

interface ViewerWays {
  images: PictureRef[]
  start?: number
  /** Where a picture is on the page, for it to come from there and go back. */
  tile?: (i: number) => Element | null | undefined
  /** The one being looked at has changed: what shows one at a time goes to it too. */
  onTurn?: (i: number) => void
  onClose: () => void
}

export function PictureViewer({ images, start = 0, tile, onTurn, onClose }: ViewerWays) {
  const layer = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLOListElement>(null)
  const minis = useRef<HTMLDivElement>(null)
  const foot = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState(Math.min(start, images.length - 1))
  const [zoomed, setZoomed] = useState(false)
  const [url, setUrl] = useState<string>()
  const [unsent, setUnsent] = useState<number>()
  const at = useRef(index)
  at.current = index
  const many = images.length > 1
  const shares = sharesFiles()

  const seen = () => strip.current?.children[at.current]?.querySelector<HTMLImageElement>('img')
  /** What the picture looks like where it is on the page: over its place, as large as there and cut as it is there. */
  const inPlace = (img: HTMLElement): Keyframe | undefined => {
    const place = tile?.(at.current)
    const there = place?.getBoundingClientRect()
    const held = { transform: img.style.transform, translate: img.style.translate, scale: img.style.scale }
    Object.assign(img.style, { transform: '', translate: '', scale: '' })
    const now = img.getBoundingClientRect()
    Object.assign(img.style, held)
    if (!place || !there?.width || !now.width || there.bottom < 0 || there.top > window.innerHeight) return undefined
    const scale = Math.max(there.width / now.width, there.height / now.height)
    const cut = (whole: number, part: number) => `${Math.max(0, (whole - part / scale) / 2).toFixed(1)}px`
    const round = Number.parseFloat(getComputedStyle(place).borderTopLeftRadius) || 0
    return {
      transform: `translate(${there.left + there.width / 2 - now.left - now.width / 2}px, ${there.top + there.height / 2 - now.top - now.height / 2}px) scale(${scale})`,
      clipPath: `inset(${cut(now.height, there.height)} ${cut(now.width, there.width)} round ${(round / scale).toFixed(1)}px)`,
    }
  }
  /** As it is seen large, magnified or taken by a finger if it is. */
  const large = (img: HTMLElement): Keyframe => ({ transform: img.style.transform || 'none', clipPath: `inset(0px 0px round ${getComputedStyle(img).borderTopLeftRadius || '0px'})` })

  const came = useRef(false)
  const come = () => {
    const img = seen()
    if (came.current || !img) return
    came.current = true
    layer.current?.setAttribute('data-come', '')
    const from = stillNow() ? undefined : inPlace(img)
    if (from) img.animate([from, large(img)], { duration: 340, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' })
  }
  const leave = () => {
    const el = layer.current
    if (!el || el.hasAttribute('data-leaving')) return
    if (stillNow()) return onClose()
    el.setAttribute('data-leaving', '')
    const img = seen()
    const to = img && inPlace(img)
    if (!img || !to) return void setTimeout(onClose, 180)
    img.animate([{ ...large(img), translate: img.style.translate || '0px', scale: img.style.scale || '1' }, { ...to, translate: '0px', scale: '1' }], { duration: 260, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)', fill: 'forwards' })
    setTimeout(onClose, 250)
  }
  const pull: Pull = {
    move: (dx, dy) => {
      const img = seen()
      if (!img || layer.current?.hasAttribute('data-leaving')) return
      const far = Math.min(1, Math.abs(dy) / 420)
      img.style.transition = 'none'
      img.style.translate = `${dx}px ${dy}px`
      img.style.scale = String(1 - far * 0.16)
      layer.current?.style.setProperty('--gone', far.toFixed(3))
      layer.current?.setAttribute('data-pulled', '')
    },
    end: (leaves) => {
      if (leaves) return leave()
      layer.current?.style.removeProperty('--gone')
      layer.current?.removeAttribute('data-pulled')
      const img = seen()
      if (img) Object.assign(img.style, { transition: '', translate: '', scale: '' })
    },
  }

  const go = (i: number) => {
    const el = strip.current
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: stillNow() ? 'instant' : 'smooth' })
  }
  useLayoutEffect(() => {
    const el = strip.current
    if (el) el.scrollLeft = index * el.clientWidth
    // The picture has the room the words and the small ones leave it.
    const below = foot.current
    if (!below) return
    const room = () => layer.current?.style.setProperty('--foot', `${below.offsetHeight}px`)
    room()
    const size = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(room)
    size?.observe(below)
    return () => size?.disconnect()
  }, [])
  useLayer(layer, leave, {
    focus: '.pv-close',
    keys: (key) => {
      const to = pageForKey(key, at.current, images.length)
      if (to === undefined) return false
      go(to)
      return true
    },
  })
  useEffect(() => {
    onTurn?.(index)
    const mini = minis.current?.children[index] as HTMLElement | undefined
    if (mini) minis.current!.scrollTo({ left: mini.offsetLeft - (minis.current!.clientWidth - mini.offsetWidth) / 2, behavior: stillNow() ? 'instant' : 'smooth' })
    const place = tile?.(index)
    if (!place) return
    // Its place on the page is empty meanwhile, as if it had been picked up from there; a shelf slides until it is in sight.
    place.setAttribute('data-lifted', '')
    const row = place.closest('.shelf-row')
    if (row) {
      const [a, b] = [place.getBoundingClientRect(), row.getBoundingClientRect()]
      if (a.left < b.left || a.right > b.right) row.scrollLeft += a.left + a.width / 2 - b.left - b.width / 2
    }
    return () => place.removeAttribute('data-lifted')
  }, [index])

  // A picture that could not leave says so, until it is tried again or another one is shown.
  if (unsent !== undefined && unsent !== index) setUnsent(undefined)
  const keeps = t(shares ? 'chat.compartirImagen' : 'chat.guardarImagen')
  const says = images.some((image) => image.label || image.caption || image.site || image.detail)
  // On <body>: nothing it sits in (a row that rises, a scroller) may clip or move it.
  return createPortal(
    <div ref={layer} className="pic-viewer" role="dialog" aria-modal="true" aria-label={t('chat.imagen')} data-modal>
      <div className="pv-ground" aria-hidden="true" />
      <ol
        ref={strip}
        className={`pv-strip${zoomed ? ' locked' : ''}`}
        onScroll={(e) => setIndex(pageAt(e.currentTarget.scrollLeft, e.currentTarget.clientWidth, images.length))}
      >
        {images.map((image, i) => (
          <li key={i} className="pv-page" aria-label={many ? t('chat.imagenDe', { n: i + 1, total: images.length }) : undefined} aria-hidden={i !== index} onClick={zoomed ? undefined : leave}>
            {/* Only the one on screen and its neighbours hold their picture. */}
            {Math.abs(i - index) <= 1 && <Zoomable image={image} active={i === index} pull={pull} onZoom={setZoomed} onUrl={setUrl} onSeen={come} />}
          </li>
        ))}
      </ol>
      <div className="pv-top">
        {many && (
          <span className="pv-count" aria-hidden="true">
            {index + 1} / {images.length}
          </span>
        )}
        <span className="pv-unsent" role="status">
          {unsent === index && t(shares ? 'chat.imagenNoCompartida' : 'chat.imagenNoGuardada')}
        </span>
        {(shares || platform !== 'mobile' || nativeSaves()) && (
          <button type="button" className="pv-act pv-send" disabled={!url} aria-label={keeps} title={keeps} onClick={() => url && sendPicture(url, images[index]?.name).then(() => setUnsent(undefined), () => setUnsent(index))}>
            <ControlArt name={shares ? 'share' : 'keep'} />
          </button>
        )}
        <button type="button" className="pv-act pv-close" aria-label={t('chat.cerrar')} title={t('chat.cerrar')} onClick={leave}>
          <ControlArt name="close" />
        </button>
      </div>
      {many && (
        <>
          <button type="button" className="pv-act pv-turn pv-prev" aria-label={t('chat.anterior')} disabled={index === 0} onClick={() => go(index - 1)}>
            <ControlArt name="prev" />
          </button>
          <button type="button" className="pv-act pv-turn pv-next" aria-label={t('chat.siguiente')} disabled={index === images.length - 1} onClick={() => go(index + 1)}>
            <ControlArt name="next" />
          </button>
        </>
      )}
      <div ref={foot} className="pv-foot">
        {/* All of them in one place, only the one she looks at to be seen: the picture above keeps its size from one to the next. */}
        {says && (
          <div className="pv-said">
            {images.map((image, i) => {
              const headline = [image.caption, image.site].filter(Boolean).join(' · ')
              return (
                <p key={i} className="pv-words selectable" aria-hidden={i !== index || undefined}>
                  {image.label && <span className="pv-label">{image.label}</span>}
                  {headline && <span className="pv-caption">{headline}</span>}
                  {image.detail && <span className="pv-detail">{image.detail}</span>}
                </p>
              )
            })}
          </div>
        )}
        {many && images.length <= MINIS_MAX && (
          <div ref={minis} className="pv-minis">
            {images.map((image, i) => (
              <Mini key={i} image={image} at={i === index} n={i + 1} total={images.length} onGo={() => go(i)} />
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
