import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { platform } from '../api/platform.ts'
import { api, getState, useStore } from '../api/store.ts'
import { keepNatively, nativeKeep, nativeSaves } from '../api/keep-file.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { clock, docKind, keptName, shortName, sizeParts, type DocRef } from '../components/chat/attach.ts'
import { ratioOf } from '../components/chat/visual/album.ts'
import type { FileCard } from '../components/chat/visual/types.ts'
import { num } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import { Album } from './Album.tsx'
import { useMedia } from './hooks.ts'
import { useLayer } from './layer.ts'
import type { PictureRef } from './Picture.tsx'
import { sendOut, sharesFiles } from './send-out.ts'
import '../styles/viewer.css'

/*
 * The files that go through the conversation: the documents she attaches, and what Faro hands her (a photo, a video, a
 * sound, a document), each shown as what it is and with one thing to do with it, which is to keep it.
 */

/**
 * A document in the conversation: its kind drawn, its name (cut in the middle, whole on hover) and its size. It is
 * a label, not a door: the file stays on the Mac and nothing here opens it.
 */
export function DocChip({ doc }: { doc: DocRef }) {
  return (
    <span className="doc" title={doc.name}>
      <ChatIcon name={doc.kind === 'sheet' ? 'table' : 'doc'} size={18} />
      <span className="doc-name">{shortName(doc.name)}</span>
      {doc.size > 0 && <span className="doc-size">{sizeWords(doc.size)}</span>}
    </span>
  )
}

/** The documents of one of her messages. */
export function Docs({ docs }: { docs: DocRef[] }) {
  if (!docs.length) return null
  return (
    <ul className="docs" aria-label={t('chat.adjuntos')}>
      {docs.map((doc, i) => (
        <li key={doc.id ?? i}>
          <DocChip doc={doc} />
        </li>
      ))}
    </ul>
  )
}

/** «PDF», «DOCX»: a file's kind as its name ends. */
const kindWord = (name: string) => /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1]?.toUpperCase() ?? ''

/** «240 KB», «1,2 MB», «1,4 GB». */
const sizeWords = (bytes: number) => {
  const size = sizeParts(bytes)
  return t(size.unit === 'kb' ? 'chat.tamanoKb' : size.unit === 'mb' ? 'chat.tamanoMb' : 'chat.tamanoGb', { n: num(size.n, 1) })
}

type Keeping = 'idle' | 'busy' | 'failed' | 'ready'

/** How keeping a file goes, and the tap that keeps it: what a card and its large view both show. */
interface Keeper {
  state: Keeping
  part?: number
  keep: () => void
}

/** Where a file Faro handed her is on the Mac, fetched with her token: a document, a video or a sound by its file, a photo by its picture. */
const keptPath = (item: FileCard) => (item.file ? `/api/files/${item.file}` : item.image ? `/api/media/${item.image}` : undefined)

/**
 * Keeping a file Faro handed her: fetched from the Mac with her token when she asks for it, with how much has come (a
 * video takes a while over the tunnel), and then hers by her hand. On the iPhone and the iPad the system does it
 * (api/keep-file.ts): straight to a file, never through the page's memory, then its share sheet (Save Video, Save to
 * Files…). Elsewhere it comes into the page and leaves by sendOut: a saved file on the Mac, the page's share sheet
 * where an older app has no native one. It leaves under its name, with the extension of what it is (keptName). Its
 * bytes never become a page here.
 */
function useKeep(item: FileCard): Keeper {
  const [state, setState] = useState<Keeping>('idle')
  const [part, setPart] = useState<number>()
  // The file, once downloaded and refused by the share sheet (it took longer than a tap's ~5 s): the next tap shares it at once.
  const kept = useRef<Blob | undefined>(undefined)
  const path = keptPath(item)
  const name = keptName(item.name, item.mime)
  const keep = () => {
    if (!path || state === 'busy') return
    if (nativeKeep()) {
      setState('busy')
      setPart(undefined)
      keepNatively(() => api().fileRequest(path), name, (p) => setPart(Math.floor(p * 100))).then(
        () => setState('idle'),
        () => setState('failed'),
      )
      return
    }
    const ready = state === 'ready' ? kept.current : undefined
    setState('busy')
    setPart(undefined)
    // With the bytes already here, the share is called inside this very tap (no awaiting before it).
    const sent = ready
      ? sendOut(ready, name)
      : api()
          .download(path, (p) => setPart(Math.floor(p * 100)))
          .then((bytes) => {
            const blob = new Blob([bytes], { type: item.mime })
            kept.current = blob
            return sendOut(blob, name)
          })
    sent.then(
      () => {
        kept.current = undefined
        setState('idle')
      },
      (e: unknown) => setState(kept.current && (e as { name?: string })?.name === 'NotAllowedError' ? 'ready' : 'failed'),
    )
  }
  return { state, part, keep }
}

/** What a card says under a file's name while it is kept: how much has come, that it is ready, or that it failed. */
function keepingWords(state: Keeping, part: number | undefined, failed: string): string | undefined {
  if (state === 'failed') return failed
  if (state === 'ready') return t('chat.archivoListo')
  if (state === 'busy' && part !== undefined) return t('chat.descargando', { n: part })
  return undefined
}

/**
 * Where a video or a sound of the Mac plays from in `el` (api/client.ts mediaLink: an address of that one file that
 * works for some minutes), and what its element does with it: when the address stops working (its minutes are over,
 * the iPhone's tunnel moved, the Mac started again) a new one is asked for and it goes on from where it was, playing
 * if it was. Three failures in a minute, or no address at all, leave it failed until the connection comes back.
 * `first`: an address already in hand (the card's, for the large view), so the player has it in the very tap.
 */
function usePlayer(el: RefObject<HTMLMediaElement | null>, fileId: string | undefined, first?: string, from?: { at: number; playing: boolean }) {
  const [link, setLink] = useState<{ url?: string; failed: boolean; stale?: boolean }>({ url: first, failed: false })
  const [again, setAgain] = useState(0)
  const tries = useRef<number[]>([])
  const resume = useRef(from)
  const epoch = useStore((s) => s.connectionEpoch)
  const online = useStore((s) => s.conn === 'online')
  const held = useRef(link)
  held.current = link
  useEffect(() => {
    if ((link.failed || link.stale) && online) setAgain((n) => n + 1)
  }, [epoch])
  // On the iPhone the tunnel moves to a fresh port every time the app comes back, and iOS may give the old one to
  // another app: an address made before is never asked again. Going away lets it go, and the player with it (where it
  // was is kept); back in front a new one is asked for, now or as soon as the connection is back.
  useEffect(() => {
    if (platform !== 'mobile') return
    const moved = () => {
      if (document.visibilityState === 'hidden') {
        const media = el.current
        if (media?.getAttribute('src')) {
          resume.current = { at: media.currentTime, playing: false }
          media.removeAttribute('src')
          media.load()
        }
        setLink((l) => (l.url ? { failed: false, stale: true } : l))
      } else if (held.current.stale && getState().conn === 'online') setAgain((n) => n + 1)
    }
    document.addEventListener('visibilitychange', moved)
    return () => document.removeEventListener('visibilitychange', moved)
  }, [])
  useEffect(() => {
    if (!fileId || (first && !again)) return
    let alive = true
    let client: ReturnType<typeof api>
    try {
      client = api()
    } catch {
      setLink((l) => ({ url: l.url, failed: true }))
      return
    }
    client.mediaLink(fileId).then(
      (url) => alive && setLink({ url, failed: false }),
      () => alive && setLink((l) => ({ url: l.url, failed: true })),
    )
    return () => {
      alive = false
    }
  }, [fileId, again])
  const onError = () => {
    const media = el.current
    if (!media?.getAttribute('src')) return
    const now = Date.now()
    tries.current = tries.current.filter((at) => now - at < 60_000)
    if (tries.current.length >= 3) return setLink((l) => ({ ...l, failed: true }))
    tries.current.push(now)
    resume.current = { at: media.currentTime, playing: !media.paused }
    setAgain((n) => n + 1)
  }
  const onLoaded = () => {
    const media = el.current
    const r = resume.current
    resume.current = undefined
    if (!media || !r) return
    if (r.at > 0) media.currentTime = r.at
    if (r.playing) void media.play().catch(() => undefined)
  }
  return { url: link.url, failed: link.failed, onError, onLoaded }
}

/** The shape a video's box takes: its own, within what can be looked at in the column. */
const filmShape = (ratio: number) => Math.min(2.4, Math.max(0.5, ratio))

/**
 * A video Faro handed her: its picture, and it plays right here, inline (the system's own controls: full screen,
 * AirPlay, picture in picture). Under it one line, as a file's row has it: its name, its length and its size on the
 * left; on the right «Verlo en grande», which opens it over the conversation like a photo, from where it was, and
 * «Guardar» or «Compartir», which keeps it. Its box has its shape from the start (its picture's, else 16:9), so
 * nothing below it moves when it arrives.
 */
function VideoCard({ item, leaves, shares }: { item: FileCard; leaves: boolean; shares: boolean }) {
  const video = useRef<HTMLVideoElement>(null)
  const poster = useMedia(item.poster, 1440)
  const player = usePlayer(video, item.file)
  const { state, part, keep } = useKeep(item)
  const [shape, setShape] = useState(() => filmShape(ratioOf(item.px) ?? 16 / 9))
  const [large, setLarge] = useState<{ at: number; playing: boolean }>()
  const fit = (w: number, h: number) => w > 0 && h > 0 && setShape(filmShape(w / h))
  // The shape of its picture, as soon as the picture is here: the iPhone loads nothing of a video before it plays.
  useEffect(() => {
    if (!poster.url) return
    const still = new Image()
    still.onload = () => fit(still.naturalWidth, still.naturalHeight)
    still.src = poster.url
  }, [poster.url])
  const about = keepingWords(state, part, t('chat.archivoNoDisponible')) ?? [item.duration ? clock(item.duration) : '', item.size > 0 ? sizeWords(item.size) : ''].filter(Boolean).join(' · ')
  const open = () => {
    const el = video.current
    const from = { at: el?.currentTime ?? 0, playing: !!el && !el.paused }
    el?.pause()
    setLarge(from)
  }
  return (
    <figure className="film">
      <div className="film-frame" style={{ aspectRatio: String(shape) }}>
        <video
          ref={video}
          src={player.url}
          poster={poster.url}
          controls
          playsInline
          preload="metadata"
          aria-label={item.name}
          onError={player.onError}
          onLoadedMetadata={(e) => {
            fit(e.currentTarget.videoWidth, e.currentTarget.videoHeight)
            player.onLoaded()
          }}
        />
        {player.failed && <span className="film-none">{t('chat.videoNoDisponible')}</span>}
      </div>
      <figcaption className="file-foot">
        <span className="file-words">
          <span className="file-name" title={item.name}>
            {shortName(item.name, 44)}
          </span>
          <span className="file-about">{about}</span>
        </span>
        <span className="file-acts">
          <button type="button" className="round file-big" aria-label={t('chat.verEnGrande')} title={t('chat.verEnGrande')} disabled={!player.url} onClick={open}>
            <ChatIcon name="expand" size={18} />
          </button>
          {leaves && (
            <button type="button" className={`file-act${state === 'busy' ? ' busy' : ''}`} onClick={keep}>
              {t(shares ? 'chat.compartirImagen' : 'chat.guardarImagen')}
            </button>
          )}
        </span>
      </figcaption>
      {large && <VideoViewer item={item} url={player.url} from={large} leaves={leaves} shares={shares} keeping={{ state, part, keep }} onClose={() => setLarge(undefined)} />}
    </figure>
  )
}

/**
 * A video large, over the conversation, as a photo is (chat/Viewer.tsx): from where it was on its card, playing if it
 * was. How keeping it goes is said beside the control that keeps it, as on its card (how much has come, that a second
 * tap shares it). Esc, the cross or a tap outside it puts it away.
 */
function VideoViewer({ item, url, from, leaves, shares, keeping, onClose }: { item: FileCard; url?: string; from: { at: number; playing: boolean }; leaves: boolean; shares: boolean; keeping: Keeper; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  // Asked to play in the tap that opened it: the address is the card's, already here.
  const player = usePlayer(video, item.file, url, { at: from.at, playing: true })
  useLayer(layer, onClose, { focus: '.pv-close' })
  const keeps = t(shares ? 'chat.compartirImagen' : 'chat.guardarImagen')
  return createPortal(
    <div ref={layer} className="pic-viewer film-viewer" role="dialog" aria-modal="true" aria-label={item.name} data-modal onClick={onClose}>
      <div className="pv-ground" aria-hidden="true" />
      <div className="pv-page">
        <div className="pv-box">
          <video ref={video} src={player.url} controls playsInline autoPlay preload="metadata" onClick={(e) => e.stopPropagation()} onError={player.onError} onLoadedMetadata={player.onLoaded} />
          {player.failed && <span className="pic-none">{t('chat.videoNoDisponible')}</span>}
        </div>
      </div>
      <div className="pv-top" onClick={(e) => e.stopPropagation()}>
        <span className="pv-unsent" role="status">
          {keepingWords(keeping.state, keeping.part, t('chat.archivoNoDisponible'))}
        </span>
        {leaves && (
          <button type="button" className="pv-act pv-send" aria-busy={keeping.state === 'busy'} aria-label={keeps} title={keeps} onClick={keeping.keep}>
            <ControlArt name={shares ? 'share' : 'keep'} />
          </button>
        )}
        <button type="button" className="pv-act pv-close" aria-label={t('chat.cerrar')} title={t('chat.cerrar')} onClick={onClose}>
          <ControlArt name="close" />
        </button>
      </div>
      <div className="pv-foot">
        <p className="pv-words selectable">{item.name}</p>
      </div>
    </div>,
    document.body,
  )
}

/**
 * A sound Faro handed her, as a row with its own player: a play button drawn like the icons, a thin line of ink for
 * where it goes (slid with a finger or the arrows), the time in tabular figures. «Guardar» or «Compartir» keeps it.
 */
function SoundRow({ item, leaves, shares }: { item: FileCard; leaves: boolean; shares: boolean }) {
  const audio = useRef<HTMLAudioElement>(null)
  const player = usePlayer(audio, item.file)
  const { state, part, keep } = useKeep(item)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [length, setLength] = useState(item.duration ?? 0)
  const toggle = () => {
    const el = audio.current
    if (!el) return
    if (el.paused) void el.play().catch(() => undefined)
    else el.pause()
  }
  const about = keepingWords(state, part, t('chat.archivoNoDisponible')) ?? (player.failed ? t('chat.audioNoDisponible') : [length ? `${clock(time)} / ${clock(length)}` : '', item.size > 0 ? sizeWords(item.size) : ''].filter(Boolean).join(' · '))
  return (
    <div className="file-card sound">
      <button type="button" className="round sound-play" aria-label={playing ? t('chat.pausar') : t('chat.reproducir')} disabled={!player.url} onClick={toggle}>
        <ChatIcon name={playing ? 'pause' : 'play'} size={18} />
      </button>
      <span className="file-words">
        <span className="file-name" title={item.name}>
          {shortName(item.name, 44)}
        </span>
        <input
          type="range"
          className="sound-line"
          min={0}
          max={length || 1}
          step="any"
          value={Math.min(time, length || 1)}
          disabled={!player.url || !length}
          aria-label={t('chat.porDondeVa')}
          aria-valuetext={`${clock(time)} / ${clock(length)}`}
          style={{ '--done': `${length ? (Math.min(time, length) / length) * 100 : 0}%` } as CSSProperties}
          onChange={(e) => {
            const el = audio.current
            if (el) el.currentTime = Number(e.currentTarget.value)
            setTime(Number(e.currentTarget.value))
          }}
        />
        <span className="file-about">{about}</span>
      </span>
      {leaves && (
        <button type="button" className={`file-act${state === 'busy' ? ' busy' : ''}`} onClick={keep}>
          {t(shares ? 'chat.compartirImagen' : 'chat.guardarImagen')}
        </button>
      )}
      <audio
        ref={audio}
        src={player.url}
        preload="metadata"
        onError={player.onError}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) setLength(e.currentTarget.duration)
          player.onLoaded()
        }}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />
    </div>
  )
}

/**
 * A document Faro handed her (a visual's `files`): its kind drawn, its name, its type and size, and the one thing to
 * do with it. It is fetched from the Mac when she asks for it and leaves by her hand (useKeep): the share sheet on the
 * iPhone and the iPad, a saved file on the Mac. Its bytes never become a page here.
 */
function FileRow({ item, leaves, shares }: { item: FileCard; leaves: boolean; shares: boolean }) {
  const { state, part, keep } = useKeep(item)
  const kind = kindWord(item.name)
  return (
    <button type="button" className={`file-card${state === 'busy' ? ' busy' : ''}`} disabled={!leaves} onClick={keep} title={item.name}>
      <ChatIcon name={docKind(item) === 'sheet' ? 'table' : 'doc'} size={22} />
      <span className="file-words">
        <span className="file-name">{shortName(item.name, 44)}</span>
        <span className="file-about">{keepingWords(state, part, t('chat.archivoNoDisponible')) ?? [kind, item.size > 0 ? sizeWords(item.size) : ''].filter(Boolean).join(' · ')}</span>
      </span>
      {leaves && <span className="file-act">{t(shares ? 'chat.compartirImagen' : 'chat.guardarImagen')}</span>}
    </button>
  )
}

/** What goes under a photo Faro handed her: its name, what it weighs and how to keep it. */
function PhotoFoot({ item, leaves, shares }: { item: FileCard; leaves: boolean; shares: boolean }) {
  const { state, part, keep } = useKeep(item)
  const about = keepingWords(state, part, t('chat.archivoNoDisponible')) ?? (item.size > 0 ? sizeWords(item.size) : '')
  const keeps = t(shares ? 'chat.compartirImagen' : 'chat.guardarImagen')
  return (
    <div className="photo-foot">
      <span className="file-words">
        <span className="file-name" title={item.name}>
          {item.name}
        </span>
        {about && <span className="file-about">{about}</span>}
      </span>
      {leaves && (
        <button type="button" className="photo-keep" aria-busy={state === 'busy'} aria-label={`${keeps}: ${item.name}`} title={keeps} onClick={keep}>
          <ControlArt name={shares ? 'share' : 'keep'} />
        </button>
      )}
    </div>
  )
}

/**
 * The files of one visual: its photos first, as the photos they are (chat/Album.tsx); then, one under another, a video
 * with its player, a sound with its own, and a row for each document.
 */
export function FileCards({ items, label }: { items: FileCard[]; label: string }) {
  // The iPhone's own keeping opens the share sheet; Android's saves where the person picks («Guardar»).
  const shares = (nativeKeep() && !nativeSaves()) || sharesFiles()
  const leaves = shares || nativeKeep() || platform !== 'mobile'
  const photos = items.filter((item) => item.image)
  const rest = items.filter((item) => !item.image)
  return (
    <>
      {photos.length > 0 && (
        <Album
          images={photos.map((item): PictureRef => ({ id: item.image!, px: item.px, name: item.name }))}
          label={rest.length ? t('chat.galeria') : label}
          foot={(i) => <PhotoFoot item={photos[i]!} leaves={leaves} shares={shares} />}
        />
      )}
      {rest.length > 0 && (
        <ul className="files" aria-label={label}>
          {rest.map((item, i) => (
            <li key={i}>
              {item.file && item.mime.startsWith('video/') ? (
                <VideoCard item={item} leaves={leaves} shares={shares} />
              ) : item.file && item.mime.startsWith('audio/') ? (
                <SoundRow item={item} leaves={leaves} shares={shares} />
              ) : (
                <FileRow item={item} leaves={leaves} shares={shares} />
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
