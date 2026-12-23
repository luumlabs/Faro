import { useEffect, useRef, useState } from 'react'
import { ownWords } from '../api/failed.ts'
import { useLink } from '../api/link.ts'
import type { Folder } from '../api/own.ts'
import { api } from '../api/store.ts'
import type { Hand } from '../api/today.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { dueWords, foldHands, handRows, TURN_WORDS, type ClosedHand } from '../components/hands.ts'
import type { OwnLine } from '../components/own.ts'
import { ago } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icon.tsx'

/** How long one she closed stays in its place, with its tick, before it goes. */
const CLOSED_MS = 6000

/** The last Faro found out by itself: whole and with a point of its light until she has read it, in one quiet line after. */
export function LastNote({ note, now }: { note: NonNullable<Folder['note']>; now: Date }) {
  return (
    <span className="last-note" data-fresh={note.fresh}>
      <time dateTime={note.at}>{ago(note.at, now)}</time> · {note.text}
    </span>
  )
}

/** What Faro does by itself, in one line: what it is on, which opens what it has found out, or how much it looks after. */
export function Own({ line, onOpen }: { line: OwnLine; onOpen: (about: string) => void }) {
  const words = (
    <>
      <span className="work-dot" aria-hidden="true" />
      <span className="bt-run-copy" key={line.says}>
        <span className="bt-run-title">{line.says}</span>
        {line.then && <span className="bt-run-step">{line.then}</span>}
      </span>
      {line.folder && <Icon name="chevron" size={12} className="chev" />}
    </>
  )
  return (
    <div className="bt-own" data-live={line.live || undefined}>
      {line.folder ? <button type="button" className="bt-run-line" onClick={() => onOpen(line.folder!)}>{words}</button> : <div className="bt-run-line">{words}</div>}
    </div>
  )
}

/** What Faro keeps an eye on: what she asked it to or it told her it would, which leads to where it did, and what it thought of itself, which opens what it has found out. */
export function Watched({ asked, list, now, onOpen }: { asked: readonly { id: string; title: string; when: string; open?: () => void }[]; list: readonly Folder[]; now: Date; onOpen: (about: string) => void }) {
  return (
    <ul className="bt-hands">
      {asked.map((w) => {
        const words = <><span className="bt-run-title">{w.title}</span><span className="bt-run-step">{w.when}</span></>
        return (
          <li key={w.id}>
            <span className="bt-hand-tick"><ControlArt name="web" /></span>
            {w.open ? <button type="button" className="bt-hand-line" onClick={w.open}>{words}</button> : <div className="bt-hand-line">{words}</div>}
          </li>
        )
      })}
      {list.map((f) => (
        <li key={f.id} data-resting={f.resting || undefined}>
          <span className="bt-hand-tick"><ControlArt name="web" /></span>
          <button type="button" className="bt-hand-line" onClick={() => onOpen(f.id)}>
            <span className="bt-run-title">{f.title}</span>
            <span className="bt-run-step">{f.why}</span>
            {f.note && <LastNote note={f.note} now={now} />}
          </button>
        </li>
      ))}
    </ul>
  )
}

/**
 * What she and Faro have open between them. The ring drawn at its left closes it (and, for a moment, opens it again);
 * the rest of the line opens what is known of it.
 */
export function Hands({ list, now, onOpen }: { list: readonly Hand[]; now: Date; onOpen: (about: string) => void }) {
  const live = useLink() === 'live'
  const [open, setOpen] = useState(false)
  const [closed, setClosed] = useState<ClosedHand[]>([])
  const [failed, setFailed] = useState('')
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  // What the base no longer lists needs no note here.
  useEffect(() => setClosed((c) => (c.some((x) => x.over && !list.some((h) => h.id === x.hand.id)) ? c.filter((x) => !x.over || list.some((h) => h.id === x.hand.id)) : c)), [list])
  const rows = handRows(list, closed)
  const { shown, more } = foldHands(rows, open)

  const say = async (hand: Hand, status: 'open' | 'done') => {
    try {
      await api().post(`/api/matters/${hand.id}`, { status })
      return true
    } catch (e) {
      setFailed(ownWords(e, 'ui.noPudeGuardarlo'))
      return false
    }
  }
  const reopen = (hand: Hand) => {
    clearTimeout(timers.current.get(hand.id))
    setClosed((c) => c.filter((x) => x.hand.id !== hand.id))
  }
  const toggle = async (hand: Hand, done: boolean) => {
    if (!live) return
    setFailed('')
    if (done) {
      clearTimeout(timers.current.get(hand.id))
      if (await say(hand, 'open')) reopen(hand)
      return
    }
    setClosed((c) => [...c.filter((x) => x.hand.id !== hand.id), { hand, index: rows.findIndex((r) => r.hand.id === hand.id) }])
    if (!(await say(hand, 'done'))) return reopen(hand)
    timers.current.set(hand.id, setTimeout(() => setClosed((c) => c.map((x) => (x.hand.id === hand.id ? { ...x, over: true } : x))), CLOSED_MS))
  }

  return (
    <>
      <ul className="bt-hands">
        {shown.map(({ hand, done }) => {
          const due = done ? undefined : dueWords(hand.dueAt, now)
          return (
            <li key={hand.id} data-done={done || undefined}>
              <button type="button" className="bt-hand-tick" disabled={!live} aria-label={t(done ? 'ui.volverAAbrirlo' : 'ui.darPorHecho', { title: hand.title })}
                title={t(done ? 'ui.volverAAbrirlo' : 'ui.darPorHecho', { title: hand.title })} onClick={() => void toggle(hand, done)}>
                <ControlArt name={done ? 'picked' : 'ring'} />
              </button>
              <button type="button" className="bt-hand-line" onClick={() => onOpen(hand.id)}>
                <span className="bt-run-title">{hand.title}</span>
                {due && <span className={`bt-hand-due${due.late ? ' late' : due.near ? ' near' : ''}`}>{due.text}</span>}
                <span className="bt-run-step">
                  <b>{t(TURN_WORDS[hand.turn])}</b>{hand.state ? ` · ${hand.state}` : ''}
                </span>
                {hand.folder?.note && !done && <LastNote note={hand.folder.note} now={now} />}
              </button>
            </li>
          )
        })}
      </ul>
      {failed && <p className="bt-quiet" role="alert">{failed}</p>}
      {(more > 0 || open) && (
        <button type="button" className="bt-text-action" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('ui.mostrarMenos') : t('ui.verTodo', { n: rows.length })}
        </button>
      )}
    </>
  )
}
