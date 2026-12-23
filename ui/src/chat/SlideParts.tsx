import type { CSSProperties, ReactNode } from 'react'
import { litTone } from '../art/slide-art.ts'
import { deltaText, deltaTone, kpiValue } from '../components/chat/visual/data.ts'
import { figureSize, pointSize, slideSeed } from '../components/chat/visual/deck.ts'
import { boldParts, bulletLines } from '../components/chat/visual/read.ts'
import { trendOf } from '../components/chat/visual/trend.ts'
import type { SlideCard, SlideColumn, SlideMetric, VersusSide } from '../components/chat/visual/types.ts'
import { t } from '../i18n/index.ts'
import { Trend } from './plot/Trend.tsx'
import { Blot, SlideMark } from './SlideArt.tsx'

/*
 * The parts a slide is made of (chat/Slides.tsx lays them out; styles/deck.css dresses them; art/slide-art.ts is the
 * hand that draws their marks): a line with its bold words, points, a word set apart, the figures with their small
 * trend (chat/plot/Trend.tsx), the agenda as a thread, the two sides of a comparison, and the cards of a menu. A plan's steps are the
 * board's own (chat/Outline.tsx). None of them is a box: a hairline, a brush of light under a word, or air, tells one
 * thing from another.
 */

/** A line of a slide: plain text, with its **bold** runs set in bold. */
export function Line({ text }: { text: string }) {
  return (
    <>
      {boldParts(text).map((p, i) => (p.bold ? <strong key={i}>{p.text}</strong> : p.text))}
    </>
  )
}

/** Points. `sized`: they are what the slide is about, so the fewer they are the larger they are written. */
export function Bullets({ bullets, sized = false }: { bullets: unknown; sized?: boolean }) {
  const lines = bulletLines(bullets)
  if (!lines.length) return null
  return (
    <ul className="vis-bullets" data-size={sized ? pointSize(bullets) : undefined}>
      {lines.map((l, i) => (
        // `--i`: its place, for the points that arrive one by one on a slide seen large (deck.css).
        <li key={i} className={l.depth ? 'sub' : undefined} style={{ '--i': i } as CSSProperties}>
          <Line text={l.text} />
        </li>
      ))}
    </ul>
  )
}

/** A word set apart (a badge, a kicker): in serif italics, never a pill, a chip or a capital. `lit`: it asks for a look, on the lamp's light. */
export function Tag({ children, lit = false }: { children: string; lit?: boolean }) {
  return (
    <span className="slide-tag">
      {lit && <Blot seed={slideSeed(children)} />}
      <span className="slide-tag-word">{children}</span>
    </span>
  )
}

/** The word above a title. */
export function Kicker({ children, lit = false }: { children: string; lit?: boolean }) {
  return (
    <p className="slide-kicker">
      <Tag lit={lit}>{children}</Tag>
    </p>
  )
}

/**
 * Figures: each a large serif number with its label under it and, when it has them, its change and its trend.
 * No boxes: on a wide sheet they stand side by side with air between them, as large as the longest of them allows
 * (`figureSize`); on a narrow one, one under the other with a hairline. Every figure of a line has the same rows
 * (deck.css): a change that one has and another does not is room under the label, never a label pushed down.
 * `beside`: they go with something else (a chart, a statement), in the width it leaves them.
 */
export function Figures({ metrics, locale, beside }: { metrics: unknown; locale: string; beside?: { width: number; most: number } }) {
  const list = Array.isArray(metrics) ? (metrics as SlideMetric[]).filter((m) => !!m && typeof m === 'object' && (typeof m.value === 'number' || typeof m.value === 'string')) : []
  if (!list.length) return null
  const values = list.map((m) => kpiValue(m, locale))
  const { size, across } = figureSize(values, beside)
  // One by itself, or four two and two, have room at their side: their small line is drawn there, and larger.
  const lines = !beside && across < 3 && list.length !== 2 ? 'beside' : undefined
  return (
    <dl className={beside ? 'slide-figures compact' : 'slide-figures'} data-n={list.length} data-lines={lines} style={{ '--figure': `${size}em`, '--across': across } as CSSProperties}>
      {list.map((m, i) => {
        // `data-trend`: it has its small line, which on a narrow sheet stands at the side and takes room from the words.
        const line = trendOf(m.trend)
        return (
          <div key={i} className="slide-figure" data-trend={line ? '' : undefined} style={{ '--i': i } as CSSProperties}>
            <dt>{typeof m.label === 'string' ? m.label : ''}</dt>
            <dd className="slide-figure-v">
              <span className="slide-figure-value">{values[i]}</span>
            </dd>
            {m.delta !== undefined && (
              <dd className="slide-figure-change">
                <small className={deltaTone(m)}>{deltaText(m, locale)}</small>
              </dd>
            )}
            {line && <Trend line={line} words={t('visual.tendencia', { first: kpiValue({ ...m, value: line.from }, locale), last: kpiValue({ ...m, value: line.to }, locale) })} />}
          </div>
        )
      })}
    </dl>
  )
}

/** The agenda as a thread: a dot for each point, the one she is at lit and the ones behind her quiet. */
export function Agenda({ items, current }: { items: unknown; current?: number }) {
  const list = Array.isArray(items) ? items : []
  const at = typeof current === 'number' ? current : -1
  return (
    <ol className="slide-agenda" data-many={list.length > 6 ? '' : undefined}>
      {list.map((it, i) => (
        // Where she is: a lit dot and a brush of light under it, not a colour.
        <li key={i} aria-current={at === i ? 'step' : undefined} data-where={at < 0 ? 'plain' : i < at ? 'past' : i === at ? 'here' : 'next'} style={{ '--i': i } as CSSProperties}>
          <SlideMark name={at === i ? 'here' : at < 0 || i < at ? 'past' : 'next'} />
          <span className="slide-agenda-text">{typeof it === 'string' ? it : ''}</span>
        </li>
      ))}
    </ol>
  )
}

/** One side of a comparison: its badge, its name, its figure and its points. The one that is recommended has the brush of light under its name. */
export function VersusPanel({ side, index }: { side: VersusSide | undefined; index: number }) {
  if (!side) return null
  return (
    <section className={side.highlight ? 'slide-versus-side highlight' : 'slide-versus-side'} style={{ '--i': index } as CSSProperties}>
      {side.badge && (
        <p className="slide-versus-badge">
          <Tag>{side.badge}</Tag>
        </p>
      )}
      <h4 className="slide-versus-head">{side.heading}</h4>
      {side.metric && <p className="slide-versus-metric">{side.metric}</p>}
      {side.text && (
        <p className="slide-versus-text">
          <Line text={side.text} />
        </p>
      )}
      <Bullets bullets={side.bullets} />
    </section>
  )
}

/** The cards of a menu: a name and its figure on one line, what it is under it, and a hairline between one and the next. */
export function Cards({ items, locale }: { items: SlideCard[]; locale: string }) {
  return (
    <ul className="slide-cards" data-n={items.length}>
      {items.map((c, i) => {
        // What asks for a look has the light under its badge or, without one, a brush of it under its name.
        const lit = litTone(c.tone)
        return (
          <li key={i} className="slide-card" data-tone={c.tone ?? 'neutral'} style={{ '--i': i } as CSSProperties}>
            {c.badge && (
              <p className="slide-card-badge">
                <Tag lit={lit}>{c.badge}</Tag>
              </p>
            )}
            <div className="slide-card-head">
              <h4 className="slide-card-title" data-lit={(lit && !c.badge) || undefined}>
                {c.title}
              </h4>
              {(typeof c.value === 'number' || typeof c.value === 'string') && <span className="slide-card-val">{kpiValue({ value: c.value }, locale)}</span>}
            </div>
            {c.subtitle && <p className="slide-card-sub">{c.subtitle}</p>}
            {c.detail && (
              <p className="slide-card-detail">
                <Line text={c.detail} />
              </p>
            )}
            {Array.isArray(c.bullets) && c.bullets.length > 0 && <Bullets bullets={c.bullets} />}
          </li>
        )
      })}
    </ul>
  )
}

/** One column of a two-column slide: its heading, its text and its points. */
export function Column({ column }: { column: SlideColumn | undefined }) {
  if (!column) return null
  return (
    <div className="slide-column">
      {column.heading && <p className="slide-heading">{column.heading}</p>}
      {column.text && (
        <p>
          <Line text={column.text} />
        </p>
      )}
      <Bullets bullets={column.bullets} />
    </div>
  )
}

/** What a slide comes to, in Faro's serif at the foot of the sheet. */
export const Take = ({ children }: { children: ReactNode }) => <p className="slide-take">{children}</p>
