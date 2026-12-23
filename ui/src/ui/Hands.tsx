import { useEffect, useRef, useState } from 'react'
import { ownWords } from '../api/failed.ts'
import { useLink } from '../api/link.ts'
import { openTarget } from '../api/notifications.ts'
import { api } from '../api/store.ts'
import type { Hand } from '../api/today.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { dueWords, foldHands, handRows, TURN_WORDS, type ClosedHand } from '../components/hands.ts'
import { t } from '../i18n/index.ts'

/** How long one she closed stays in its place, with its tick, before it goes. */
const CLOSED_MS = 6000

/**
 * What she and Faro have open between them. The ring drawn at its left closes it (and, for a moment, opens it again);
 * the rest of the line leads to where it was last talked about.
 */
export function Hands({ list, now }: { list: readonly Hand[]; now: Date }) {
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
          const words = (
            <>
              <span className="bt-run-title">{hand.title}</span>
              {due && <span className={`bt-hand-due${due.late ? ' late' : due.near ? ' near' : ''}`}>{due.text}</span>}
              <span className="bt-run-step">
                <b>{t(TURN_WORDS[hand.turn])}</b>{hand.state ? ` · ${hand.state}` : ''}
              </span>
            </>
          )
          return (
            <li key={hand.id} data-done={done || undefined}>
              <button type="button" className="bt-hand-tick" disabled={!live} aria-label={t(done ? 'ui.volverAAbrirlo' : 'ui.darPorHecho', { title: hand.title })}
                title={t(done ? 'ui.volverAAbrirlo' : 'ui.darPorHecho', { title: hand.title })} onClick={() => void toggle(hand, done)}>
                <ControlArt name={done ? 'picked' : 'ring'} />
              </button>
              {hand.agentId && hand.conversationId ? (
                <button type="button" className="bt-hand-line" onClick={() => openTarget({ kind: 'conversation', agentId: hand.agentId!, conversationId: hand.conversationId!, moment: hand.at })}>{words}</button>
              ) : <div className="bt-hand-line">{words}</div>}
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
