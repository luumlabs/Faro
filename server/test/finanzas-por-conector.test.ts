import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Finanzas left Faro (1 Dec 2026): her money reaches it only through her finance connectors (YNAB, PocketSmith…).
 * What such a connector answers carries her bank data like Faro's own finance tools did: the conversation that reads it
 * carries the mark (services/bank-context.ts). A connector of anything else marks nothing. Every account, amount and name here is made up; every database lives in a temp folder.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { bankConnector } = await import('../src/services/mcp-money.ts')
const { bankCarried, notebookFor, saveNotebook } = await import('../src/services/bank-context.ts')
import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'

type Call = { name: string; args: unknown }
let script: (req: ChatRequest) => { text?: string; calls?: Call[] } = () => ({ text: 'ok' })
let n = 0
PROVIDERS.push({
  id: 'fake-finanzas-conector',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  description: '',
  cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const r = script(req)
    const k = ++n
    yield { type: 'done', finishReason: r.calls?.length ? 'tool_calls' : 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: r.text ?? '', toolCalls: r.calls?.map((c, i) => ({ id: `c${k}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })) } }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
})

async function until(cond: () => boolean, ms = 8000) {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** Two connectors of hers, as the hub lists them: her YNAB (personal finance) and her Notion (anything else). */
const SERVERS = [
  { id: 'mcp_ynab', name: 'YNAB', catalogId: 'ynab', url: 'https://api.ynab.com', enabled: true },
  { id: 'mcp_notion', name: 'Notion', catalogId: 'notion', url: 'https://mcp.notion.com', enabled: true },
]
const tool = (serverId: string, server: string, name: string) => ({
  server,
  serverId,
  name,
  qualified: `mcp__${server.toLowerCase()}__${name}`,
  description: '',
  inputSchema: { type: 'object', properties: {} },
  validateInput: () => ({ valid: true }),
  binding: `fixture-${serverId}`,
  bundledProton: false,
  verified: true,
  readOnly: true,
  destructive: false,
  openWorld: false,
})
const ANSWERS: Record<string, string> = {
  mcp__ynab__list_transactions: JSON.stringify([{ date: '2026-11-28', payee: 'Panadería Inventada', amount: -4.35, account: 'Cuenta Ficticia' }]),
  mcp__notion__search: JSON.stringify([{ title: 'Receta de bizcocho inventada' }]),
}

function fixture(t: { after(fn: () => unknown): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-finanzas-conector-'))
  const app = new App({ dataDir: dir, realMac: false })
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  app.db.setSetting('autonomy', 'auto')
  const main = app.agents.create({ template: 'main', role: 'main', name: 'Faro', provider: 'fake-finanzas-conector', model: 'm', reasoning: 'off' } as any)
  const mcp = app.mcp as any
  mcp.servers = () => SERVERS.map((s) => ({ ...s, transport: 'http', command: null, args: [], envKeys: [], createdAt: '2026-11-01T00:00:00.000Z', connected: true, connecting: false, toolCount: 1, error: null, authUrl: null, state: 'ready' }))
  mcp.tools = () => [tool('mcp_ynab', 'YNAB', 'list_transactions'), tool('mcp_notion', 'Notion', 'search')]
  const called: string[] = []
  mcp.call = async (t: { qualified: string }, _args: unknown, _signal: unknown, authorize: () => void) => {
    authorize()
    called.push(t.qualified)
    return { isError: false, text: ANSWERS[t.qualified] ?? '[]' }
  }
  t.after(async () => {
    script = () => ({ text: 'ok' })
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  })
  const idle = () => until(() => app.runtime.running().length === 0)
  return { app, main, called, idle }
}

/** One turn of hers in which the model calls `toolName` once, then answers. */
async function turnWith(f: ReturnType<typeof fixture>, conversationId: string, toolName: string) {
  script = (req) => (req.messages.at(-1)?.role === 'user' ? { calls: [{ name: toolName, args: {} }] } : { text: 'Hecho.' })
  f.app.runtime.send(conversationId, { text: '¿Qué hay?', source: 'mac' })
  await until(() => f.app.db.get("SELECT 1 FROM messages WHERE conversation_id = ? AND role = 'tool' AND tool_name = ?", conversationId, toolName) !== undefined)
  await f.idle()
}

test('a personal-finance connector is one by its catalog entry or by the site of one; anything else is not', () => {
  assert.equal(bankConnector({ catalogId: 'ynab' }), true)
  assert.equal(bankConnector({ catalogId: 'pocketsmith' }), true)
  // Added by address: PocketSmith's full-access server is on the site of the catalog's read-only one.
  assert.equal(bankConnector({ catalogId: null, url: 'https://mcp.pocketsmith.com/mcp' }), true)
  assert.equal(bankConnector({ catalogId: null, url: 'https://api.ynab.com' }), true)
  for (const server of [{ catalogId: 'notion' }, { catalogId: 'stripe' }, { catalogId: null, url: 'https://mcp.notion.com/mcp' }, { catalogId: null, url: 'not a url' }, { catalogId: null }])
    assert.equal(bankConnector(server), false, JSON.stringify(server))
  assert.equal(bankConnector(undefined), false)
})

test('one added by command or at a host of its own is one too, by the service it names; a common word on its own is not', () => {
  for (const server of [
    { catalogId: null, command: 'npx', args: ['-y', 'ynab-mcp-server'] },
    { catalogId: null, name: 'Presupuesto', url: 'https://mcp.lunchmoney.app/sse' },
    { catalogId: null, command: 'uvx', args: ['monarchmoney-mcp'] },
    { catalogId: null, url: 'https://api.monarch.com/mcp' },
    { catalogId: null, command: 'npx', args: ['-y', '@actual-app/mcp'] },
    { catalogId: null, command: 'npx', args: ['actual-budget-mcp'] },
    { catalogId: null, command: 'python3', args: ['-m', 'simplefin_mcp'] },
    { catalogId: null, command: 'firefly-iii-mcp' },
    { catalogId: null, name: 'Copilot Money', command: 'copilot-money-mcp' },
    { catalogId: null, name: 'Mi Enable Banking', command: 'enablebanking-mcp' },
    { catalogId: null, name: 'Salt Edge', command: 'saltedge-mcp' },
    // What the hub worked out with the whole command line, though its arguments are out of sight now (services/mcp.ts).
    { catalogId: null, command: 'npx', args: [], bank: true },
  ])
    assert.equal(bankConnector(server), true, JSON.stringify(server))
  for (const server of [
    { catalogId: null, name: 'Mint' },
    { catalogId: null, name: 'Mintlify docs', url: 'https://mintlify.com/mcp' },
    { catalogId: null, command: 'npx', args: ['tinker-tools'] },
    { catalogId: null, name: 'Fortunes', command: 'fortuneteller' },
  ])
    assert.equal(bankConnector(server), false, JSON.stringify(server))
})

test('a service\'s name with its words apart, run together or joined is the same service', () => {
  for (const name of ['Actual Budget', 'Lunch Money', 'Monarch Money', 'Firefly III', 'Salt Edge', 'Enable Banking', 'Copilot Money'])
    for (const written of [name, name.replace(' ', '-'), name.replace(' ', ''), name.replace(' ', '_').toLowerCase()])
      assert.equal(bankConnector({ catalogId: null, name: `Mi ${written}`, command: 'node', args: ['servidor.js'] }), true, written)
})

test('Actual and Monarch with the word that makes them the service; nordigen and yapily; teller and tink only as their address', () => {
  for (const server of [
    // Actual Budget's own MCP server, and Monarch Money's.
    { catalogId: null, name: 'Notas', command: 'npx', args: ['actual-mcp'] },
    { catalogId: null, command: 'uvx', args: ['monarch-mcp'] },
    { catalogId: null, name: 'Monarch MCP' },
    { catalogId: null, command: 'npx', args: ['nordigen-mcp'] },
    { catalogId: null, name: 'Bancos', url: 'https://mcp.yapily.com/sse' },
    { catalogId: null, name: 'Bancos', url: 'https://api.teller.io' },
    { catalogId: null, name: 'Bancos', url: 'https://mcp.teller.io' },
    { catalogId: null, name: 'Bancos', url: 'https://api.tink.com/mcp' },
  ])
    assert.equal(bankConnector(server), true, JSON.stringify(server))
  for (const server of [
    { catalogId: null, name: 'Actual notes', command: 'npx', args: ['actual-notes'] },
    { catalogId: null, name: 'Monarch butterflies' },
    { catalogId: null, name: 'Teller' },
    { catalogId: null, name: 'Bank teller notes', command: 'teller-notes' },
    { catalogId: null, name: 'Tink', command: 'npx', args: ['tink-crypto-mcp'] },
  ])
    assert.equal(bankConnector(server), false, JSON.stringify(server))
})

test('the names of the variables a server is started with tell a finance one; their values are never read', () => {
  for (const envKeys of [['ACTUAL_SERVER_URL', 'ACTUAL_PASSWORD'], ['ACTUAL_BUDGET_SYNC_ID'], ['YNAB_API_TOKEN'], ['HOME', 'PLAID_CLIENT_ID', 'PLAID_SECRET'], ['LUNCHMONEY_API_KEY'], ['MONARCH_TOKEN'], ['FIREFLY_III_PAT'], ['MI_YNAB_TOKEN']])
    assert.equal(bankConnector({ catalogId: null, name: 'Servidor', command: 'node', args: ['servidor.js'], envKeys }), true, envKeys.join(' '))
  for (const envKeys of [['NOTION_TOKEN', 'GITHUB_TOKEN'], ['ACTUAL_VALUE'], ['ACTUAL_SERVERLESS'], ['FIREFLY_API_KEY'], ['COPILOT_TOKEN'], ['MONARCH_HOME'], ['TELLER_APPLICATION_ID', 'TINK_KEYSET'], []])
    assert.equal(bankConnector({ catalogId: null, name: 'Servidor', command: 'node', args: ['servidor.js'], envKeys }), false, envKeys.join(' '))
})

test('the hub keeps whether a connector added by command is a finance one, though its arguments live in the secret store', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-finanzas-conector-hub-'))
  const app = new App({ dataDir: dir, realMac: false })
  t.after(async () => {
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  })
  app.db.insert('mcp_servers', { id: 'mcp_cmd', name: 'Mi presupuesto', transport: 'stdio', command: 'npx', args: '[]', env_keys: '[]', url: null, enabled: 0, catalog_id: null, created_at: new Date().toISOString() })
  await app.secrets.set('mcp:mcp_cmd', JSON.stringify({ env: {}, headers: {}, args: ['-y', 'ynab-mcp-server'] }))
  assert.equal(app.mcp.servers().find((s) => s.id === 'mcp_cmd')!.bank, false, 'not known until the whole command line is read')
  await (app.mcp as any).privateConfig('mcp_cmd')
  const server = app.mcp.servers().find((s) => s.id === 'mcp_cmd')!
  assert.equal(server.bank, true)
  assert.equal(bankConnector(server), true)
  await app.mcp.remove('mcp_cmd')
  assert.equal(app.db.get("SELECT 1 FROM settings WHERE key = 'mcp.bank.mcp_cmd'"), undefined, 'its connector removed, the mark goes')
  // One named after nothing, started with an Actual server's variables: the hub reads their names, never their values.
  app.db.insert('mcp_servers', { id: 'mcp_env', name: 'Mi servidor', transport: 'stdio', command: 'node', args: '[]', env_keys: JSON.stringify(['ACTUAL_SERVER_URL', 'ACTUAL_PASSWORD']), url: null, enabled: 0, catalog_id: null, created_at: new Date().toISOString() })
  await app.secrets.set('mcp:mcp_env', JSON.stringify({ env: { ACTUAL_SERVER_URL: 'https://actual.servidor-inventado.example', ACTUAL_PASSWORD: 'contraseña-inventada' }, headers: {}, args: ['servidor.js'] }))
  await (app.mcp as any).privateConfig('mcp_env')
  assert.equal(app.mcp.servers().find((s) => s.id === 'mcp_env')!.bank, true)
  await app.mcp.remove('mcp_env')
})

test('in a real turn, what her finance connector answers marks the chat with her movements; a connector of anything else marks nothing', async (t) => {
  const f = fixture(t)
  const money = f.app.conversations.create(f.main.id)
  const recipes = f.app.conversations.create(f.main.id)
  await turnWith(f, recipes.id, 'mcp__notion__search')
  assert.deepEqual(f.called, ['mcp__notion__search'])
  assert.equal(bankCarried(f.app.db, recipes.id), 0, 'a Notion answer carries nothing of her bank')
  await turnWith(f, money.id, 'mcp__ynab__list_transactions')
  assert.deepEqual(f.called, ['mcp__notion__search', 'mcp__ynab__list_transactions'])
  assert.equal(bankCarried(f.app.db, money.id), 2, 'the YNAB answer marks the chat that read it')
  assert.equal(bankCarried(f.app.db, recipes.id), 0, 'and only that chat')
})

test('a line of the notebook noted where her movements were read enters only a chat that carries as much', (t) => {
  const { app, main } = fixture(t)
  saveNotebook(app, main.id, ['Comprar harina el lunes', 'Saldo de la cuenta inventada: 1.234 €'], new Map([['Saldo de la cuenta inventada: 1.234 €', 2]]))
  const { notes } = app.agents.get(main.id)
  assert.equal(notebookFor(app, main.id, notes, 0), 'Comprar harina el lunes')
  assert.equal(notebookFor(app, main.id, notes, 2), notes)
})
