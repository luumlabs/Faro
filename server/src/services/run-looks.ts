import type { App } from '../app.ts'
import type { NoteSource } from '../memory/folders.ts'
import { fmtDate } from '../tools/apple.ts'
import { parseJson, spanWords } from '../util.ts'
import { FAILED } from './attention.ts'
import { looked, sources, type Source } from './sources.ts'
import { PASS_REFUSAL } from '../gate/background.ts'

/*
 * What a run of Faro's own (a pass, a planned look, the summary on waking) looked at outside Faro, read from what its
 * tools answered. Connectors and sites can only be looked at by the model, so it is here that their record is kept
 * (services/sources.ts); her mail and her calendar keep theirs where they are read.
 */

export interface RunLook {
  /** The source it was, when it is one with a record. */
  source?: string
  ok: boolean
  /** What the tool answered, cut short. */
  said: string
}

const LOOKS = /^(?:mail_(?:search|read)|(?:apple_)?calendar_events|contacts_find|notes_(?:search|read)|messages_recent|attachment_read|(?:web|browser|mac|shell|guest)_|mcp__)/

const hostOf = (url: unknown): string => {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

type Row = { tool_name: string | null; tool_call_id: string | null; tool_calls: string | null; said: string; outcome: string | null; found: string | null }

/** Each look of a run, in order: from the messages it left after `after` (a quiet one is erased as it ends). */
export function looksIn(app: Pick<App, 'db'> & Partial<Pick<App, 'mcp'>>, conversationId: string, after: number): RunLook[] {
  const rows = app.db.all<Row>(
    `SELECT tool_name, tool_call_id, tool_calls, substr(content, 1, 200) AS said, json_extract(meta, '$.outcome') AS outcome, json_extract(meta, '$.researchSources') AS found
     FROM messages WHERE conversation_id = ? AND seq > ? AND (role = 'tool' OR tool_calls IS NOT NULL) ORDER BY seq`, conversationId, after)
  const hosts = new Map<string, string[]>()
  for (const r of rows) for (const call of parseJson<{ id: string; arguments: string }[]>(r.tool_calls ?? '', [])) {
    const args = parseJson<{ url?: unknown; urls?: unknown }>(call.arguments, {})
    hosts.set(call.id, [args.url, ...(Array.isArray(args.urls) ? args.urls : [])].map(hostOf).filter(Boolean))
  }
  return rows.flatMap((r) => {
    const tool = r.tool_name ?? ''
    // A step a pass may not take is no look that failed.
    if (!LOOKS.test(tool) || r.said.startsWith(PASS_REFUSAL)) return []
    const read = parseJson<{ url: string }[]>(r.found ?? '', []).map((f) => hostOf(f.url))
    const ok = !FAILED.test(r.said) && (!r.outcome || read.length > 0)
    const look = (source: string | undefined, saw = ok): RunLook => ({ source, ok: saw, said: r.said })
    if (tool.startsWith('mail_')) return [look('mail')]
    if (tool.startsWith('mcp__')) {
      const server = app.mcp?.tools().find((t) => t.qualified === tool)?.serverId
      return [look(server && `connector:${server}`)]
    }
    const asked = [...new Set(hosts.get(r.tool_call_id ?? '') ?? [])]
    return asked.length ? asked.map((host) => look(`site:${host}`, ok && (!read.length || read.includes(host)))) : [look(undefined)]
  })
}

const PAGE_NOW = /^Ahora en: (.+) — (https?:\/\/\S+)$/m
const SUBJECT = /^Asunto: (.+)$/m

/** The pages and the mails a run read, in order, and then what it looked for on the web. What a search only listed was not read. */
export function readIn(app: Pick<App, 'db'>, conversationId: string, after: number): NoteSource[] {
  const read = new Map<string, NoteSource>()
  const add = (title: string, url?: string) => void (read.has(url ?? title) || read.set(url ?? title, { title: title.trim().slice(0, 160), ...(url ? { url } : {}) }))
  for (const r of app.db.all<{ tool_name: string; said: string; found: string | null }>(
    `SELECT tool_name, substr(content, 1, 1200) AS said, json_extract(meta, '$.researchSources') AS found FROM messages WHERE conversation_id = ? AND seq > ? AND role = 'tool' ORDER BY seq`, conversationId, after)) {
    if (FAILED.test(r.said)) continue
    for (const s of parseJson<{ url: string; title: string; listing?: true }[]>(r.found ?? '', [])) if (!s.listing) add(s.title || hostOf(s.url), s.url)
    if (r.tool_name === 'browser_open') for (const [, title, url] of [PAGE_NOW.exec(r.said) ?? []]) if (url) add(title!, url)
    if (r.tool_name === 'mail_read') for (const [, subject] of [SUBJECT.exec(r.said) ?? []]) if (subject) add(subject)
  }
  const calls = app.db.all<{ tool_calls: string }>('SELECT tool_calls FROM messages WHERE conversation_id = ? AND seq > ? AND tool_calls IS NOT NULL ORDER BY seq', conversationId, after)
    .flatMap((r) => parseJson<{ name: string; arguments: string }[]>(r.tool_calls, []))
  const sought = new Set(calls.filter((c) => c.name === 'web_search').map((c) => parseJson<{ query?: unknown }>(c.arguments, {}).query).filter((q) => typeof q === 'string').map((q) => q.trim().slice(0, 160)))
  return [...read.values(), ...[...sought].filter(Boolean).map((title) => ({ title, sought: true as const }))]
}

/** What it could and could not see of the connectors and the sites it looked at: one answer that saw is enough. */
export function noteLooks(app: Pick<App, 'db'>, looks: RunLook[], at = new Date()): void {
  const seen = new Map<string, RunLook>()
  for (const l of looks) if (l.source && l.source !== 'mail' && !seen.get(l.source)?.ok) seen.set(l.source, l)
  for (const [id, l] of seen) looked(app.db, id, l.ok ? { ok: true } : { ok: false, why: l.said }, at)
}

/** The connectors its runs read and that are down now, before a run finds out by not having their tools. */
export function lookAtConnectors(app: Pick<App, 'db' | 'mcp'>, at = new Date()): void {
  const servers = new Map(app.mcp.servers().map((s) => [`connector:${s.id}`, s]))
  for (const { id } of sources(app.db)) {
    const server = servers.get(id)
    if (server && (server.state === 'error' || server.state === 'needs_sign_in')) looked(app.db, id, { ok: false, why: server.error ?? '' }, at)
  }
}

/** Her connectors that answer now, and when a run of Faro's last saw each. */
export function connectorLooks(app: Pick<App, 'db' | 'mcp'>, at: Date): string[] {
  const seen = new Map(sources(app.db).map((s) => [s.id, s.okAt]))
  return app.mcp.servers().filter((s) => s.state === 'ready').map((s) => {
    const okAt = seen.get(`connector:${s.id}`)
    return `${s.name} (${okAt ? `hace ${spanWords(at.getTime() - Date.parse(okAt))}` : 'nunca'})`
  })
}

/** The connectors and the sites that could not be seen the last time: what came there since is still to be looked at. */
export function unseenNote(app: Pick<App, 'db'> & Partial<Pick<App, 'mcp'>>): string {
  const names = new Map(app.mcp?.servers().map((s) => [`connector:${s.id}`, s.name]))
  const named = (s: Source) => names.get(s.id) ?? (s.id.startsWith('site:') ? s.id.slice('site:'.length) : '')
  const blind = sources(app.db).filter((s) => s.blind && s.okAt && named(s)).slice(0, 5)
  return blind.length ? `No se ha podido ver: ${blind.map((s) => `${named(s)} desde el ${fmtDate(s.okAt)}`).join('; ')}. Si ahora puedes, mira desde entonces.` : ''
}
