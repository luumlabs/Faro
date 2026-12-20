import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ChatRequest } from '../src/providers/types.ts'
import { until } from './support/wait.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { internalCalendar } = await import('../src/services/internal-calendar.ts')
const { MacEngine, setMacEngine } = await import('../src/tools/computer.ts')

for (const panel of ['closed', 'open']) test(`restarting Faro with the panel ${panel} restores context without replaying the Mac action`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-panel-restart-'))
  const localFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network call') })
  const requests: ChatRequest[] = []
  const provider = 'restart-' + randomUUID()
  const command = 'Abre TextEdit para la lista del jueves.'
  const answer = 'Abrí el editor para tu lista.'
  const follow = '¿Qué día te dije?'
  const actions: string[] = []
  class Screen extends MacEngine {
    constructor() { super(() => undefined) }
    override async call<T>(cmd: string): Promise<T> {
      if (cmd === 'config') return {} as T
      actions.push(cmd)
      assert.equal(cmd, 'open')
      return { pid: 1, name: 'TextEdit', active: true } as T
    }
  }
  PROVIDERS.push({
    id: provider, label: 'Restart', description: '', auth: 'none', defaultBaseUrl: 'https://unused.invalid', cacheStrategy: '',
    async models() { return [{ id: 'fixture', vision: false, tools: true }] },
    async *chat(request) {
      const n = requests.push(request)
      const toolCalls = n === 1 ? [{ id: randomUUID(), name: 'mac_open_app', arguments: JSON.stringify({ app: 'TextEdit', al_frente: true }) }] : undefined
      yield { type: 'done', message: { role: 'assistant', content: n === 1 ? '' : n === 2 ? answer : 'Jueves.', toolCalls },
        usage: { input: 1, output: 1, cachedInput: 0 }, finishReason: toolCalls ? 'tool_calls' : 'stop' }
    },
  })
  t.after(() => {
    setMacEngine(undefined)
    PROVIDERS.splice(PROVIDERS.findIndex(p => p.id === provider), 1)
    rmSync(dir, { recursive: true, force: true })
  })

  let previous = ''
  for (const first of [true, false]) {
    setMacEngine(new Screen())
    const app = new App({ dataDir: dir, realMac: true })
    const admin = randomUUID(), strong = randomUUID()
    const auth = new Auth(app.db, { admin, strong, bridge: randomUUID() })
    const proof = createHmac('sha256', strong).update('faro:companion:v1').digest('hex')
    const api = createApi(app, auth, { get: () => null, set() {} })
    const server = createServer((req, res) => void api(req, res))
    try {
      // Exercise normal startup and recovery, keeping all unrelated integrations offline.
      t.mock.method(app as unknown as { tick(): void }, 'tick', () => {})
      t.mock.method(app.mcp, 'connectAll', async () => {})
      t.mock.method(internalCalendar(app), 'warmApple', async () => {})
      if (first) {
        app.db.setSetting('upgrade.financeFarewell', { done: new Date().toISOString() })
        await app.providers.configure(provider, { enabled: true })
        app.agents.create({ template: 'main', provider, model: 'fixture' })
      }
      await app.start()
      if (previous) {
        assert.equal(app.db.get('SELECT 1 FROM conversations WHERE id = ?', previous), undefined)
        assert.equal(app.runtime.isRunning(previous), false)
      }
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      assert.ok(address && typeof address !== 'string')
      const http = async (path: string, body?: object, method = body ? 'POST' : 'GET') => {
        const res = await localFetch('http://127.0.0.1:' + address.port + '/api/' + path, {
          method, headers: { authorization: 'Bearer ' + admin, 'x-faro-companion': proof, 'content-type': 'application/json' },
          body: body && JSON.stringify(body),
        })
        const data = await res.json() as any
        assert.equal(res.status, 200, path + ' ' + JSON.stringify(data))
        return data
      }
      const { id } = await http('companion/sessions', {})
      assert.notEqual(id, previous)
      assert.deepEqual(app.conversations.messages(id), [])
      const history = (await http('companion/sessions/' + id + '/history')).messages
      assert.deepEqual(history, (await http('companion/history')).messages)
      assert.deepEqual(history.map((m: { text: string }) => m.text), first ? [] : [command, answer])
      assert.equal(requests.length, first ? 0 : 2)
      const room = 'conversations/' + id
      await http(room + '/messages', { text: first ? command : follow, requestId: randomUUID(), companion: 'act' })
      await until(() => !app.runtime.isRunning(id))
      assert.deepEqual(actions, ['open'])
      assert.equal(requests.length, first ? 2 : 3)
      if (!first) {
        const messages = requests[2]!.messages
        const sent = JSON.stringify(messages)
        assert.equal(messages.filter(m => m.role === 'user').length, 1)
        assert.ok(sent.includes(follow) && sent.includes(answer))
        assert.equal(sent.split(command).length - 1, 1)
        assert.match(sent, /quoted for reference only/)
        assert.doesNotMatch(sent, /mac_open_app/)
        assert.deepEqual((await http('companion/history')).messages.map((m: { text: string }) => m.text), [command, answer, follow, 'Jueves.'])
      }
      if (!first || panel === 'closed') await http(room, undefined, 'DELETE')
      previous = id
    } finally {
      server.close()
      if (app.db.raw.isOpen) await app.stop()
    }
  }
})
