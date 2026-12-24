import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractPageMarkdown, htmlToText } from '../src/services/html-text.ts'

/*
 * A page is whatever a site sends: 400 KB of «<nav » that never closes would hold the server for 15 s inside one regex
 * (web_fetch reads up to 3 MB; nothing interrupts a regex). So reading a page is one walk forward: what it gives for
 * an ordinary page is checked first, then that the worst pages finish at once.
 */

test('htmlToText: an ordinary page reads as before (title, headings, lists, links, no scripts or chrome)', () => {
  const html = `<!doctype html><html><head><title>  Una
    página </title><style>p{color:red}</style></head>
  <BODY class="x">
    <nav><a href="/menu">Menú</a></nav>
    <!-- un comentario <b>con etiquetas</b> -->
    <script>var a = "<p>no</p>"; if (a < 3) {}</script>
    <H1 id="t">Hola &amp; adiós</H1>
    <p>Uno<br>dos &lt;tres&gt; &#233; &#x1F600; &nope;</p>
    <ul><li>Primero</li><li class="b">Segundo <a href="/ver?x=1">ver</a></li></ul>
    <p>Un <a href='https://otra.example/a'><b>enlace</b></a>, un <a href="#ancla">ancla</a>, <a>sin dirección</a>, <a href="mailto:a@b.c">correo</a> y <a href="/vacio"><img src="x"></a>.</p>
    <div>3 < 5 y 7 > 2</div>
    <footer>Pie</footer>
  </BODY></html>`
  const { title, text } = htmlToText(html, 'https://sitio.example/dir/')
  assert.equal(title, 'Una página')
  assert.equal(
    text,
    [
      '# Hola & adiós',
      '',
      'Uno',
      'dos <tres> é 😀 &nope;',
      '',
      '- Primero',
      '',
      '- Segundo ver (https://sitio.example/ver?x=1)',
      '',
      'Un enlace (https://otra.example/a), un ancla , sin dirección , correo y .',
      '',
      // A «<» in running text is text, not the start of a tag that swallows the words up to the next «>».
      '3 < 5 y 7 > 2',
    ].join('\n'),
  )
  // No <body>: the whole text is read; a block never closed keeps its words (only its tag goes).
  assert.deepEqual(htmlToText('<h2>Solo</h2><p>texto</p><script>sin cierre'), { title: '', text: '## Solo\ntexto\nsin cierre' })
  assert.deepEqual(htmlToText(''), { title: '', text: '' })
})

test('htmlToText: a tag ends outside its quotes, and one that leaves them open ends all the same', () => {
  const html = `<link media="(width >= 40rem)" rel="stylesheet"><p class="[&>svg]:size-4" title='a > b'>Abre a las nueve.</p>
    <a title="1 > 0" href="/ver">Ver</a><p lang="es"">Los lunes no.</p><p title=">Cierra a las dos.</p>`
  assert.equal(htmlToText(html, 'https://sitio.example/').text, 'Abre a las nueve.\n\nVer (https://sitio.example/ver) Los lunes no.\nCierra a las dos.')
})

test('htmlToText: the menus, the foot and what goes beside the text are left out too when only their role says so', () => {
  const html = `<div role="navigation"><div><a href="/foro">Foro</a></div> Inicio</div><div role="main"><div>Cinco años con la misma montura.</div></div>
    <section class="more" role='complementary'><div>Temas parecidos</div><section>Otra montura</section></section><div>Un año más.</div><div role="contentinfo">Condiciones</div>`
  assert.equal(htmlToText(html).text, 'Cinco años con la misma montura.\n\nUn año más.')
  // One that never closes takes nothing with it.
  assert.equal(htmlToText('<div role="navigation">Inicio<p>Abre a las nueve.</p>').text, 'Inicio Abre a las nueve.')
})

test('htmlToText: a tag inside a word leaves it whole, and what is in two boxes stays apart', () => {
  assert.equal(htmlToText('<p>Pesa <b>2</b>kg, la <em>re</em>montura no: <a href="/m">m<sup>2</sup></a>.</p><table><tr><td>Lunes</td><td>De 9 a 2</td></tr></table>', 'https://sitio.example/').text,
    'Pesa 2kg, la remontura no: m2 (https://sitio.example/m).\nLunes De 9 a 2')
})

test('htmlToText: a bullet with nothing on its line is not a line', () => {
  assert.equal(htmlToText('<ul><li><img src="x"></li><li></li><li><h3>Horario</h3><p>De nueve a dos</p></li><li>Entrada libre</li></ul>').text,
    '### Horario\nDe nueve a dos\n\n- Entrada libre')
})

const MB3 = 3_000_000
const fill = (unit: string, size = MB3) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size)
/** Generous for a loaded machine: each of these took minutes (or never ended) before. */
const FAST_MS = 3000

test('htmlToText: 3 MB of openings that never close, of every kind, finish at once', () => {
  const pages: Record<string, string> = {
    nav: fill('<nav '),
    script: fill('<script '),
    'script tags': fill('<script>'),
    comment: fill('<!-- '),
    title: fill('<title '),
    'title tags': fill('<title>'),
    body: fill('<body '),
    'lone <': fill('<'),
    'lone < with a far >': `${fill('< ', MB3 - 1)}>`,
    'a without >': fill('<a '),
    'a href without >': fill('<a href="x" '),
    'a href never closed': fill('<a href="https://x.example/">x'),
    'a href with a body of <': `<a href="https://x.example/">${fill('<', MB3 - 40)}</a>`,
    'a with a body of tags': `<a href="https://x.example/">${fill('<b', MB3 - 40)}</a>`,
    'heading without >': fill('<h1 '),
    'li without >': fill('<li '),
    'br without >': fill('<br '),
    'entities without ;': fill('&amp'),
    'one long entity': `&${fill('a', MB3 - 1)}`,
    'values never closed': fill('<a b="'),
    'values closed by the next tag': fill(`<a b='>`),
    'a value with every >': `<a b="${fill('>', MB3 - 10)}"`,
    'asides never closed': fill('<div role="complementary">'),
    'asides one inside another': fill('<div role=navigation>', MB3 / 2) + fill('</div>', MB3 / 2),
    noscript: fill('<noscript '),
    'noscript tags': fill('<noscript>'),
    'empty noscript': fill('<noscript></noscript>'),
    'href= inside one tag': `<a ${fill('href="', MB3 - 10)}>x</a>`,
    'nested openings then one close': `${fill('<nav><footer><aside>', MB3 - 6)}</nav>`,
    'body of openings': `<body>${fill('<nav ', MB3 - 20)}</body>`,
    newlines: fill('\n'),
    spaces: fill(' \t'),
  }
  for (const [name, html] of Object.entries(pages)) {
    const start = performance.now()
    const { text } = extractPageMarkdown(html, 'https://sitio.example/')
    const ms = performance.now() - start
    assert.ok(ms < FAST_MS, `${name}: ${Math.round(ms)} ms`)
    assert.equal(typeof text, 'string')
  }
})
