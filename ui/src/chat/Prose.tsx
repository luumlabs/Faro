import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { openMoment } from '../api/moment.ts'
import { patchNodes, splitProse } from '../components/chat/prose.ts'
import { firstColumnNamesRows } from '../components/chat/table-heading.ts'
import { closeMarkdown } from '../components/chat/steps.ts'
import { markdownHtml, momentRef } from '../components/markdown.ts'
import { t } from '../i18n/index.ts'

/*
 * What Faro says: text on the paper, from Markdown, through the one sanitizer (components/markdown.ts). This is the
 * only place in the conversation where outside words become HTML (ui/test/markdown-policy.test.ts keeps it so).
 *
 * An answer is drawn in parts (components/chat/prose.ts): while it is being written only the last part is rendered
 * again, and of that one only what changed is written on the page; when the reply in flight becomes a stored message
 * with the same words nothing is rebuilt.
 */

/** Only a table that can be slid sideways is a stop for the keyboard. */
const measure = (sized: ResizeObserverEntry[]) => {
  for (const { target } of sized) {
    const port = target.closest<HTMLElement>('.prose-table-scroll')
    if (port) port.tabIndex = port.scrollWidth > port.clientWidth + 1 ? 0 : -1
  }
}

const Part = memo(function Part({ text }: { text: string }) {
  const html = useMemo(() => markdownHtml(text), [text])
  // React writes the words it began with; the ones it grows into go in here.
  const [first] = useState(html)
  const written = useRef(html)
  const part = useRef<HTMLDivElement>(null)
  const sizes = useRef<ResizeObserver>(null)
  useEffect(() => () => sizes.current?.disconnect(), [])
  useLayoutEffect(() => {
    const el = part.current!
    const next = written.current === html ? el : document.createElement('div')
    if (next !== el) next.innerHTML = html
    written.current = html
    for (const table of next.querySelectorAll('table')) {
      if (table.parentElement?.classList.contains('prose-table-scroll')) continue
      const headings = Array.from(table.tHead?.rows[0]?.cells ?? [])
      const rows = Array.from(table.tBodies).flatMap((body) => Array.from(body.rows))
      const labels = rows.map((r) => r.cells[0]?.textContent?.trim() ?? '')
      const first = headings[0]?.textContent ?? ''
      const namesRows = firstColumnNamesRows(first, labels)
      const pairs = namesRows && headings.length > 2 && headings.slice(1).every((heading) => heading.textContent?.trim())
      if (pairs) {
        table.classList.add('table-pairs')
        table.setAttribute('role', 'table')
        for (const group of Array.from(table.children)) group.setAttribute('role', 'rowgroup')
        for (const row of table.rows) row.setAttribute('role', 'row')
        for (const heading of headings) heading.setAttribute('role', 'columnheader')
      }
      for (const heading of headings) heading.scope = 'col'
      for (const row of rows) {
        const firstCell = row.cells[0]
        if (namesRows && row.cells.length > 1 && firstCell?.tagName === 'TD') {
          const heading = document.createElement('th')
          heading.scope = 'row'
          if (firstCell.hasAttribute('align')) heading.align = firstCell.align
          heading.append(...Array.from(firstCell.childNodes))
          firstCell.replaceWith(heading)
        }
        for (const cell of row.cells) {
          if (pairs) {
            cell.setAttribute('role', cell.scope === 'row' ? 'rowheader' : 'cell')
            if (cell.cellIndex > 0) cell.dataset.column = headings[cell.cellIndex]?.textContent ?? ''
          }
          if (cell.textContent?.trim() || cell.children.length) continue
          const dash = document.createElement('span')
          dash.setAttribute('aria-hidden', 'true')
          dash.textContent = '—'
          const empty = document.createElement('span')
          empty.className = 'sr'
          empty.textContent = t('visual.celdaVacia')
          cell.replaceChildren(dash, empty)
        }
      }
      const port = document.createElement('div')
      port.className = 'prose-table-scroll'
      port.setAttribute('role', 'group')
      const name = headings.map((h) => h.textContent?.trim()).filter(Boolean).join(' · ') || t('chat.tablaDeDatos')
      port.setAttribute('aria-label', name)
      table.setAttribute('aria-label', name)
      table.before(port)
      port.append(table)
    }
    if (next !== el) patchNodes(el, next)
    for (const port of el.querySelectorAll<HTMLElement>('.prose-table-scroll:not([tabindex])')) {
      port.tabIndex = -1
      sizes.current ??= new ResizeObserver(measure)
      sizes.current.observe(port)
      sizes.current.observe(port.firstElementChild!)
    }
  }, [html])
  return <div ref={part} className="prose-part" dangerouslySetInnerHTML={{ __html: first }} />
})

/** A link of Faro's to something that was said leads there, inside Faro; every other one goes out as a link does. */
function toMoment(e: MouseEvent) {
  const link = e.target instanceof Element ? e.target.closest('a[href]') : null
  const ref = momentRef(link?.getAttribute('href') ?? '')
  if (!ref) return
  e.preventDefault()
  void openMoment(ref)
}

/** The replies whose words are on the page. */
const onPage = new Map<string, number>()

/**
 * `messageId`: the answer's own message, as `data-message`, so words she selects in it can say where they came from.
 * `of`: the reply these words are of. One that changes place in its turn, from an answer on the way to the last one or
 * the other way round, is already on the page and does not appear again (chat.css `data-there`).
 */
export const Prose = memo(function Prose({ text, writing = false, className = '', messageId, of, onClick }: { text: string; writing?: boolean; className?: string; messageId?: string; of?: string; onClick?: (e: MouseEvent) => void }) {
  const parts = useMemo(() => splitProse(text), [text])
  const [there] = useState(() => !!of && onPage.has(of))
  useEffect(() => {
    if (!of) return
    onPage.set(of, (onPage.get(of) ?? 0) + 1)
    return () => {
      const left = onPage.get(of)! - 1
      if (left) onPage.set(of, left)
      else onPage.delete(of)
    }
  }, [of])
  return (
    <div className={`prose selectable${className ? ` ${className}` : ''}`} data-message={messageId} data-there={there ? '' : undefined} onClick={(e) => (toMoment(e), onClick?.(e))}>
      {parts.map((part, i) => (
        // A reply cut mid-word never shows raw markers («**Los…»): what it left open is closed while it is written.
        <Part key={i} text={writing && i === parts.length - 1 ? closeMarkdown(part) : part} />
      ))}
    </div>
  )
})
