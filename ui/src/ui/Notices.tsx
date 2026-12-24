import { useEffect, useState } from 'react'
import { setPaused } from '../ajustes/acts.ts'
import { useAct } from '../ajustes/doing.ts'
import { useLink } from '../api/link.ts'
import { allowNotices, dismissNotice, dismissNotices, holdLine, openTap, useNoticeLine, useNoticeOffer } from '../api/notifications.ts'
import { TOLD_WHOLE, toldShown, type ToldLine } from '../api/notices/rules.ts'
import { ControlArt } from '../art/ControlArt.tsx'
import { dismissToast, holdToasts, NOTICE_EXIT_MS, useStore } from '../api/store.ts'
import { clock, dayShort } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { Learned } from './Learned.tsx'

/*
 * What Faro says inside the window when she is not looking at what it is about:
 *   - at the top, a sentence that goes by itself: a notice that arrives while she is in Faro (touching it leads to what
 *     it points at), and what has to be said and has nowhere to be (an error when its card is already gone, something
 *     that could not be saved). «Aprendí algo de ti» can be looked at: touching it (or resting the pointer on it) opens
 *     what was learned, and while that is open no sentence goes;
 *   - on the Bitácora, in lines: what Faro told her and she has not seen, whether she wants to be notified, and that
 *     Faro is paused.
 * Never a box that has to be closed. A notice's text comes from outside: it arrives here already plain and cut short
 * (api/notices/rules.ts) and is painted as text.
 */
type ShownNoticeLine = NonNullable<ReturnType<typeof useNoticeLine>>

export function Notices() {
  const toasts = useStore((s) => s.toasts)
  const line = useNoticeLine()
  // What she is reading (the bubble of something learned) does not leave while she reads it.
  const [reading, setReading] = useState(false)
  const [shownLine, setShownLine] = useState<{ line: ShownNoticeLine; leaving: boolean } | null>(() => (line ? { line, leaving: false } : null))

  useEffect(() => {
    if (line) {
      setShownLine({ line, leaving: false })
      return
    }
    setShownLine((cur) => (cur ? { ...cur, leaving: true } : null))
    const timer = window.setTimeout(() => setShownLine((cur) => (cur?.leaving ? null : cur)), NOTICE_EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [line])

  useEffect(() => {
    holdToasts(reading)
    return () => holdToasts(false)
  }, [reading])
  // The live region stays in the page, empty when there is nothing to say: one that appears together with its text is
  // not announced reliably by VoiceOver.
  return (
    <div className="notices" role="status" aria-live="polite">
      {shownLine && (
        <button
          key={`aviso:${shownLine.line.key}`}
          type="button"
          className={`notice notice-told${shownLine.leaving ? ' is-leaving' : ''}`}
          onClick={() => openTap(shownLine.line.tap)}
          onPointerEnter={() => holdLine(true)}
          onPointerLeave={() => holdLine(false)}
          onFocus={() => holdLine(true)}
          onBlur={() => holdLine(false)}
        >
          <b>{shownLine.line.title}</b>
          {shownLine.line.body && <span>{shownLine.line.body}</span>}
        </button>
      )}
      {toasts.slice(-3).map((n) =>
        n.learned?.length ? (
          <Learned key={n.id} ids={n.learned} className="notice-learned" onOpen={setReading}>
            <span className={`notice notice-memory${n.leaving ? ' is-leaving' : ''}`}>
              <b>{n.title}</b>
              {n.body ? ` ${n.body}` : ''}
            </span>
          </Learned>
        ) : (
          <button key={n.id} type="button" className={`notice${n.tone === 'error' ? ' bad' : ''}${n.leaving ? ' is-leaving' : ''}`} onClick={() => dismissToast(n.id)}>
            <b>{n.title}</b>
            {n.body ? ` ${n.body}` : ''}
          </button>
        ),
      )}
    </div>
  )
}

const sameDay = (at: string) => new Date(at).toDateString() === new Date().toDateString()

/**
 * «Te aviso»: what she was told and has not seen. Each line leads to what it points at, or is marked seen from here.
 * `all`: the list is unfolded (the page holds it, because only what is drawn counts as seen: api/notifications.ts
 * useTold); `onAll` folds and unfolds it.
 */
export function Told({ lines, all, onAll }: { lines: (ToldLine & { id: string; at: string })[]; all: boolean; onAll: (all: boolean) => void }) {
  if (!lines.length) return null
  const shown = toldShown(lines, all)
  return (
    <section id="bt-told-sec" className="bt-section" aria-labelledby="bt-told">
      <div className="bt-section-head">
        <h2 id="bt-told" className="bt-label">
          {t('avisos.teAviso')}
        </h2>
        {/* With several, one touch says she has seen them all. */}
        {lines.length > 2 && (
          <button type="button" className="told-dismiss told-all" onClick={() => dismissNotices(lines.map((l) => l.id))}>
            <ControlArt name="picked" className="told-tick" />
            <span>{t('avisos.todoVisto')}</span>
          </button>
        )}
      </div>
      <ul className="told">
        {shown.map((l) => (
          <li key={l.id} className={l.urgent ? 'is-urgent' : undefined}>
            <div className="told-row">
              {(() => {
                const words = (
                  <>
                    <span className="done-when">{l.at ? (sameDay(l.at) ? clock(l.at) : dayShort(l.at)) : ''}</span>
                    <span className="told-words">
                      <span className="told-title">{l.title}</span>
                      {l.body && <small>{l.body}</small>}
                      {/* What a digest bundled, one short line each: this is where it is read. */}
                      {l.items?.length ? (
                        <span className="told-items">
                          {l.items.map((item, i) => (
                            <small key={i}>{item}</small>
                          ))}
                        </span>
                      ) : null}
                      {l.where && <small className="told-where">{l.answers ? `${l.where} · ${t('avisos.nRespuestas', { n: l.answers })}` : l.where}</small>}
                      {l.why && <span className="told-why">{t('avisos.porQueSono', { why: l.why })}</span>}
                    </span>
                  </>
                )
                // A line that leads somewhere is touched whole; one that is read right here is only words.
                return l.still ? (
                  <div className="told-line is-still">{words}</div>
                ) : (
                  <button type="button" className="told-line" onClick={() => openTap(l.tap)}>
                    {words}
                  </button>
                )
              })()}
              {/* A small drawn tick at the end of the line: the words are the line's, and «Marcar todo como leído» above says what it does. */}
              <button type="button" className="told-dismiss" aria-label={`${t('avisos.marcarVisto')}: ${l.title}`} title={t('avisos.marcarVisto')} onClick={() => dismissNotice(l.id)}>
                <ControlArt name="picked" className="told-tick" />
              </button>
            </div>
          </li>
        ))}
      </ul>
      {lines.length > shown.length || (all && lines.length > TOLD_WHOLE) ? (
        <button type="button" className="link bt-more" aria-expanded={all} onClick={() => onAll(!all)}>
          {all ? t('ui.mostrarMenos') : t('ui.verTodo', { n: lines.length })}
        </button>
      ) : null}
    </section>
  )
}

/**
 * What does not depend on what there is today: that Faro is paused (and how to wake it) and whether she wants to be
 * notified. `part`: the pause goes over what Faro has in hand (it explains why nothing moves); the offer, after the
 * rest, never above what waits for her answer.
 */
export function Standing({ part }: { part: 'pause' | 'offer' }) {
  const paused = useStore((s) => !!s.settings?.paused) && part === 'pause'
  const offer = useNoticeOffer() && part === 'offer'
  const resume = useAct()
  const allow = useAct()
  // Resuming sets Faro to work on the Mac: only on a link that is confirmed (api/link.ts).
  const live = useLink() === 'live'
  if (!paused && !offer) return null
  return (
    <div className="bt-standing">
      {paused && (
        <p className="bt-stand" role="status">
          {t('avisos.enPausa')}{' '}
          <button type="button" className="link" disabled={resume.busy || !live} onClick={() => void resume.run(() => setPaused(false))}>
            {t('avisos.reanudar')}
          </button>
          {resume.failed && <span className="bt-stand-bad"> {resume.failed}</span>}
        </p>
      )}
      {offer && (
        <p className="bt-stand">
          {t('avisos.ofrecer')}{' '}
          <button type="button" className="link" disabled={allow.busy} onClick={() => void allow.run(allowNotices)}>
            {t('avisos.avisame')}
          </button>
        </p>
      )}
    </div>
  )
}
