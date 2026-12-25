import type { App } from '../app.ts'
import type { Db } from '../db.ts'
import { bankConnector, moneyConnector } from './mcp-money.ts'

/*
 * What Faro may look at by itself in the connectors. A connector's own word that an operation only reads gives it
 * nothing (tools/registry.ts mcpTools): each step there is hers to order or to approve. Unless she says, once and for
 * that connector, that Faro may look there when it works by itself (settings/registry.ts looksAt): then what the
 * connector calls reading is read as Faro's own reading is. Never one with her money or her bank, never an operation
 * that changes something, nor one that opens whatever address it is given.
 */

const KEY = 'mcp.looks'
const kept = (db: Db) => db.setting<Record<string, boolean>>(KEY, {})

/** What she said of a connector; undefined while nobody has asked her. */
export const mayLook = (db: Db, serverId: string): boolean | undefined => kept(db)[serverId]
export const noteLooks = (db: Db, said: Record<string, boolean>) => db.setSetting(KEY, { ...kept(db), ...said })

export interface Lookable {
  id: string
  /** Without commas: several are said in one list. */
  name: string
  looks: boolean | undefined
}

/**
 * The connectors with something to look at, and what she said of each. One of those that is not connected right now is
 * still hers to change, and to answer about: Faro starts before they do, with her question about one still open.
 */
export function lookable(app: App): Lookable[] {
  const reads = new Set((app.mcp?.tools?.() ?? []).filter((t) => t.reads).map((t) => t.serverId))
  const asked = app.db.all<{ names: string }>("SELECT json_extract(options, '$[0].set.value') AS names FROM asks WHERE status = 'open' AND json_extract(options, '$[0].set.name') = 'looksAt'").flatMap((r) => r.names.split(', '))
  return (app.mcp?.servers?.() ?? [])
    .map((s) => ({ s, name: s.name.replace(/\s*,\s*/g, ' '), looks: mayLook(app.db, s.id) }))
    .filter(({ s, name, looks }) => (reads.has(s.id) || looks !== undefined || (s.enabled && !s.toolCount && asked.includes(name))) && !moneyConnector(s) && !bankConnector(s))
    .map(({ s, name, looks }) => ({ id: s.id, name, looks }))
}

/** What names an address: an operation that takes one goes wherever it is told, and that is not looking at her things. */
const ADDRESS = new Set(['url', 'urls', 'uri', 'uris', 'href', 'link', 'links', 'endpoint', 'webhook', 'website', 'domain'])

function takesAddress(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false
  if (Array.isArray(schema)) return schema.some(takesAddress)
  const { properties, format, ...rest } = schema as Record<string, unknown>
  if (typeof format === 'string' && /^(?:uri|iri|url)/.test(format)) return true
  const named = Object.entries((properties ?? {}) as Record<string, unknown>)
  return named.some(([name, of]) => ADDRESS.has(name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z]+/).at(-1)!) || takesAddress(of)) || Object.values(rest).some(takesAddress)
}

/** Whether a connector says that an operation of its own only reads. */
export const saysItReads = (tool: { annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }; inputSchema: unknown }): boolean =>
  tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true && !takesAddress(tool.inputSchema)
