import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { activeHelper, helperViews, type HelperPhase, type HelperView } from '../../../shared/helpers.ts'
import { Icon } from '../ui/Icon.tsx'
import { t } from '../i18n/index.ts'
import './helpers.css'

const status = {
  queued: 'chat.helperQueued', searching: 'chat.helperSearching', reading: 'chat.helperReading',
  thinking: 'chat.helperThinking', done: 'chat.helperDone', partial: 'chat.helperPartial',
  failed: 'chat.helperFailed', stopped: 'chat.helperStopped',
} as const

function statusText(item: HelperView) {
  if (item.deliverable) {
    if (item.phase === 'thinking') return t('chat.helperCreating')
    if (item.phase === 'done') return t('chat.helperDelivered')
    if (item.phase === 'partial') return t('chat.helperIncomplete')
  }
  if (item.phase === 'partial' && !item.sources) return t('chat.helperNoPages')
  if (item.phase === 'reading' && item.reading) return t('chat.helperProgress', item.reading)
  return t(status[item.phase])
}

const channels = {
  web: 'chat.helperMixed', web_only: 'chat.helperWeb', reddit: 'chat.helperReddit', youtube: 'chat.helperYouTube',
} as const

function Mark({ phase }: { phase: HelperPhase }) {
  return <span className="helper-mark" data-phase={phase} aria-hidden="true">
    {phase === 'done' ? <Icon name="check" size={14} /> : activeHelper(phase) ? <i /> : phase === 'stopped' ? '–' : '!'}
  </span>
}

/** Keep the detail attached to the chip as the answer grows and the phone keyboard moves. */
export function Helpers({ items, live }: { items: HelperView[]; live: boolean }) {
  const row = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const id = useId()
  const [open, setOpen] = useState<number>()
  const visible = helperViews(items).map(item => !live && activeHelper(item.phase) ? { ...item, phase: 'stopped' as const } : item)
  const current = visible.find(item => item.id === open)
  const selected = current?.id
  useLayoutEffect(() => {
    const box = pop.current
    const anchor = row.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')
    if (!box || !anchor || !selected) return
    const viewport = window.visualViewport
    const position = () => {
      const rect = anchor.getBoundingClientRect()
      const left = viewport?.offsetLeft ?? 0
      const top = viewport?.offsetTop ?? 0
      const width = viewport?.width ?? window.innerWidth
      const height = viewport?.height ?? window.innerHeight
      if (rect.bottom < top || rect.top > top + height) { setOpen(undefined); return }
      const clamp = (v: number, start: number, length: number) => Math.max(start + 12, Math.min(v, start + length - 12)) + 'px'
      box.style.maxHeight = Math.max(80, height - 24) + 'px'
      box.style.left = clamp(rect.left + (rect.width - box.offsetWidth) / 2, left, width - box.offsetWidth)
      const group = row.current?.getBoundingClientRect() ?? rect
      const below = group.bottom + 8
      if (rect.right <= group.left || rect.left >= group.right) { setOpen(undefined); return }
      const above = group.top - box.offsetHeight - 8
      const fitsBelow = below + box.offsetHeight <= top + height - 12
      box.style.top = clamp(fitsBelow || above < top + 12 ? below : above, top, height - box.offsetHeight)
    }
    const outside = (e: Event) => {
      const target = e.target as Node
      if (!box.contains(target) && !row.current?.contains(target)) setOpen(undefined)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(undefined)
      anchor.focus({ preventScroll: true })
    }
    position()
    box.focus({ preventScroll: true })
    const observer = new ResizeObserver(position)
    observer.observe(box)
    observer.observe(anchor)
    document.addEventListener('keydown', escape, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    return () => {
      observer.disconnect()
      document.removeEventListener('keydown', escape, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
    }
  }, [selected])
  if (!visible.length) return null
  return (
    <div className="helper-row" ref={row} role="group" aria-label={t('chat.helperGroup')}>
      {visible.map(item => (
        <button type="button" key={item.id} aria-haspopup="dialog" aria-expanded={item.id === selected}
          aria-label={item.title + '. ' + statusText(item)} aria-controls={item.id === selected ? id : undefined}
          onClick={() => setOpen(item.id === selected ? undefined : item.id)}>
          <Mark phase={item.phase} /><span className="helper-title">{item.title}</span>
          {item.phase === 'reading' && item.reading && <span aria-hidden="true" className="helper-count">
            {item.reading.checked}/{item.reading.total}
          </span>}
        </button>
      ))}
      {current && createPortal(
        <div ref={pop} className="helper-detail" id={id} role="dialog" tabIndex={-1} aria-label={current.title}>
          <div className="helper-head">
            <Mark phase={current.phase} /><strong>{current.title}</strong>
            <button type="button" aria-label={t('chat.cerrar')} onClick={() => {
              row.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus({ preventScroll: true })
              setOpen(undefined)
            }}><Icon name="close" size={14} /></button>
          </div>
          {current.channel && <div className="helper-channel">{t('chat.helperChannel', { channel: t(channels[current.channel]) })}</div>}
          <div role="status">{statusText(current)}</div>
          {current.phase === 'reading' && current.reading && (
            <progress className="helper-progress" aria-label={statusText(current)}
              value={current.reading.checked} max={current.reading.total} />
          )}
          {current.sources > 0 && <div className="helper-pages">
            <span>{t('chat.helperPages', { n: current.sources })}</span>
            {current.sites?.map(site => <span key={site}>{site}</span>)}
          </div>}
          {current.revision > 0 && <small>{t('chat.helperRedirected')}</small>}
        </div>, document.body,
      )}
    </div>
  )
}
