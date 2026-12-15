#!/usr/bin/env node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentReachChannel, AgentReachAction } from '../tools/agent-reach.ts'

const HELP = `Faro Research · Agent Reach

  faro-research web "consulta" [--limit N] [--json]
  faro-research web read URL [--json]
  faro-research youtube search "consulta" [--limit N] [--json]
  faro-research youtube subtitle URL [--lang es|en] [--json]
  faro-research reddit search "consulta" [--limit N] [--json]
  faro-research reddit thread URL [--json]

Las búsquedas públicas usan los mismos canales de Agent Reach que el chat. Los lectores admiten enlaces HTTPS públicos.
Las opciones del motor anterior (p. ej. --scale, --sub, --scan-pages y --query) finalizan con un error sin enviar la consulta.
`

function parse(argv: string[]) {
  const args: string[] = []
  let json = false, limit: number | undefined, lang: 'es' | 'en' | undefined
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '--json') { json = true; continue }
    if (!token.startsWith('-')) { args.push(token); continue }
    const eq = token.indexOf('=')
    const name = eq < 0 ? token : token.slice(0, eq)
    if (name !== '--limit' && name !== '--lang') throw new Error('Opción incompatible: ' + name)
    const value = eq < 0 ? argv[++i] : token.slice(eq + 1)
    if (name === '--limit') {
      if (!value || !/^(?:[1-9]|10)$/.test(value)) throw new Error('--limit requiere un entero entre 1 y 10.')
      limit = Number(value)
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
  const text = args.join(' ').trim()
  if (!text) throw new Error('La consulta está vacía.')
  if (lang && action !== 'subtitle') throw new Error('--lang sólo se admite para los subtítulos de YouTube.')
  return { json, request: { channel: channel as AgentReachChannel, action, ...(action === 'search' ? { query: text } : { url: text }), limit, lang } }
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
  const { runAgentReach } = await import('../tools/agent-reach.ts')
  const dataDir = await mkdtemp(join(tmpdir(), 'faro-research-'))
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const result = await runAgentReach(parsed.request, { dataDir, signal: controller.signal })
    const ok = result.status === 'ok' || result.status === 'empty'
    if (parsed.json) process.stdout.write(JSON.stringify({ ok, ...result }, null, 2) + '\n')
    else if (result.items.length) {
      process.stdout.write(result.items.map(row => [row.title, row.url, row.text].filter(Boolean).join('\n')).join('\n\n') + '\n')
      if (!ok) process.stderr.write('Estado de la lectura: ' + result.status + '\n')
    } else if (result.status === 'empty') process.stdout.write('Sin resultados.\n')
    else process.stderr.write('Estado de la lectura: ' + result.status + '\n')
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
