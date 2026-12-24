import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageLib, typedCheck } from '../src/agent-page.ts'
import { Field, oneElementPage } from './support/pagina-de-un-campo.ts'

/*
 * browser_type says it typed only what the field holds: the page may format it (spaces, a phone's separators, a
 * currency sign, a date field's own order), never read it as another amount or another day. When it did, the agent
 * hears what the field holds instead. Invented data.
 */

const lib = pageLib() as any
const holding = (value: string, type = 'text') => {
  const el = Object.assign(new Field(), { type })
  el.value = value
  return { ...lib, findRef: () => el }
}

test('an amount the page kept as another one is not typed: «1.250» shown as 1,25 or 12,50; the same amount formatted is', () => {
  assert.equal(typedCheck(holding('1,25'), { ref: 'e1', text: '1.250', before: '' }).ok, false)
  assert.equal(typedCheck(holding('12,50'), { ref: 'e1', text: '1250', before: '' }).ok, false)
  assert.equal(typedCheck(holding('12500'), { ref: 'e1', text: '1250', before: '' }).ok, false)
  // What it does hold, as a reading shows it.
  assert.equal(typedCheck(holding('1,25'), { ref: 'e1', text: '1.250', before: '' }).holds, '1,25')
  for (const shown of ['1.250', '1,250', '1 250', '1.250,00', '$1,250.00', '1250 €']) {
    assert.equal(lib.typedMatches(shown, '1250'), true, shown)
  }
  assert.equal(lib.typedMatches('1250,50', '1.250,50'), true)
  // Kept just as it was typed, it is what was typed, whatever amount the page takes it for.
  for (const typed of ['1.250', '10.000', '1,250', '-1.250']) assert.equal(lib.typedMatches(typed, typed), true, typed)
  // Typed as one that could be two amounts, and shown as another way of writing it: not confirmed, and told.
  assert.equal(lib.typedMatches('1250', '1.250'), false)
})

test('a long number is the same digits, whatever signs group them: one that lost its last digits, or one, is not what was typed', () => {
  // An account number and a reference read by a page as a number, past what one keeps exactly.
  assert.equal(lib.typedMatches('21000418450200051000', '21000418450200051332'), false)
  assert.equal(lib.typedMatches('12345678901234567000', '12345678901234567890'), false)
  assert.equal(lib.typedMatches('2100041845020005133', '21000418450200051332'), false)
  assert.equal(lib.typedMatches('21000418450200051332', '0021000418450200051332'), false)
  assert.equal(typedCheck(holding('21000418450200051000'), { ref: 'e1', text: '21000418450200051332', before: '' }).holds, '21000418450200051000')
  // Grouped another way, the same digits.
  for (const shown of ['2100 0418 4502 0005 1332', '2100-0418-4502-0005-1332', "21'000'418'450'200'051'332", '21.000.418.450.200.051.332', '21000418450200051332']) {
    assert.equal(lib.typedMatches(shown, '21000418450200051332'), true, shown)
    assert.equal(lib.typedMatches('21000418450200051332', shown), true, shown)
  }
  // An amount grouped with an apostrophe is the amount; one that could be two amounts stays unconfirmed in another form.
  assert.equal(lib.typedMatches("1'250", '1250'), true)
  assert.equal(lib.typedMatches("1'250", '1.250'), false)
  assert.equal(lib.typedMatches("1'250,00", '1250'), true)
})

test('a long amount is its digits and where its decimal point is: the signs that group it may change, the point may not go or move', () => {
  // An exact amount of eighteen decimals, the field keeping the digits only; cents dropped into the whole; the point one place on.
  assert.equal(lib.typedMatches('1234567890123456789', '1.234567890123456789'), false)
  assert.equal(lib.typedMatches('1234567890123456789', '1,234567890123456789'), false)
  assert.equal(lib.typedMatches('123456789012345678', '1234567890123456,78'), false)
  assert.equal(lib.typedMatches('12345678901234567,8', '1234567890123456,78'), false)
  assert.equal(typedCheck(holding('1234567890123456789'), { ref: 'e1', text: '1.234567890123456789', before: '' }).ok, false)
  // The same amount: grouped another way, the other decimal sign, trailing zeros of its decimals.
  for (const shown of ['1.234.567.890.123.456,78', '1,234,567,890,123,456.78', "1'234'567'890'123'456.78", '1234567890123456.78', '1234567890123456,780']) assert.equal(lib.typedMatches(shown, '1234567890123456,78'), true, shown)
  assert.equal(lib.typedMatches('1234567890123456', '1234567890123456.00'), true)
})

test('a long amount below zero stays below zero: a field that drops its minus or its brackets, or adds one, holds another amount', () => {
  // The field lost the sign, or added one.
  assert.equal(lib.typedMatches('1234567890123456.78', '-1234567890123456.78'), false)
  assert.equal(lib.typedMatches('12345678901234567890', '-12345678901234567890'), false)
  assert.equal(lib.typedMatches('-1234567890123456.78', '1234567890123456.78'), false)
  assert.equal(lib.typedMatches('−1234567890123456.78', '1234567890123456.78'), false)
  // An account's debt in brackets is below zero: without them it is not.
  assert.equal(lib.typedMatches('1234567890123456.78', '(1234567890123456.78)'), false)
  assert.equal(lib.typedMatches('(1234567890123456.78)', '1234567890123456.78'), false)
  assert.equal(typedCheck(holding('1234567890123456.78'), { ref: 'e1', text: '-1234567890123456.78', before: '' }).ok, false)
  // Below zero either way, grouped another way, or a plus that says nothing: the same amount.
  for (const [shown, typed] of [
    ['(1.234.567.890.123.456,78)', '-1234567890123456,78'],
    ['-1 234 567 890 123 456,78', '-1234567890123456.78'],
    ['- 1234567890123456.78', '-1234567890123456.78'],
    ['1234567890123456.78', '+1234567890123456.78'],
  ]) assert.equal(lib.typedMatches(shown, typed), true, `${shown} for ${typed}`)
  // A card or an account written in groups with hyphens has no sign.
  assert.equal(lib.typedMatches('4111 1111 1111 1111', '4111-1111-1111-1111'), true)
})

test('what a field she typed in by hand holds is never said, as a reading never shows it', () => {
  const el = Object.assign(new Field(), { attributes: { 'data-faro-person': '1' } })
  el.value = 'Marta 1,25'
  const r = typedCheck({ ...lib, findRef: () => el }, { ref: 'e1', text: '1.250', before: '', append: true })
  assert.equal(r.ok, false)
  assert.equal('holds' in r, false)
})

test('a day and a month that could be either are not confirmed in another order; told apart, they are', () => {
  assert.equal(typedCheck(holding('2026-03-12', 'date'), { ref: 'e1', text: '03/12/2026', before: '' }).ok, false)
  assert.equal(typedCheck(holding('2026-12-03', 'date'), { ref: 'e1', text: '03/12/2026', before: '' }).ok, false)
  assert.equal(typedCheck(holding('2026-12-25', 'date'), { ref: 'e1', text: '25/12/2026', before: '' }).ok, true)
  assert.equal(typedCheck(holding('2026-12-25', 'date'), { ref: 'e1', text: '12/25/2026', before: '' }).ok, true)
  assert.equal(typedCheck(holding('2026-12-24', 'date'), { ref: 'e1', text: '25/12/2026', before: '' }).ok, false)
  // The same order with other separators is the same day.
  assert.equal(lib.typedMatches('03.12.2026', '03/12/2026'), true)
})

test('a phone shown with its country code, with spaces or hyphens, is what was typed', () => {
  assert.equal(lib.typedMatches('+34 600 123 456', '600123456'), true)
  assert.equal(lib.typedMatches('+34 600-123-456', '600123456'), true)
  assert.equal(lib.typedMatches('600 12 34 56', '600123456'), true)
  assert.equal(lib.typedMatches('+34 600 123 457', '600123456'), false)
})

test('browser_type on a field that reads «1.250» its own way: not reported as typed, and the agent hears what the field holds', async () => {
  const field = new Field()
  // A field that takes the point for decimals and shows the amount with a decimal comma.
  field.format = (v) => (v === '1.250' ? '1,25' : v)
  const page = await oneElementPage('https://tienda.example/pedido', field)
  const said = await page.type('1.250').then(() => 'escrito', (e: Error) => e.message)
  assert.match(said, /no lo muestra como esperaba/)
  assert.match(said, /El campo muestra ahora: «1,25»/)
  assert.equal(field.value, '1,25', 'written once, not again')
})

test('a field that keeps a part of a long text: Enter is not pressed on half a message, and the agent hears how much of it went in', async () => {
  const text = 'Buenos días: escribo por la avería del portal, que sigue abierto por las noches. '.repeat(7).trim()
  for (const submit of [false, true]) {
    const field = new Field()
    field.format = (v) => v.slice(0, 240)
    const page = await oneElementPage('https://vecinos.example/contacto', field, { framed: true })
    const said = await page.run('browser_type', { ref: 'e1', text, submit, efecto: 'enviar', para_que: 'Avisar de la avería' }).then(() => 'escrito', (e: Error) => e.message)
    assert.match(said, new RegExp(`El campo guarda 240 de ${text.length} caracteres: «Buenos días: escribo por la avería[^»]*…»`))
    assert.equal(field.keys.includes('Enter'), false)
    assert.equal(/No pulsé Enter: no se envió nada\./.test(said), submit)
  }
})

test('a page that takes the focus while it is typed in gets not one key more, Enter included; when it goes to another field, the agent hears which', async () => {
  const lost = new Field()
  lost.focused = () => (lost.value.length < 5 ? '' : null)
  const { run } = await oneElementPage('https://avisos.test/', lost)
  await assert.rejects(run('browser_type', { ref: 'e1', text: 'Llego tarde', submit: true, efecto: 'enviar', para_que: 'Enviar el aviso' }), { message: /Escribí 5 de 11 caracteres y no pulsé nada más/, unsent: true })
  assert.equal(lost.value, 'Llego')
  assert.equal(lost.keys.includes('Enter'), false)

  const moved = new Field()
  moved.format = (v) => v.slice(0, 2)
  moved.focused = () => 'textbox «Mes»'
  const { type } = await oneElementPage('https://avisos.test/', moved)
  await assert.rejects(type('2412'), /muestra ahora: «24»\. El foco pasó a otro campo \(textbox «Mes»\)/)
})

test('a long text whose quotes and dashes the page draws its own way is what was typed', async () => {
  const text = `${'Un párrafo cualquiera de la carta. '.repeat(8)}Dijo "vale" - o eso entendí - y añadió: 'ya veremos'...`
  const drawn = text.replace('"vale"', '“vale”').replaceAll(' - ', ' — ').replace("'ya veremos'...", '‘ya veremos’…')
  assert.equal(lib.typedMatches(drawn, text), true)
  assert.equal(lib.typedMatches(drawn.replace('vale', 'valen'), text), false)
})

test('on a password manager the field\'s contents are never said', async () => {
  const field = new Field()
  field.format = (v) => (v === '1.250' ? '1,25' : v)
  const page = await oneElementPage('https://pass.proton.me/u/0', field)
  const said = await page.type('1.250').then(() => 'escrito', (e: Error) => e.message)
  assert.match(said, /no lo muestra como esperaba/)
  assert.doesNotMatch(said, /muestra ahora|1,25/)
})

test('a field no longer holds what was typed as it went in: the rest came before its beginning, or a word was cut in two; not what a page takes on purpose', () => {
  for (const [typed, holds] of [
    ['nota', 'ota'], ['dos', 'os'], ['Un paseo por el faro', 'ro'], ['Un paseo por el faro', 'eo por el faro'], ['Un paseo ', 'eo \n'],
    // The cursor went back to the start, and what came next went in before the beginning.
    ['Un', 'nU'], ['Un paseo #faro', 'roUn paseo #fa'], ['Un paseo #faro de noche', 'ro de nocheUn paseo #fa'],
  ] as const) assert.equal(lib.astray(typed, holds), true, `${typed} → ${holds}`)
  for (const [typed, holds] of [
    // All of it, more than it, nothing yet, or a letter behind.
    ['nota', 'nota'], ['nota', 'nota de compra'], ['nota', ''], ['nota', 'not'], ['aa', 'a'], ['aa', 'aa'], ['la casa de la', 'la casa de '], ['anana', 'ana'], ['jaja', 'jajaja de risa'],
    // A label made of what was before a sign, the word before the cursor, a line that went, what the page wrote itself.
    ['ana@faro.test, luis perez', 'luis perez'], ['ana; luis perez', 'luis perez'], ['ana\nluis perez', 'luis perez'], ['si a es', 'es'], ['foo.bar', 'bar'], ['foo(', '('], ['rojo verde', 'verde'], ['# Un título', 'Un título'], ['nota', 'VID 2026'], ['nota', 'ahora no'],
    // The words a page takes at the space after them: a label or two, a command.
    ['de:ana informe de ventas', 'informe de ventas'], ['#casa #hoy Comprar pan', 'Comprar pan'], ['/nota llamar a Ana', 'llamar a Ana'],
    // Figures a page takes for itself, or leaves alone: a phone's country, a first zero, an amount without its currency.
    ['34600111222', '600111222'], ['+34 600 111 222', '600 111 222'], ['007', '7'], ['EUR1250', '1250'], ['A las 8 salgo', '8 salgo'],
    // An editor's box, with the last letter typed in it, or the last word where nobody writes with spaces.
    ['no', 'o'], ['Llego en un rato', 'o'], ['今日は天気がいい', '天気がいい'],
  ] as const) assert.equal(lib.astray(typed, holds), false, `${typed} → ${holds}`)
  assert.equal(typedCheck(holding('ota'), { ref: 'e1', text: 'nota', typed: 'nota', before: '' }).lost, true)
  assert.equal('lost' in typedCheck(holding('nota'), { ref: 'e1', text: 'nota', typed: 'nota', before: '' }), false)
  // Nothing is said of what is added to what was there, nor of a second time.
  assert.equal('lost' in typedCheck(holding('ota'), { ref: 'e1', text: 'nota', typed: '', before: 'una ', append: true }), false)
})

test('a field the page empties once its text is whole, right before the Enter that sends it, sends nothing', async () => {
  const field = new Field()
  field.focused = () => (field.value === 'nota' ? ({ lost: true } as never) : '')
  const { run } = await oneElementPage('https://avisos.test/', field)
  await assert.rejects(run('browser_type', { ref: 'e1', text: 'nota', submit: true, efecto: 'enviar', para_que: 'Enviar la nota' }), /No pulsé Enter/)
  assert.equal(field.keys.includes('Enter'), false)
})
