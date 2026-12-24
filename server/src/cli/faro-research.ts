#!/usr/bin/env node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentReachAction } from '../tools/agent-reach.ts'
import type { Channel } from '../tools/public-rows.ts'

const HELP = `Faro Research

  faro-research web "consulta" [--also "otra forma de buscarlo"]… [--limit N] [--json]
  faro-research web read URL [--json]
  faro-research youtube search "consulta" [--limit N] [--json]
  faro-research youtube subtitle URL [--lang es|en] [--json]
  faro-research reddit search "consulta" [--also "…"]… [--limit N] [--json]
  faro-research reddit thread URL [--json]

Busca y lee igual que el chat: una búsqueda en la web también pregunta a Reddit y abre las mejores páginas.
Los lectores admiten enlaces HTTPS públicos.
`

interface Request {
  channel: Channel
  action: AgentReachAction
  /** The words to look for, or the address to read. */
  text: string
  also: string[]
  limit?: number
  lang?: 'es' | 'en'
}

function parse(argv: string[]): { json: boolean; request: Request } {
  const args: string[] = [], also: string[] = []
  let json = false, limit: number | undefined, lang: 'es' | 'en' | undefined
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '--json') { json = true; continue }
    if (!token.startsWith('-')) { args.push(token); continue }
    const eq = token.indexOf('=')
    const name = eq < 0 ? token : token.slice(0, eq)
    if (name !== '--limit' && name !== '--lang' && name !== '--also') throw new Error('Opción incompatible: ' + name)
    const value = eq < 0 ? argv[++i] : token.slice(eq + 1)
    if (name === '--limit') {
      if (!value || !/^(?:[1-9]|10)$/.test(value)) throw new Error('--limit requiere un entero entre 1 y 10.')
      limit = Number(value)
    } else if (name === '--also') {
      if (!value?.trim() || also.length === 7) throw new Error('--also requiere otra forma de buscarlo, hasta siete.')
      also.push(value.trim())
    } else {
      if (value !== 'en' && value !== 'es') throw new Error('--lang admite es o en.')
      lang = value
    }
  }
  const channel = args.shift()
  if (channel !== 'web' && channel !== 'youtube' && channel !== 'reddit') throw new Error('Canal desconocido.')
  const verb = args[0]
  let action: AgentReachAction = 'search'
  if (verb === 'search' || verb === 'read' || (channel === 'reddit' && verb === 'thread') || (channel === 'youtube' && verb === 'subtitle')) {
    args.shift()
    action = verb === 'thread' ? 'read' : verb
  } else if (channel !== 'web') {
    throw new Error('Operación incompatible. Usa search, read o la lectura indicada en la ayuda.')
  }
  if (!args.length) throw new Error('Falta la consulta o la URL.')
  if (action !== 'search' && (args.length !== 1 || !/^https:\/\//i.test(args[0]!))) throw new Error('La lectura necesita una URL HTTPS.')
  if (action !== 'search' && limit !== undefined) throw new Error('--limit limita resultados de búsqueda.')
  if (also.length && (action !== 'search' || channel === 'youtube')) throw new Error('--also amplía una búsqueda en la web o en Reddit.')
  const text = args.join(' ').trim()
  if (!text) throw new Error('La consulta está vacía.')
  if (lang && action !== 'subtitle') throw new Error('--lang sólo se admite para los subtítulos de YouTube.')
  return { json, request: { channel, action, text, also, limit, lang } }
}

interface Answer {
  status: string
  items: { url: string; title: string; text: string; kind?: string }[]
  /** As the chat reads it, when it says more than its items. */
  text?: string
}

async function answer({ channel, action, text, also, limit, lang }: Request, dataDir: string, signal: AbortSignal): Promise<Answer> {
  if (channel === 'youtube') {
    const { runAgentReach } = await import('../tools/agent-reach.ts')
    return runAgentReach({ action, ...(action === 'search' ? { query: text } : { url: text }), limit, lang }, { dataDir, signal })
  }
  if (action !== 'search') {
    const { canFill, readPage, readThroughJina } = await import('../tools/page-reader.ts')
    const { readThread, threadKey } = await import('../tools/reddit-thread.ts')
    const thread = threadKey(text)
    if (channel === 'reddit' && !thread) return { status: 'invalid', items: [] }
    let page = thread ? await readThread(text, { signal }) : await readPage(text, { signal })
    if (!thread && canFill(page)) page = await readThroughJina(text, { signal }) ?? page
    return page.gap ? { status: page.gap, items: [], text: page.note } : { status: 'ok', items: [{ url: page.url, title: page.title, text: page.text, kind: 'page' }] }
  }
  const { research, researchText } = await import('../tools/research.ts')
  const { askOnline } = await import('../tools/search-index.ts')
  const { backupSearch } = await import('../tools/search-backup.ts')
  const { ResearchReads } = await import('../tools/research-reads.ts')
  const { readThroughJina } = await import('../tools/page-reader.ts')
  const check = () => signal.throwIfAborted()
  const found = await research({ query: text, also, source: channel, limit }, {
    signal, check, reads: new ResearchReads(), ask: asks => askOnline(asks, { signal, check, others: (ask, turn) => backupSearch(ask, { check, signal: turn }) }),
    draw: (url, turn) => readThroughJina(url, { signal: turn }),
  })
  const items = [...found.pages, ...found.threads, ...found.forums].map(({ url, title, published, passage, page }) =>
    ({ url, title, text: passage, kind: page ? 'page' : 'listing', ...(published ? { published } : {}) }))
  return { status: items.length ? 'ok' : found.incomplete ? 'unavailable' : 'empty', items, text: researchText(found) }
}

async function main(argv: string[]): Promise<number> {
  if (!argv.length || argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(HELP)
    return 0
  }
  let parsed: ReturnType<typeof parse>
  try { parsed = parse(argv) }
  catch (error) {
    process.stderr.write((error as Error).message + '\nConsulta las opciones con --help.\n')
    return 2
  }
  const dataDir = await mkdtemp(join(tmpdir(), 'faro-research-'))
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const { text, ...result } = await answer(parsed.request, dataDir, controller.signal)
    const ok = result.status === 'ok' || result.status === 'empty'
    if (parsed.json) process.stdout.write(JSON.stringify({ ok, channel: parsed.request.channel, action: parsed.request.action, ...result, ...(text ? { text } : {}) }, null, 2) + '\n')
    else if (result.items.length || text) process.stdout.write((text ?? result.items.map(row => [row.title, row.url, row.text].filter(Boolean).join('\n')).join('\n\n')) + '\n')
    else if (result.status === 'empty') process.stdout.write('Sin resultados.\n')
    if (!ok) process.stderr.write('Estado de la lectura: ' + result.status + '\n')
    return ok ? 0 : 1
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
    await rm(dataDir, { recursive: true, force: true })
  }
}

main(process.argv.slice(2)).catch(error => {
  process.stderr.write('Error: ' + String(error?.message ?? error) + '\n')
  return 1
}).then(async code => {
  await Promise.all([process.stdout, process.stderr].map(stream => new Promise<void>(resolve => stream.write('', () => resolve()))))
  process.exit(code)
})
