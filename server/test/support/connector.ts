// A connector the hub believes in: a fake client lists what the test says, and the hub's real code decides what each
// operation is. Nothing is reached: what is called is noted.
import assert from 'node:assert/strict'
import type { App } from '../../src/app.ts'

export interface Row {
  id: string
  name: string
  transport?: string
  command?: string | null
  url?: string | null
  catalog?: string | null
}
export interface Listed {
  name: string
  description?: string
  inputSchema?: unknown
  annotations?: Record<string, boolean>
}

export async function connectTo(app: App, row: Row, listed: Listed[], o: { bundled?: boolean; onCall?: (name: string, args: unknown) => string | void } = {}) {
  const { id, name, transport = 'http', command = null, url = null, catalog = null } = row
  app.db.insert('mcp_servers', { id, name, transport, command, args: '[]', env_keys: '[]', url, enabled: 1, catalog_id: catalog, created_at: new Date().toISOString() })
  const hub = app.mcp as any
  assert.equal(typeof hub.discoverCatalog, 'function', 'McpHub.discoverCatalog moved: the connector is listed through it')
  assert.ok(hub.connections instanceof Map, 'McpHub.connections moved: the fake connection is registered in it')
  const client = {
    listTools: async () => ({ tools: listed.map((t) => ({ description: t.name, inputSchema: { type: 'object', properties: {} }, ...t })) }),
    request: async (r: { params: { name: string; arguments?: unknown } }) => ({ content: [{ type: 'text', text: o.onCall?.(r.params.name, r.params.arguments) ?? 'Nada nuevo.' }] }),
    close: async () => undefined,
  }
  const conn = { client, refreshing: false, changed: false, bundledProton: !!o.bundled, remote: transport !== 'stdio', drop: () => undefined }
  hub.connections.set(id, conn)
  hub.lists.set(id, await hub.discoverCatalog(app.mcp.servers().find((s) => s.id === id), conn))
}
