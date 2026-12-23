import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ResearchReads } from '../src/tools/research-reads.ts'
import { quotationsIn, quotesRead } from '../src/tools/quotations.ts'
import type { PageReading } from '../src/tools/page-reader.ts'

const page = (url: string, text: string, more: Partial<PageReading> = {}): PageReading => ({ url, title: 'Informe', text, at: 0, ...more })
const review = page('https://observatorio.example/vega',
  'El telescopio **Vega** pesa poco. [La batería](https://tienda.example/bateria) dura nueve noches seguidas, incluso con frío.\n\nIt doesn’t need a tripod — at least for me — on a calm night.')
const thread = page('https://www.reddit.com/r/telescopes/comments/abc123/vega/', '', { title: 'Vega en el balcón', thread: { via: 'reddit', post: '¿Alguien lo usa a diario en un balcón pequeño?', comments: [
  { url: 'https://www.reddit.com/r/telescopes/comments/abc123/vega/c1/', author: 'azul', body: 'A mí me duró cuatro noches y luego tuve que cargarlo.' },
  { url: 'https://www.reddit.com/r/telescopes/comments/abc123/vega/c2/', author: 'roja', body: 'Lo devolví porque la montura temblaba con cualquier viento.' },
] } })
thread.text = [thread.thread!.post, ...thread.thread!.comments.map(one => one.body)].join('\n\n')
const where = (text: string, pages = [review, thread]) => quotationsIn(text, pages).map(one => [one.text, one.url])

test('what is quoted word for word is found, whatever its signs, accents, capitals and links', () => {
  assert.deepEqual(where('Según el informe, «la bateria dura NUEVE noches seguidas».'), [['la bateria dura NUEVE noches seguidas', review.url]])
  assert.deepEqual(where('It says “It doesn\'t need a tripod - at least for me”.'), [['It doesn\'t need a tripod - at least for me', review.url]])
  assert.deepEqual(where('Dice "la **batería** dura nueve noches […] incluso con frío".'), [['la **batería** dura nueve noches […] incluso con frío', review.url]])
  assert.deepEqual(where('> La batería dura nueve noches seguidas — observatorio.example'), [['La batería dura nueve noches seguidas', review.url]])
})

test('of a thread, the comment that says it; what nobody wrote is not found', () => {
  assert.deepEqual(where('u/roja lo devolvió: «Lo devolví porque la montura temblaba con cualquier viento».'), [['Lo devolví porque la montura temblaba con cualquier viento', thread.thread!.comments[1]!.url]])
  assert.deepEqual(where('Preguntan «¿Alguien lo usa a diario en un balcón pequeño?».'), [['¿Alguien lo usa a diario en un balcón pequeño?', thread.url]])
  // Each half is somebody else's.
  assert.deepEqual(where('Uno dice «A mí me duró cuatro noches… porque la montura temblaba con cualquier viento».'), [['A mí me duró cuatro noches… porque la montura temblaba con cualquier viento', undefined]])
  assert.deepEqual(where('Uno dice «Lo mejor que he comprado en toda mi vida».'), [['Lo mejor que he comprado en toda mi vida', undefined]])
})

test('names, code and scattered words are no quotation, and of two that say the same the named one is the source', () => {
  assert.deepEqual(where('El «Vega» y el «Observatorio de la Costa», con `print("la batería dura nueve noches seguidas")`.\n\n```\n"la batería dura nueve noches seguidas"\n```'), [])
  assert.deepEqual(where('Dice «la … batería … dura … nueve … noches … seguidas».'), [])
  const copy = page('https://copia.example/vega', review.text)
  assert.equal(where(`Dice «la batería dura nueve noches seguidas» ([copia](${copy.url})).`, [review, copy])[0]![1], copy.url)
  assert.equal(where('Dice «la batería dura nueve noches seguidas».', [review, copy])[0]![1], review.url)
})

test('an answer keeps only what it quotes from what was given to it', () => {
  const reads = new ResearchReads(), helper = reads.fork()
  helper.give(review)
  const answer = 'El informe dice «la batería dura nueve noches seguidas» y tu madre «que no compres más trastos para casa».'
  assert.deepEqual(quotesRead(answer, reads), [{ text: 'la batería dura nueve noches seguidas', url: review.url }])
  reads.clear()
  assert.equal(quotesRead(answer, reads).length, 1, 'a pause does not take away what was read')
  assert.deepEqual(quotesRead(answer), [])
  assert.deepEqual(quotationsIn(answer + '\n\nSegún u/roja, «esto se rompe al segundo día de uso».', reads.given).map(one => [!!one.url, one.cited]), [[true, false], [false, false], [false, true]])
})

test('checking a long answer against many long pages does not hold anybody up', () => {
  const words = Array.from({ length: 6000 }, (_, i) => 'palabra' + i % 977).join(' ')
  const pages = Array.from({ length: 80 }, (_, i) => page(`https://sitio${i}.example/`, words + ` cierre número ${i} de toda la serie`))
  const answer = Array.from({ length: 30 }, (_, i) => `Uno dice «cierre número ${i * 3} de toda la serie» y otro «esto no lo dijo nadie en ningún sitio».`).join('\n\n')
  const before = performance.now()
  assert.equal(quotationsIn(answer, pages).filter(one => one.url).length, 27)
  const took = performance.now() - before
  assert.ok(took < 700, `${Math.round(took)} ms`)
})
