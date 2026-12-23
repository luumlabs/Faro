import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ownWords } from '../api/failed.ts'
import { useLink } from '../api/link.ts'
import { openChat, openTarget } from '../api/notifications.ts'
import type { Folder, Note, Notebook } from '../api/own.ts'
import { haptic, openExternal } from '../api/platform.ts'
import { api, pendingComposerText, requestComposerText, useStore } from '../api/store.ts'
import type { Hand } from '../api/today.ts'
import { AnswerArt } from '../art/AnswerArt.tsx'
import { ControlArt } from '../art/ControlArt.tsx'
import { ViewActiveContext } from '../art/sky-motion.ts'
import { Prose } from '../chat/Prose.tsx'
import { SiteIcon } from '../chat/SiteIcon.tsx'
import { plainStep, siteName } from '../components/chat/steps.ts'
import { dueWords, TURN_WORDS } from '../components/hands.ts'
import { folderName, noteDays, whenWords } from '../components/own.ts'
import { copyText } from '../components/take.ts'
import { clock } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icon.tsx'
import { Leaf } from './Leaf.tsx'
import '../styles/notebook.css'

/**
 * The notebook of one thing, by the name of the thing in hand or of its folder, read again as Faro writes in it.
 * `freshFrom`: the notes past this one are new to her, for as long as the notebook is open.
 */
function useNotebook(ref: string) {
  const online = useStore((s) => s.conn === 'online')
  const stamp = useStore((s) => `${s.versions.folders ?? 0}:${s.versions.matters ?? 0}:${s.versions.check ?? 0}`)
  const [book, setBook] = useState<Notebook | null>(null)
  const [failed, setFailed] = useState<unknown>(null)
  const from = useRef<number | undefined>(undefined)
  const turn = useRef(0)
  const path = `/api/folders/${encodeURIComponent(ref)}`
  const take = (next: Notebook) => {
    from.current ??= next.seen
    setBook(next)
    setFailed(null)
    // What is in front of her is read.
    const last = next.notes[0]?.seq
    if (last && next.seen !== undefined && last > next.seen) void api().post(path, { seen: last }).catch(() => undefined)
  }
  useEffect(() => {
    if (!online) return
    const mine = ++turn.current
    api().get(path).then((next: Notebook) => mine === turn.current && take(next), (e: unknown) => mine === turn.current && setFailed(e))
  }, [online, path, stamp])
  useEffect(() => () => void turn.current++, [])
  /** What she says of it, or asks for: what comes back is how it stays. */
  const say = async (what: { status: 'on' | 'rest' | 'no' } | 'look') => {
    const mine = ++turn.current
    const next: Notebook = what === 'look' ? await api().post(`${path}/look`) : await api().post(path, what)
    if (mine === turn.current) take(next)
  }
  return { book, failed, freshFrom: from.current ?? Infinity, say }
}

/** What Faro left done, whole, on a slip of its own to be taken away. */
function Ready({ text }: { text: string }) {
  const [copied, setCopied] = useState<boolean | null>(null)
  const says = copied === null ? t('chat.copiar') : t(copied ? 'chat.copiado' : 'chat.noPudeCopiar')
  return (
    <div className="nb-ready">
      <Prose text={text} />
      <button type="button" className="nb-copy" onClick={() => void copyText(text).then(setCopied)}>
        <AnswerArt act={copied ? 'copied' : 'copy'} />
        <span aria-live="polite">{says}</span>
      </button>
    </div>
  )
}

/** One note, by its hour. `last`: the newest, whose slip is open; those of the ones before unfold. */
function Entry({ note, last, fresh }: { note: Note; last: boolean; fresh: boolean }) {
  return (
    <li className="nb-note" data-asked={note.kind === 'asked' || undefined} data-fresh={fresh || undefined} data-last={last || undefined}>
      <time dateTime={note.at}>{clock(note.at)}</time>
      <div className="nb-said selectable">
        {note.kind === 'asked' ? (
          <p>{t('cuaderno.mePreguntaste', { words: note.text })} {t(note.had ? 'cuaderno.loTenia' : 'cuaderno.noLoTenia')}.</p>
        ) : <p>{fresh && <span className="sr">{t('cuaderno.nuevo')}: </span>}{note.text}</p>}
        {note.ready && (last ? <Ready text={note.ready} /> : (
          <details className="nb-before">
            <summary>{t('cuaderno.loQueTeDeje')}<Icon name="chevron" size={11} className="chev" /></summary>
            <Ready text={note.ready} />
          </details>
        ))}
        {(note.told || note.sources) && (
          <p className="nb-where">
            {note.told && <span>{t('cuaderno.teAvise')}</span>}
            {note.sources?.map((s) => (
              <button key={s.url} type="button" title={s.title} onClick={() => openExternal(s.url)}>
                <SiteIcon source={{ url: s.url, site: siteName(s.url) }} />
                <span>{s.title || siteName(s.url)}</span>
              </button>
            ))}
          </p>
        )}
      </div>
    </li>
  )
}

/**
 * Everything Faro has found out by itself of one thing, the newest first, with what it left done, where it read it and
 * when it goes back to it. From here she has it looked at now, says to leave it, or goes on to talk about it.
 * `about`: the thing in hand, or the folder. `hand`, `watched`, `on`: what the page behind already knew, there at once.
 */
export function NotebookLeaf({ about, hand: known, watched: kept, on, now, onClose }: { about: string; hand?: Hand; watched?: Folder; on?: boolean; now: Date; onClose: () => void }) {
  const heading = useId()
  const live = useLink() === 'live'
  const own = useStore((s) => s.own)
  const { book, failed, freshFrom, say } = useNotebook(about)
  const [said, setSaid] = useState('')
  // It belongs to the place it was opened from: it never stays over another one.
  const here = useContext(ViewActiveContext)
  useLayoutEffect(() => {
    if (!here) onClose()
  }, [here])
  const hand = book ? book.matter : known
  const folder = book ? book.folder : kept ?? known?.folder
  const going = book?.on ?? on
  const name = hand?.title ?? (folder ? folderName(folder) : own?.of && own.folder === about ? folderName({ kind: own.of, title: own.title ?? '' }) : t('cuaderno.misApuntes'))
  const notes: Note[] = book?.notes ?? (folder?.note ? [{ seq: 0, kind: 'note', text: folder.note.text, at: folder.note.at }] : [])
  const looking = !!own?.folder && own.folder === (folder?.id ?? about)
  const watched = folder?.kind === 'watch'
  const open = hand ? hand.status === 'open' : watched
  const alone = !!book?.matter?.hersAlone
  const due = hand && open ? dueWords(hand.dueAt, now) : undefined

  const tell = (what: Parameters<typeof say>[0], after?: () => void) => {
    setSaid('')
    void haptic('light')
    say(what).then(after, (e) => setSaid(ownWords(e, 'cuaderno.noPude')))
  }
  const talk = () => {
    if (hand?.agentId && hand.conversationId) return openTarget({ kind: 'conversation', agentId: hand.agentId, conversationId: hand.conversationId, moment: hand.at })
    requestComposerText(t('cuaderno.sobre', { title: name }))
    if (pendingComposerText()) openChat()
  }

  // When it goes back to it, and beside it what changes that: one line, never two that say the opposite.
  const next = !open && !looking ? undefined
    : looking ? t('cuaderno.loMiroAhora')
    : book?.waiting ? t('cuaderno.loMiroLuego')
    : alone ? t('cuaderno.esDelicado')
    : folder?.resting ? t('cuaderno.loDeje')
    : !going || (!book && !folder) ? undefined
    : folder?.nextAt ? (folder.nextWhat ? t('cuaderno.vuelvoA', { when: whenWords(folder.nextAt, now), what: folder.nextWhat }) : t('cuaderno.vuelvo', { when: whenWords(folder.nextAt, now) }))
    : folder?.lastAt ? t('cuaderno.siCambia') : t('cuaderno.aunNo')

  return (
    <Leaf
      name={heading}
      onClose={onClose}
      foot={(then) => (
        <>
          <button type="button" className="leaf-go" onClick={then(talk)}>
            <ControlArt name="ask" />
            {t('cuaderno.hablarlo')}
          </button>
          {open && !alone && (
            <button type="button" className="leaf-act" disabled={!live || !book || looking || !!book.waiting} onClick={() => tell('look')}>
              <ControlArt name="web" />
              {t('cuaderno.miraloYa')}
            </button>
          )}
        </>
      )}
    >
      <div className="leaf-words nb">
        <h3 className="leaf-name" id={heading}>{name}</h3>
        {hand && open && (
          <p className="nb-stands">
            <b>{t(TURN_WORDS[hand.turn])}</b>
            {due && <span data-late={due.late || undefined}> · {due.text}</span>}
            {hand.state && ` · ${hand.state}`}
          </p>
        )}
        {watched && folder.why && <p className="nb-stands">{folder.why}</p>}
        {next && (
          <div className="nb-next" data-live={looking || undefined}>
            <span className="work-dot" aria-hidden="true" />
            <p role="status">{next}{looking && own.step && <small>{plainStep(own.step)}</small>}</p>
            {book && open && !alone && !looking && (
              <span className="nb-acts">
                <button type="button" disabled={!live} onClick={() => tell({ status: folder?.resting ? 'on' : 'rest' })}>{t(folder?.resting ? 'cuaderno.sigue' : 'cuaderno.dejalo')}</button>
                {watched && <button type="button" disabled={!live} onClick={() => tell({ status: 'no' }, onClose)}>{t('cuaderno.noMeInteresa')}</button>}
              </span>
            )}
          </div>
        )}
        {!!book?.planned.length && (
          <ul className="nb-planned" aria-label={t('cuaderno.tambienMiro')}>
            {book.planned.map((p) => <li key={p.id}>{t('cuaderno.tambienMiro')} {whenWords(p.at, now, true)}: {p.what}</li>)}
          </ul>
        )}
        {said && <p className="nb-quiet" role="alert">{said}</p>}
        {noteDays(notes, now).map(({ day, notes: those }, i) => (
          <section key={day} className="nb-day">
            <h4>{day}</h4>
            <ol>
              {those.map((n, k) => <Entry key={n.seq} note={n} last={!i && !k && n.kind === 'note'} fresh={n.kind === 'note' && n.seq > freshFrom} />)}
            </ol>
          </section>
        ))}
        {book && !notes.length && <p className="nb-quiet">{t('cuaderno.nadaTodavia')}</p>}
        {!book && !!failed && <p className="nb-quiet" role="alert">{ownWords(failed, 'cuaderno.noPudeLeerlos')}</p>}
      </div>
    </Leaf>
  )
}
