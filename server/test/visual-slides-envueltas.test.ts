import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LIMITS, readBoard, readDeck } from '../src/tools/visual-schema.ts'

const title = 'Propuesta de ascensor'
const subtitle = 'Reunión de vecinos'
const offers = { layout: 'versus', title: 'Presupuestos recibidos',
  left: { heading: 'Orona', metric: '35.900 €' }, right: { heading: 'Schindler', metric: '41.500 €' }, verdict: 'Otis: 38.000 €' }
const values = { layout: 'chart', chart: { type: 'bar', labels: ['Orona', 'Otis', 'Schindler'], series: [{ name: 'Precio', values: [35900, 38000, 41500] }] } }
const slides = [{ layout: 'title', kicker: 'Reunión' }, offers, values, { layout: 'closing', bullets: ['Votar la propuesta'] }]
const encoded = JSON.stringify(slides)
const packed = (value: string) => ({ title: `${title}\nsubtitle=${subtitle}\nslides=${value}` })

test('the complete deck and prices survive both forms seen in meeting requests, including the unnamed cover', () => {
  const canonical = readDeck({ title, subtitle, slides: [{ ...slides[0], title }, ...slides.slice(1)] })
  assert.ok(canonical.value)
  assert.equal(canonical.value.deck.slides.length, slides.length)
  const unfinished = encoded.slice(0, -1)
  for (const raw of [packed(encoded), packed(unfinished), { title, subtitle, slides: unfinished }]) {
    const result = readDeck(raw)
    assert.deepEqual(result.value, canonical.value)
    assert.equal(result.leftOut, undefined)
    assert.ok(result.issues.some((i) => i.severity === 'fixed' && i.path === 'slides[0].title'))
    assert.ok(result.issues.some((i) => i.severity === 'fixed' && i.path !== 'slides[0].title'))
  }
})

test('packed decks accept a missing subtitle, CRLF, locale and escaped braces in text; an explicit cover title wins', () => {
  const slides = [{ layout: 'title', title: 'Portada' }, { layout: 'section', title: 'Literal }] en un título' }]
  const result = readDeck({ title: `Deck\r\nslides=${JSON.stringify(slides)}`, locale: 'en-US' })
  assert.deepEqual(result.value, readDeck({ title: 'Deck', slides, locale: 'en-US' }).value)
  assert.deepEqual(result.issues.map((i) => i.path), ['title'])
})

test('truncation inside an object, trailing content and conflicting or duplicate top-level fields require a fresh call', () => {
  for (const raw of [
    packed(encoded.slice(0, -2)), packed(encoded + '\nextra=2'), packed(encoded + '\nslides=' + encoded),
    packed('[{"layout":"title","title":"Unfinished'), packed('[{"layout":"title"},'),
    { ...packed(encoded), slides }, { ...packed(encoded), diapositivas: slides }, { ...packed(encoded), subtitle: 'Otra reunión' },
    { title: `${title}\nsubtitle=A\nsubtitle=B\nslides=${encoded}` },
    { title, slides: encoded.slice(0, -2) }, { title, slides: encoded.slice(0, -1), pages: [offers] },
  ]) {
    const result = readDeck(raw)
    assert.equal(result.value, undefined, JSON.stringify(raw))
    assert.ok(result.issues.some((i) => i.severity === 'error'))
  }
  assert.equal(readBoard(packed(encoded)).value, undefined)
})

test('a repaired envelope cannot silently drop any slide, even within the usual allowance; size limits still apply', () => {
  const invalid = [{ layout: 'title', title }, offers, { layout: 'unavailable', title: 'Tercera oferta' }, values]
  assert.deepEqual(readDeck({ title, slides: invalid }).leftOut, [2])
  for (const input of [packed(JSON.stringify(invalid)), packed(JSON.stringify(Array.from({ length: LIMITS.slides + 1 }, () => offers))), packed(' '.repeat(LIMITS.bytes) + encoded)]) {
    const result = readDeck(input)
    assert.equal(result.value, undefined)
    assert.ok(result.issues.some((i) => i.severity === 'error'))
  }
})

test('only the first, unnamed title slide inherits the deck title, including in an ordinary array', () => {
  const cover = { layout: 'title', byline: 'El comité' }
  const final = { layout: 'closing', bullets: ['Votar'] }
  const show = (items: object[]) => readDeck({ title, slides: items })
  const expected = show([{ ...cover, title }, offers, final])
  for (const data of [[cover, offers, final], JSON.stringify([cover, offers, final])]) {
    const result = readDeck({ title, slides: data })
    assert.deepEqual(result.value, expected.value)
    assert.deepEqual(result.issues.map((i) => [i.severity, i.path]), [['fixed', 'slides[0].title']])
  }
  assert.deepEqual(show([{ layout: 'section' }, offers, final]).leftOut, [0])
  assert.deepEqual(show([{ ...cover, title: 'Introducción' }, cover, offers, final]).leftOut, [1])
  assert.deepEqual(show([{ ...cover, title: '' }, offers, final]).leftOut, [0])
  const explicit = show([{ ...cover, heading: 'Introducción' }, offers, final])
  assert.equal(explicit.value?.deck.slides[0]?.title, 'Introducción')
  assert.equal(explicit.issues.length, 0)
})
