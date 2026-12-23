import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cleanPageDescription,
  metaParts,
  publisherName,
  readMinutesOf,
  splitEditorialNote,
} from '../src/components/chat/articles.ts'
import { readerView } from '../src/components/chat/reader.ts'
import { describeStep, words } from '../src/components/chat/steps.ts'
import { readStretch } from '../src/components/chat/thread.ts'
import { galleryImages, galleryMode, linkCards, visualImages } from '../src/components/chat/visual/read.ts'
import { workSummary } from '../src/components/chat/work.ts'
import type { Message } from '../src/api/store.ts'
import esArticulos from '../src/i18n/es/articulos.ts'
import enArticulos from '../src/i18n/en/articulos.ts'
import esChat from '../src/i18n/es/chat.ts'
import enChat from '../src/i18n/en/chat.ts'
import esVisual from '../src/i18n/es/visual.ts'
import enVisual from '../src/i18n/en/visual.ts'
import { tIn } from '../src/i18n/index.ts'

/*
 * Articles and pictures in the chat, on the page:
 *  - Enriched article cards (note + description together, quote, highlights ≤ 4, readMinutes, visible one-tap actions
 *    with zero timer leaks and zero layout shift).
 *  - Reader context (note + highlights + direct Ask/Open outside/Copy actions).
 *  - What a gallery may say, dedup in readStretch, and work.ts labels.
 * How the cards and the reader look in a page is in recortes.test.ts; how the pictures do, in imagenes-en-el-chat.test.ts.
 */

// ── 1. Pure model & reader parsing ──────────────────────────────────────────────────────────────────────

test('read.ts & reader.ts & articles.ts parse highlights (max 4), readMinutes, and gallery editorial fields safely', () => {
  const [card] = linkCards([
    {
      url: 'https://diario.example/faro',
      site: 'diario.example',
      title: 'El faro vuelve',
      note: 'Motivo de Faro',
      description: 'Descripción real del artículo',
      quote: 'La linterna se apagó en 1981',
      highlights: ['Punto 1', 'Punto 2', 'Punto 3', 'Punto 4', 'Punto 5 sobrante'],
      readMinutes: 7,
      readable: true,
      ref: 0,
    },
  ])
  assert.equal(card!.note, 'Motivo de Faro')
  assert.equal(card!.description, 'Descripción real del artículo')
  assert.deepEqual(card!.highlights, ['Punto 1', 'Punto 2', 'Punto 3', 'Punto 4'])
  assert.equal(card!.readMinutes, 7)
  assert.equal(readMinutesOf(card!), 7)
  assert.deepEqual(metaParts(card!), ['diario.example', '7 min'])

  // Invalid highlights / readMinutes are dropped cleanly
  const [bad] = linkCards([{ url: 'https://diario.example/b', title: 'B', highlights: [123, '   '], readMinutes: 0 }])
  assert.equal(bad!.highlights, undefined)
  assert.equal(bad!.readMinutes, undefined)

  // ReaderView preserves highlights and readMinutes
  const rv = readerView({
    v: 1,
    readable: true,
    url: 'https://diario.example/faro',
    site: 'diario.example',
    title: 'El faro',
    note: 'Nota editorial',
    highlights: ['Clave A', 'Clave B', 'Clave C', 'Clave D', 'Clave E'],
    readMinutes: 5,
    blocks: [{ t: 'p', runs: [{ s: 'Texto.' }] }],
    toc: [],
  })
  assert.ok(rv && rv.readable)
  assert.deepEqual(rv.highlights, ['Clave A', 'Clave B', 'Clave C', 'Clave D'])
  assert.equal(rv.readMinutes, 5)

  // Gallery editorial fields & mode
  assert.equal(galleryMode('proof'), 'proof')
  assert.equal(galleryMode('compare'), 'compare')
  assert.equal(galleryMode('resource'), 'resource')
  assert.equal(galleryMode('desconocido'), undefined)
  const imgs = galleryImages([
    { image: 'img_step1', label: 'Paso 1', caption: 'Abrí el panel', detail: 'Antes del cambio', site: 'ejemplo.org' },
    { image: '/Users/me/secret.png', label: 'No debe pasar' },
    { image: 'https://mal.example/a.png' },
  ])
  assert.deepEqual(imgs, [{ image: 'img_step1', label: 'Paso 1', caption: 'Abrí el panel', detail: 'Antes del cambio', site: 'ejemplo.org' }])
})

// ── 2. Editorial Links.tsx & Reader.tsx: mastheads, rubrics, single voice (never note + raw SEO soup), zero pill-button slop ──

test('mastheads, the rubric Faro gives a story, and the own line of a page cleaned', () => {
  assert.equal(publisherName('www.theguardian.com'), 'The Guardian')
  assert.equal(publisherName('washingtonexaminer.com'), 'Washington Examiner')
  assert.equal(publisherName('amazon.com'), 'Amazon')
  assert.equal(publisherName('diario.example'), 'diario.example')
  assert.deepEqual(splitEditorialNote('Noticia · La victoria eleva el recuento.'), { rubric: 'Noticia', body: 'La victoria eleva el recuento.' })
  assert.deepEqual(splitEditorialNote('Mejor oferta verificada por US$39.90.'), { body: 'Mejor oferta verificada por US$39.90.' })
  assert.equal(cleanPageDescription('Amazon.com: Hervidor Ejemplo 2 : Hogar', 'Hervidor Ejemplo 2'), 'Hervidor Ejemplo 2 : Hogar')
})


test('a picture that was generated and then shown is shown once', () => {
  const msg = (m: Partial<Message>): Message => ({ id: 'm', seq: 1, conversationId: 'c', role: 'tool', content: '', source: 'tool', hidden: false, createdAt: '', ...m }) as Message
  const generated = msg({ id: 't1', seq: 1, toolName: 'image_generate', images: [{ id: 'img_only1', mime: 'image/png' }] })
  const shown = msg({
    id: 't2',
    seq: 2,
    toolName: 'show_image',
    visual: { v: 1, kind: 'board', locale: 'es', charts: [{ type: 'gallery', mode: 'resource', images: [{ image: 'img_only1', caption: 'Vista' }] }] },
  })
  assert.deepEqual(visualImages(shown.visual), ['img_only1'])
  assert.deepEqual(readStretch({ messages: [generated, shown] }, 'c').pictures, [])
})

// ── 4. work.ts / steps.ts labels for show_image (ES & EN) + i18n parity ─────────────────────────────────

test('steps.ts and work.ts label show_image cleanly in ES and EN, and all new i18n keys match', () => {
  assert.deepEqual(Object.keys(esArticulos).sort(), Object.keys(enArticulos).sort(), 'articulos ES/EN parity')
  assert.deepEqual(Object.keys(esChat).sort(), Object.keys(enChat).sort(), 'chat ES/EN parity')
  assert.deepEqual(Object.keys(esVisual).sort(), Object.keys(enVisual).sort(), 'visual ES/EN parity')

  assert.equal(words('show_image')[0], 'showimage')
  assert.equal(describeStep({ id: '1', name: 'show_image', args: { image: 'last', title: 'Mapa' }, pending: false }, new Map(), true).title, 'Te mostré una imagen')
  assert.equal(describeStep({ id: '2', name: 'show_image', args: { mode: 'compare', images: [{ image: 'a' }, { image: 'b' }] }, pending: false }, new Map(), true).title, 'Te mostré una comparativa')
  assert.equal(describeStep({ id: '3', name: 'show_image', args: { mode: 'proof', images: [{ image: 'a' }] }, pending: false }, new Map(), true).title, 'Te mostré cómo quedó')
  assert.equal(describeStep({ id: '4', name: 'show_image', args: { mode: 'proof', images: [{ image: 'a' }, { image: 'b' }] }, pending: false }, new Map(), true).title, 'Te mostré el paso a paso')

  const turn = [
    { id: 'a', seq: 1, conversationId: 'c', role: 'assistant', content: '', source: 'agent', hidden: false, createdAt: '', toolCalls: [{ id: 'k1', name: 'show_image', arguments: JSON.stringify({ image: 'last' }) }] },
    { id: 'r', seq: 2, conversationId: 'c', role: 'tool', content: 'Mostré a tu persona una imagen.', toolCallId: 'k1', toolName: 'show_image', source: 'tool', hidden: false, createdAt: '' },
  ] as Message[]
  assert.equal(workSummary(turn).text, 'Te mostré una imagen')

  // English labels via tIn('en', ...)
  assert.equal(tIn('en', 'chat.mostroUnaImagen'), 'Showed you an image')
  assert.equal(tIn('en', 'chat.mostroUnaComparativa'), 'Showed you a comparison')
  assert.equal(tIn('en', 'chat.mostroUnPasoAPaso'), 'Showed you step by step')
  assert.equal(tIn('en', 'chat.mostroComoQuedo'), 'Showed you how it turned out')
  assert.equal(tIn('en', 'articulos.leerAqui'), 'Read here')
  assert.equal(tIn('en', 'articulos.leerAquiMin', { n: 5 }), 'Read here · 5 min')
  assert.equal(tIn('en', 'articulos.abrirFuera'), 'Open outside')
  assert.equal(tIn('en', 'visual.pasoN', { n: 2 }), 'Step 2')
})

// ── 5. CSS invariants: WCAG AA contrast, 320px compare stacking, coarse touch targets, motion guards ────
