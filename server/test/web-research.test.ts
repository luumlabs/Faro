import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { webTools } = await import('../src/tools/web.ts')
const { ResearchReads } = await import('../src/tools/research-reads.ts')
const { extractPageMarkdown } = await import('../src/services/html-text.ts')
const dirs: string[] = []
after(() => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }))
})

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'faro-web-research-'))
  dirs.push(dir)
  const app = new App({ dataDir: dir })
  const main = app.agents.list().find((a) => a.role === 'main') ?? app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'deepseek-flash' } as any)
  const chat = app.conversations.create(main.id)
  const ctx = (tainted = false) => ({ app, agent: main, conversationId: chat.id, runId: 'run_test', depth: 0, tainted, signal: new AbortController().signal }) as any
  return { app, main, chat, ctx }
}

const tool = (name: string): any => webTools.find((t) => t.name === name)!

test('the public tool pair checks search terms and the provenance of every requested URL', async () => {
  const { app, ctx } = makeEnv()
  try {
    for (const source of ['web', 'youtube', 'reddit']) {
      await assert.rejects(async () => tool('web_search').describe({ query: 'https://journal.example/private', source }, ctx(true)), /web_search no abre direcciones/)
    }
    await assert.rejects(async () => tool('web_fetch').describe({ urls: ['https://handbook.example/given', 'https://journal.example/unseen'] }, ctx(true)), /No abro/)
  } finally {
    await app.stop()
  }
})

test('extractPageMarkdown: strips chrome and preserves metadata, headings, code blocks and paragraphs on articles', () => {
  const articleHtml = `<!doctype html><html lang="es"><head><title>Guía de búsqueda — Blog</title>
    <meta name="author" content="Ana Pérez" />
    <meta property="article:published_time" content="2026-11-20T10:00:00Z" />
  </head><body>
    <nav><a href="/">Inicio</a><a href="/precios">Precios</a></nav>
    <article>
      <h1>Guía de búsqueda</h1>
      <p>La búsqueda moderna combina varias fuentes en paralelo para entregar contexto limpio y fiable en menos de dos segundos, evitando depender de un único buscador que puede limitar peticiones seguidas o devolver resultados sesgados.</p>
      <h2>Fusión de resultados</h2>
      <p>Reciprocal Rank Fusion permite combinar resultados de noticias, documentación técnica, artículos científicos y comunidades reales sin depender de una sola API comercial, premiando las fuentes corroboradas por varios motores independientes.</p>
      <p>Además, extraer el artículo limpio en Markdown reduce drásticamente el ruido de barras laterales, banners de cookies, menús de navegación y pies de página innecesarios para que el asistente trabaje con información densa y verificable.</p>
      <p>Por último, aplicar límites por dominio, deduplicación canónica de parámetros de rastreo y control estricto de procedencia garantiza que cada enlace devuelto sea seguro antes de abrirlo.</p>
      <pre><code>const score = weight / (60 + rank)</code></pre>
    </article>
    <footer>Copyright 2026</footer>
  </body></html>`
  const extracted = extractPageMarkdown(articleHtml, 'https://blog.example/guia', 'article')
  assert.equal(extracted.article, true)
  assert.match(extracted.text, /Autor: Ana Pérez/)
  assert.match(extracted.text, /Publicación: 2026-11-20/)
  assert.match(extracted.text, /## Fusión de resultados/)
  assert.match(extracted.text, /const score = weight/)
  assert.doesNotMatch(extracted.text, /Copyright 2026/)
})

test('a short page keeps its main content ahead of large site menus without losing the title or relative links', () => {
  const navigation = '<div><a href="/search">Buscar en el sitio</a></div>'.repeat(450)
  const html = '<head><title>Archivo de viajes</title></head><body>' +
    '<script>const x="<main>texto de prueba</main>"</script><!--<main>oculto</main>-->' +
    navigation + '<MAIN id="primary"><h1>Viaje de junio</h1><p>Salida a las 13:40.</p>' +
    '<a href="./itinerario">Ver ruta</a></MAIN><div>Enlaces del sitio</div></body>'
  const page = extractPageMarkdown(html, 'https://example.org/tours/hoy', 'article', false, true)
  assert.equal(page.article, false)
  assert.equal(page.title, 'Archivo de viajes')
  assert.match(page.text.slice(0, 200), /Salida a las 13:40/)
  assert.match(page.text, /\[Ver ruta\]\(https:\/\/example.org\/tours\/itinerario\)/)
  assert.doesNotMatch(page.text, /Buscar en el sitio|Enlaces del sitio|oculto|texto de prueba/)
  const full = extractPageMarkdown(html, 'https://example.org/tours/hoy', 'full')
  assert.match(full.text, /Buscar en el sitio/)
  assert.match(full.text, /Salida a las 13:40/)
})

test('ambiguous or empty landmarks keep the fallback and a publisher notice is never lost', () => {
  const base = 'https://example.org/'
  for (const fragment of [
    '<main><div> </div></main>', '<main>Incompleto', '<main>Uno</main><main>Dos</main>',
    '<main hidden>Anterior</main>', '<main aria-hidden="true">Anterior</main>', '<main-menu>Menú</main-menu>',
  ]) {
    assert.match(extractPageMarkdown('<p>Texto disponible</p>' + fragment, base).text, /Texto disponible/)
  }
  const locked = extractPageMarkdown('<p>Sign in to continue reading.</p><main>Resumen</main>', base)
  assert(locked.restricted || locked.text.startsWith('Sign in to continue reading.'))
})

test('a long web read validates every slot, preserves order and limits simultaneous downloads', async () => {
  const { app, chat, ctx } = makeEnv()
  try {
    const urls = Array.from({ length: 10 }, (_, i) => 'https://museum.example/guide-' + i)
    app.conversations.add(chat.id, { role: 'user', content: urls.join(' '), source: 'mac' })
    const reader = tool('web_fetch')
    const request = { url: urls[0], urls: [urls[0], ...urls.slice(1)] }
    const scope = ctx(true)
    const action = reader.describe(request, scope)
    assert.equal(action.domain, undefined)
    let active = 0, peak = 0
    const visited: string[] = []
    scope.researchReads = Object.assign(new ResearchReads(), {
      async share(key: string) {
        const url: string = JSON.parse(key)[0]
        visited.push(url)
        peak = Math.max(peak, ++active)
        await new Promise(resolve => setTimeout(resolve, url === urls[0] ? 20 : 1))
        active--
        return { url, title: 'Ficha', text: url === urls[0] ? '🌅'.repeat(9000) + 'a' : 'Ficha ' + url, at: Date.now() }
      },
    })
    const report = await reader.run(request, scope)
    assert.deepEqual(visited, urls)
    assert.deepEqual(report.searchUrls, urls)
    assert.doesNotMatch(report.content, /[\uD800-\uDFFF]/u)
    assert.equal(peak, 5)
    assert.throws(() => reader.describe({ urls: [...urls.slice(0, 5), 'https://unseen.example/extra'] }, scope), /No abro/)
    const tooMany = { urls: [...urls, 'https://museum.example/guide-10'] }
    assert.throws(() => reader.describe(tooMany, scope), /10/)
    await assert.rejects(reader.run(tooMany, scope), /10/)
    assert.equal(visited.length, urls.length)

    const stop = new AbortController()
    scope.signal = stop.signal
    let started = 0
    scope.researchReads.share = async (key: string) => {
      if (++started === peak) stop.abort(new Error('reading cancelled'))
      return { url: JSON.parse(key)[0], title: '', text: 'Ficha', at: Date.now() }
    }
    await assert.rejects(reader.run(request, scope), /reading cancelled/)
    assert.equal(started, peak, 'cancellation stops the waiting reads')
  } finally {
    await app.stop()
  }
})
