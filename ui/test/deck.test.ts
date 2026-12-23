import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { ACROSS, chapterWord, deckOwnsKey, figureSize, FITS, formOf, mountedSlides, pointSize, presenterKey, quoteSize, rulerAt, runsAcross, shiftOf, slideNotes, slideSeed, slideTitle, titleSize, trendArea, trendLine, type KeyHop } from '../src/components/chat/visual/deck.ts'
import type { Slide } from '../src/components/chat/visual/types.ts'
import { html, load } from './support/render.ts'
import { cpuNow } from '../../server/test/support/wait.ts'

/*
 * A deck's rules (components/chat/visual/deck.ts) and the deck as it is drawn (chat/Deck.tsx): how each slide is composed
 * and how large its words are, only the slide on screen and its neighbours mounted, so forty open at once; the coast lags
 * behind the ink; the keys are the deck's from anywhere in it but a field or something that scrolls by itself (a drawn
 * arrow of its bar included); and the speaker notes are seen only large. What each design draws: laminas-arte.test.ts.
 */

// ── The arithmetic: components/chat/visual/deck.ts ──────────────────────────────────────────────────────────────────

test('only the slide on screen and its neighbours are mounted', () => {
  assert.deepEqual(mountedSlides(0, 40), { from: 0, to: 1 })
  assert.deepEqual(mountedSlides(5, 40), { from: 4, to: 6 })
  assert.deepEqual(mountedSlides(39, 40), { from: 38, to: 39 })
  assert.deepEqual(mountedSlides(70, 40), { from: 38, to: 39 })
  assert.deepEqual(mountedSlides(Number.NaN, 40), { from: 0, to: 1 })
  assert.deepEqual(mountedSlides(0, 1), { from: 0, to: 0 })
  assert.deepEqual(mountedSlides(0, 0), { from: 0, to: -1 }, 'no slide, none mounted')
})

test('while she slides, a slide is as far from the middle as it is: one to each side at most', () => {
  assert.equal(shiftOf(0, 300, 0), 0)
  assert.equal(shiftOf(0, 300, 1), 1)
  assert.equal(shiftOf(150, 300, 1), 0.5)
  assert.equal(shiftOf(150, 300, 0), -0.5)
  assert.equal(shiftOf(900, 300, 0), -1)
  assert.equal(shiftOf(0, 300, 7), 1)
  assert.equal(shiftOf(10, 0, 3), 0, 'a strip with no width yet')
})

test('a slide is composed by what it holds: a picture takes half of the sheet or all of it, a list stands beside its title, a table under it', () => {
  const form = (slide: object) => formOf(slide as Slide)
  assert.equal(form({ layout: 'title', title: 'Un año' }), 'alone')
  assert.equal(form({ layout: 'title', title: 'Un año', image: 'img_a' }), 'whole')
  for (const layout of ['section', 'quote', 'callout', 'closing']) assert.equal(form({ layout, title: 'x' }), 'alone', layout)
  assert.deepEqual([form({ layout: 'bullets', title: 'x', bullets: ['a'] }), form({ layout: 'bullets', title: 'x', bullets: ['a'], image: 'img_a' })], ['page', 'half'])
  // A picture alone is the sheet; with points to read it leaves them half; shown whole, it stands beside its words.
  assert.deepEqual([form({ layout: 'image', image: 'img_a' }), form({ layout: 'image', image: 'img_a', bullets: ['a'] }), form({ layout: 'image', image: 'img_a', fit: 'contain', bullets: ['a'] })], ['whole', 'half', 'beside'])
  assert.deepEqual([form({ layout: 'split', title: 'x', image: 'img_a' }), form({ layout: 'split', title: 'x', chart: { type: 'bar' } })], ['half', 'beside'])
  for (const layout of ['agenda', 'timeline', 'choice']) assert.deepEqual([form({ layout, title: 'x' }), form({ layout }), form({ layout, title: '  ' })], ['beside', 'page', 'page'], `${layout}: with no title there is nothing to stand beside`)
  // What is as tall as it is wide wants the whole height; a plan that runs across, the whole width.
  assert.deepEqual(['gauge', 'radar', 'quadrant', 'bar', 'line'].map((type) => form({ layout: 'chart', title: 'x', chart: { type } })), ['beside', 'beside', 'beside', 'page', 'page'])
  const plan = (n: number, style?: string) => form({ layout: 'steps', title: 'x', style, items: Array.from({ length: n }, () => ({ title: 'y' })) })
  assert.deepEqual([plan(4, 'track'), plan(ACROSS + 1, 'track'), plan(4, 'numbered')], ['page', 'beside', 'beside'])
  assert.deepEqual([runsAcross({ style: 'track', items: [1] }), runsAcross({ style: 'track' }), runsAcross({ style: 'track', items: [1, 2] })], [false, false, true])
  for (const layout of ['metric', 'table', 'comparison', 'cards', 'columns', 'versus', 'links']) assert.equal(form({ layout, title: 'x' }), 'page', layout)
  assert.equal(form({ layout: 'noon' }), 'page', 'a design nobody knows is a page')
})

test('a gallery stands beside its title when its pictures come out larger there than in the band under it', () => {
  const gallery = (...shapes: [number, number][]) => formOf({ layout: 'gallery', title: 'Las casas', images: shapes.map((px, i) => ({ image: `img_${i}`, px })) } as unknown as Slide)
  assert.equal(gallery([1600, 900], [1600, 900], [1600, 900]), 'page', 'three wide ones in a row')
  assert.equal(gallery([900, 1600]), 'beside', 'a tall one by itself')
  assert.equal(formOf({ layout: 'gallery', title: 'x', images: [] } as unknown as Slide), 'page')
})

test('words are written by how many there are: a long title smaller, a few short points large, a page of them at the sheet\'s letter', () => {
  assert.deepEqual(['x'.repeat(36), 'x'.repeat(37), 'x'.repeat(65), 'x'.repeat(111), `  ${'x'.repeat(36)}  `].map(titleSize), [undefined, 'm', 'l', 'xl', undefined])
  assert.equal(pointSize(['Una', 'Dos', 'Tres']), 'l')
  assert.equal(pointSize(['Una', 'x'.repeat(71)]), 'm')
  assert.equal(pointSize(['a', 'b', 'c', 'd', 'e']), 'm')
  assert.equal(pointSize(['a', 'b', 'c', 'd', 'e', 'f']), undefined)
  assert.equal(pointSize(['x'.repeat(200), 'x'.repeat(200)]), undefined)
})

test('figures are as large as the longest of them lets a line of them be; four that would come out small stand two and two', () => {
  assert.deepEqual(figureSize(['771']), { across: 1, size: 6.4 })
  assert.deepEqual(figureSize(['5', '8', '9']), { across: 3, size: 3.8 })
  const long = figureSize(['1.234.567,89 €', '12', '3'])
  assert.ok(long.across === 3 && long.size < 3.8, 'the longest decides for all of them')
  assert.equal(figureSize(['771', '8,9', '63 %', '117,30 €']).across, 2)
  assert.deepEqual(figureSize(['1', '2', '3', '4']), { across: 4, size: 3 })
  assert.equal(figureSize(['1', '2', '3', '4', '5']).across, 3)
  // Beside something else there is less room for them, and they never weigh more than it.
  assert.deepEqual(figureSize(['21', '9,3', '7'], { width: 16, most: 2.4 }), { across: 2, size: 2.4 })
  assert.deepEqual([...FITS], [...FITS].sort((a, b) => b - a), 'the largest is tried first')
})

test('what a slide says aloud, and its notes: text only, cut at 600, nothing when there is none', () => {
  assert.equal(slideNotes({ notes: '  Empieza por octubre.  ' }), 'Empieza por octubre.')
  assert.equal(slideNotes({ notes: 'x'.repeat(900) })!.length, 600)
  for (const s of [{}, { notes: 7 }, { notes: '   ' }, null, 'notes']) assert.equal(slideNotes(s), undefined)
  assert.equal(slideTitle({ layout: 'bullets', title: 'Lo **que** cambió' }), 'Lo que cambió')
  assert.equal(slideTitle({ layout: 'quote', quote: 'La luz no se apaga' }), 'La luz no se apaga')
  assert.equal(slideTitle({ layout: 'metric', metrics: [{ label: 'Gasto', value: 3 }] }), 'Gasto')
  assert.equal(slideTitle({ layout: 'image', image: 'img_a' }), '')
  assert.equal(slideTitle(undefined), '')
})

test('a figure\'s small line of ink: straight segments across its box, its dot where it ends; nothing to draw, none', () => {
  const line = trendLine([1, 3, 2, 5], 70, 16)!
  assert.match(line.d, /^M[\d. ]+(L[\d. ]+){3}$/, 'only M and L')
  assert.deepEqual(line.end, { x: 68, y: 2 }, 'the highest at the end, at the top right inside the box')
  assert.equal(trendLine([4, 4, 4], 70, 16)!.end.y, 8, 'a flat line in the middle')
  assert.equal(trendLine([1, Number.NaN, 'x', 3], 70, 16)!.d.split('L').length, 2, 'what is not a number is left out')
  for (const bad of [[1], [], 'x', Array.from({ length: 61 }, (_, i) => i), null]) assert.equal(trendLine(bad, 70, 16), undefined)
})

test('the area under a figure\'s line: the same line, closed down to the base of its box, ready to be painted', () => {
  const area = trendArea([1, 3, 2, 5], 70, 16)!
  assert.equal(area.d, trendLine([1, 3, 2, 5], 70, 16)!.d, 'the line of ink is the same')
  assert.deepEqual([area.from, area.to, area.base], [1, 5, 14], 'where it begins, where it ends and the base it stands on')
  assert.match(area.area, /^M[\d. ]+(L[\d. ]+){3}L68 14L2 14Z$/, 'down from the end to the base, back along it to the start')
  assert.match(area.area, /^[ML\d. Z]+$/, 'only the commands the paint can read')
  assert.equal(trendArea([1, Number.NaN, 4], 70, 16)!.from, 1, 'what is not a number is left out here as well')
  for (const bad of [[1], [], 'x', Array.from({ length: 61 }, (_, i) => i), null]) assert.equal(trendArea(bad, 70, 16), undefined)
})

test('a quote is set large for a phrase and smaller for a paragraph; the drawings of a slide have the seed of their words', () => {
  assert.deepEqual([quoteSize('Quien no ha subido al Teide no ha visto Canarias.'), quoteSize('x'.repeat(101)), quoteSize('x'.repeat(221)), quoteSize(undefined), quoteSize(7)], [undefined, 'l', 'xl', undefined, undefined])
  assert.equal(quoteSize(`  ${'x'.repeat(100)}  `), undefined, 'its spaces are not words')
  assert.equal(slideSeed('Puerto de la Cruz'), slideSeed('  puerto de la CRUZ '), 'the same words, however they are written')
  assert.ok(Number.isInteger(slideSeed('Costa Adeje')) && slideSeed('Costa Adeje') >= 0 && slideSeed('Costa Adeje') < 997)
  assert.notEqual(slideSeed('Norte'), slideSeed('Sur'))
})

test('a chapter\'s number is a numeral up to three characters and a word of its own from the fourth: «Parte II» is not a huge «Parte…»', () => {
  for (const numeral of ['7', '12', 'II', 'XII', '2.3', ' 4 ']) assert.equal(chapterWord(numeral), false, numeral)
  for (const word of ['Parte II', 'Capítulo 3', 'Acto primero', 'XIII']) assert.equal(chapterWord(word), true, word)
  for (const nothing of [undefined, null, 7, '', '   ', {}]) assert.equal(chapterWord(nothing), false)
  assert.equal(chapterWord('éééé'), true, 'by characters, not by bytes')
})

test('the deck\'s keys: from anywhere in it, a drawn arrow of its bar included; never a field\'s, never what scrolls by itself', () => {
  const plain: KeyHop = { field: false, scrollsX: false, scrollsY: false }
  const wide: KeyHop = { field: false, scrollsX: true, scrollsY: false }
  const tall: KeyHop = { field: false, scrollsX: false, scrollsY: true }
  const field: KeyHop = { field: true, scrollsX: false, scrollsY: false }
  for (const key of ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']) {
    assert.equal(deckOwnsKey(key, []), true, `the deck itself: ${key}`)
    assert.equal(deckOwnsKey(key, [plain, plain]), true, `a button of its bar: ${key}`)
    assert.equal(deckOwnsKey(key, [plain], true), false, `a key a chart used: ${key}`)
    assert.equal(deckOwnsKey(key, [field]), false, `a field: ${key}`)
  }
  assert.equal(deckOwnsKey('ArrowRight', [plain, wide]), false, 'a wide table scrolls across')
  assert.equal(deckOwnsKey('PageDown', [plain, wide]), true)
  assert.equal(deckOwnsKey('PageDown', [tall]), false, 'a long slide scrolls down')
  assert.equal(deckOwnsKey('ArrowRight', [tall]), true)
  assert.equal(deckOwnsKey('Home', [wide]), false)
  assert.equal(deckOwnsKey('Home', [tall]), false)
  for (const key of ['ArrowUp', 'Enter', ' ', 'a']) assert.equal(deckOwnsKey(key, []), false, key)
  assert.deepEqual(['f', 'F', 'n', 'N', 'x'].map(presenterKey), ['screen', 'screen', 'notes', 'notes', undefined])
})

test('a pointer on the ruler stands for a slide', () => {
  assert.deepEqual([rulerAt(0, 200, 24), rulerAt(200, 200, 24), rulerAt(100, 200, 24), rulerAt(-10, 200, 24), rulerAt(500, 200, 24), rulerAt(50, 0, 24), rulerAt(5, 200, 1)], [0, 23, 12, 0, 23, 0, 0])
})

// ── The deck as it is drawn: chat/Deck.tsx ──────────────────────────────────────────────────────────────────────────

const sheet = ({ slide }: { slide: { title: string } }) => createElement('article', { className: 'slide' }, slide.title)
const slides = (n: number, notes = false) => Array.from({ length: n }, (_, i) => createElement(sheet as never, { key: i, slide: { layout: 'bullets', title: `Lámina ${i + 1}`, ...(notes ? { notes: `Nota ${i + 1}` } : {}) } }))

test('forty slides open at once: three sheets at most are drawn, the rest are empty sheets of the same width', async () => {
  const { Deck } = await load<{ Deck: (p: unknown) => unknown }>('src/chat/Deck.tsx')
  html(createElement(Deck as never, { label: 'Calentar' }, slides(3)))
  const started = cpuNow()
  const out = html(createElement(Deck as never, { label: 'Cuarenta' }, slides(40, true)))
  const took = cpuNow() - started
  assert.ok(took <= 100, `${took.toFixed(1)} ms`)
  assert.equal((out.match(/class="slide"/g) ?? []).length, 2, 'the first and its neighbour')
  assert.equal((out.match(/class="deck-page"/g) ?? []).length, 40)
  assert.equal((out.match(/<li class="deck-page"[^>]*inert=""[^>]*aria-hidden="true"/g) ?? []).length, 39, 'only the visible slide can take focus, including when a neighbour is mounted')
  // Beyond ten, the ruler (with its words for a screen reader) instead of a button per slide; drawn controls, no Icon.
  assert.match(out, /role="slider"[^>]*aria-valuetext="Diapositiva 1 de 40: Lámina 1"/)
  assert.doesNotMatch(out, /deck-dots/)
  assert.match(out, /aria-label="Siguiente"/)
  assert.doesNotMatch(out, /class="icon/)
  // Its notes are never drawn in the conversation, nor their control.
  assert.doesNotMatch(out, /Nota \d|deck-notes|Notas del orador/)
  // A few slides: a button for each, the one on screen marked as where she is.
  const few = html(createElement(Deck as never, { label: 'Pocas' }, slides(4)))
  assert.deepEqual([...few.matchAll(/aria-label="(Ir a la diapositiva \d)"/g)].map((m) => m[1]), ['Ir a la diapositiva 1', 'Ir a la diapositiva 2', 'Ir a la diapositiva 3', 'Ir a la diapositiva 4'])
  assert.equal((few.match(/aria-current="step"/g) ?? []).length, 1)
})
