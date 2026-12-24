import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AnswerArt } from '../art/AnswerArt.tsx'
import { inARow } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { Icon } from '../ui/Icon.tsx'
import { useAct, useChoice } from './doing.ts'

/*
 * The few pieces of Settings: a section (a small label and its lines), a line, a choice between words, a switch,
 * «Quitar» with its question in the same line, and a text edited where it stands. A section holds the controls of one
 * subject.
 *
 * Each control answers for itself: what is chosen shows at once and is saved behind it, a word that takes its time
 * waits alone, and when the base says no, the line it is on says why, right under itself. The pages only say what to do.
 */

/** Where a control leaves the reason it could not do what it was asked: the line it is on or, out of one, its section. */
const Reason = createContext<(why: string) => void>(() => {})

/** What is inside says here, right below, why it could not do what it was asked. (A line and a section already do.) */
export function Says({ children }: { children: ReactNode }) {
  const [why, setWhy] = useState('')
  return (
    <Reason.Provider value={setWhy}>
      {children}
      <Fail>{why}</Fail>
    </Reason.Provider>
  )
}

export function Section({ label, children, bare }: { label: string; children: ReactNode; bare?: boolean }) {
  const id = useId()
  // `bare`: the page's own title already says it; the name stays for who does not see.
  return (
    <section className="aj-section" aria-labelledby={bare ? undefined : id} aria-label={bare ? label : undefined}>
      {bare ? null : (
        <h2 id={id} className="aj-label">
          {label}
        </h2>
      )}
      <Says>{children}</Says>
    </section>
  )
}

/** One entry of the first page: its small drawing, its plain name, how it stands now, and the way in. */
export function Entry({ art, title, state, current, onClick }: { art: ReactNode; title: string; state?: string; current?: boolean; onClick: () => void }) {
  // `current`: where the list stays in view, the entry whose page is open beside it.
  return (
    <button type="button" className="aj-entry" aria-current={current ? 'page' : undefined} onClick={onClick}>
      <span className="aj-entry-art">{art}</span>
      <span className="aj-entry-what">
        <span>{title}</span>
        {state ? <small>{state}</small> : null}
      </span>
      <Icon name="chevron" size={16} className="aj-chevron" />
    </button>
  )
}

/** A line: what it is, at the left; what can be done with it, at the right. */
export function Line({ label, detail, children }: { label: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <Says>
      <div className="aj-line">
        <div className="aj-line-what">
          <span>{label}</span>
          {detail ? <small>{typeof detail === 'string' ? inARow(detail) : detail}</small> : null}
        </div>
        {children ? <div className="aj-line-do">{children}</div> : null}
      </div>
    </Says>
  )
}

/** A line that leads further in, within the same sheet. */
export function Go({ label, detail, onClick }: { label: ReactNode; detail?: string; onClick: () => void }) {
  return (
    <button type="button" className="aj-line aj-go" onClick={onClick}>
      <span className="aj-line-what">
        <span>{label}</span>
        {detail ? <small>{inARow(detail)}</small> : null}
      </span>
      <Icon name="chevron" size={16} className="aj-chevron" />
    </button>
  )
}

/**
 * One of a few words: «Automático · Español · English». `confirmed`: the choice moves only once the base has it (the
 * work mode, which is signed); meanwhile the word that was tapped shows that it was heard.
 */
export function Words<T extends string>({ label, value, options, onChange, confirmed }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => unknown; confirmed?: boolean }) {
  const { value: chosen, choose } = useChoice(value, onChange, useContext(Reason))
  const shown = confirmed ? value : chosen
  return (
    <div className="aj-words" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === shown} aria-busy={(o.value === chosen && chosen !== shown) || undefined} className="aj-word" onClick={() => o.value !== chosen && void choose(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** `disabled`: it cannot be moved from here. */
export function Switch({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (on: boolean) => unknown; disabled?: boolean }) {
  const { value, choose } = useChoice(on, onChange, useContext(Reason))
  return (
    <button type="button" role="switch" aria-checked={value} aria-label={label} className="aj-switch" disabled={disabled} onClick={() => void choose(!value)}>
      <span className="aj-knob" />
    </button>
  )
}

function WordButton({ children, onClick, warn, busy }: { children: ReactNode; onClick: () => void; warn?: boolean; busy?: boolean }) {
  return (
    <button type="button" className={`aj-do${warn ? ' warn' : ''}`} aria-busy={busy || undefined} onClick={onClick}>
      {children}
    </button>
  )
}

/** A button that is a word: «Quitar», «Dar acceso», «Copiar». */
export function Word({ children, onClick }: { children: ReactNode; onClick: () => unknown }) {
  const { busy, run } = useAct(useContext(Reason))
  return (
    <WordButton busy={busy} onClick={() => void run(onClick)}>
      {children}
    </WordButton>
  )
}

/**
 * «¿Seguro?», asked once in the same line. Whoever holds it knows that it is asking, and can say beside it what is
 * about to happen.
 */
export interface Sure {
  asking: boolean
  ask: () => void
  stop: () => void
}

/** Left without an answer, it stops asking by itself. */
export function useSure(): Sure {
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    if (!asking) return
    const back = setTimeout(() => setAsking(false), 8000)
    return () => clearTimeout(back)
  }, [asking])
  return { asking, ask: useCallback(() => setAsking(true), []), stop: useCallback(() => setAsking(false), []) }
}

/** The word that asks and, while it asks, the «Sí, …» and the «No». */
export function SureWords({ sure, label, yes, onYes }: { sure: Sure; label: string; yes: string; onYes: () => unknown }) {
  const { busy, run } = useAct(useContext(Reason))
  if (!sure.asking)
    return (
      <WordButton busy={busy} onClick={() => !busy && sure.ask()}>
        {label}
      </WordButton>
    )
  return (
    <span className="aj-sure">
      <WordButton
        warn
        onClick={() => {
          sure.stop()
          void run(onYes)
        }}
      >
        {yes}
      </WordButton>
      <WordButton onClick={sure.stop}>{t('ajustes.no')}</WordButton>
    </span>
  )
}

/** «Quitar» and its like: it asks before. */
export function Remove({ onRemove, label = t('ajustes.quitar'), yes = t('ajustes.siQuitar') }: { onRemove: () => unknown; label?: string; yes?: string }) {
  return <SureWords sure={useSure()} label={label} yes={yes} onYes={onRemove} />
}

/** A failure: the server's sentence, where it happened. */
export function Fail({ children }: { children?: string }) {
  return children ? (
    <p className="aj-fail" role="alert">
      {children}
    </p>
  ) : null
}

/** A faint sentence: what there is none of, or what is fine. */
export function Faint({ children }: { children: ReactNode }) {
  return <p className="aj-faint">{children}</p>
}

/** Something that could not be read: said without alarm, with the offer to try again. */
export function Retry({ children, onRetry }: { children: ReactNode; onRetry: () => unknown }) {
  return (
    <Line
      label={
        <span className="aj-quiet" role="status">
          {children}
        </span>
      }
    >
      <Word onClick={onRetry}>{t('ajustes.reintentar')}</Word>
    </Line>
  )
}

/**
 * A text edited where it stands and saved on leaving it (or with Return). The tick comes when it is saved; when it
 * cannot be, what was written stays in the field, with the reason under it.
 */
export function TextLine({ label, value, placeholder, maxLength, onSave }: { label: string; value: string; placeholder?: string; maxLength?: number; onSave: (v: string) => unknown }) {
  /** What is being written, kept until the base has it. */
  const [draft, setDraft] = useState<string>()
  const [saved, setSaved] = useState(0)
  const { value: kept, failed, choose, clear } = useChoice(value, onSave)
  const editing = useRef(false)
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(0), 1600)
    return () => clearTimeout(timer)
  }, [saved])
  const write = (text: string | undefined) => {
    setDraft(text)
    clear()
  }
  const leave = async () => {
    const next = (draft ?? kept).trim()
    if (next === kept.trim()) return write(undefined)
    if (!(await choose(next))) return
    setSaved((n) => n + 1)
    // Unless it is being written in again.
    if (!editing.current) setDraft(undefined)
  }
  return (
    <>
      <label className="aj-line aj-text">
        <span className="aj-line-what">
          <span>{label}</span>
          {saved > 0 && (
            <span key={saved} className="aj-saved" role="status" aria-label={t('ajustes.guardado')}>
              <AnswerArt act="saved" size={16} />
            </span>
          )}
        </span>
        <span className="aj-text-field">
          <input
            value={draft ?? kept}
            placeholder={placeholder}
            maxLength={maxLength}
            spellCheck={false}
            autoComplete="off"
            onFocus={() => (editing.current = true)}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
              // Esc leaves the text as it was, without closing the sheet.
              if (e.key === 'Escape' && editing.current) {
                e.preventDefault()
                e.stopPropagation()
                write(undefined)
                editing.current = false
                e.currentTarget.blur()
              }
            }}
            onBlur={() => {
              if (!editing.current) return
              editing.current = false
              void leave()
            }}
          />
        </span>
      </label>
      <Fail>{failed}</Fail>
    </>
  )
}
