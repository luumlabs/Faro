import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { ChatRequest, StreamEvent } from '../../src/providers/types.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../../src/app.ts')

export const GB = 1024 ** 3
export const K = 1024
/** `silent`: nothing comes back. */
export type Answer = { status?: number; json?: unknown; lines?: unknown[]; events?: unknown[]; silent?: boolean }
type Asked = { path: string; body: any }

/** An engine on this computer that answers with `routes`, and Faro set on it. */
export async function engine(t: TestContext, routes: Record<string, (body: any) => Answer | Promise<Answer>>) {
  const asked: Asked[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : undefined
      const route = `${req.method} ${req.url}`
      asked.push({ path: route, body })
      const answer = await routes[route]?.(body) ?? { status: 404, json: { error: 'not found' } }
      if (answer.silent) return void res.destroy()
      const type = answer.lines ? 'application/x-ndjson' : answer.events ? 'text/event-stream' : 'application/json'
      res.writeHead(answer.status ?? 200, { 'content-type': type })
      res.end(answer.lines ? answer.lines.map((l) => `${JSON.stringify(l)}\n`).join('') : answer.events ? [...answer.events.map((e) => `data: ${JSON.stringify(e)}\n\n`), 'data: [DONE]\n\n'].join('') : JSON.stringify(answer.json))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const dir = mkdtempSync(join(tmpdir(), 'faro-motores-'))
  const app = new App({ dataDir: dir, realMac: false })
  t.after(async () => {
    await app.stop()
    server.closeAllConnections()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await app.providers.configure('local', { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, enabled: true })
  const chat = async (over: Partial<ChatRequest> & { model: string }) => {
    const told: StreamEvent[] = []
    for await (const ev of app.providers.get('local').chat({ system: 'Eres Faro.', messages: [{ role: 'user', content: 'Hola' }], tools: [], reasoning: 'auto' as ChatRequest['reasoning'], cacheKey: 'prueba', userId: 'prueba', interactive: true, ...over }, await app.providers.config('local'))) told.push(ev)
    const done = told.at(-1)
    assert.equal(done?.type, 'done')
    return { told, done: done as Extract<StreamEvent, { type: 'done' }> }
  }
  const sent = (path: string) => asked.filter((a) => a.path === path).map((a) => a.body)
  return { app, asked, chat, sent, models: () => app.providers.models('local', true) }
}

/** What Ollama tells of a large model. */
export const BIG = { 'general.architecture': 'casa', 'casa.context_length': 262_144, 'casa.block_count': 36, 'casa.attention.head_count': 32, 'casa.attention.head_count_kv': 8, 'casa.attention.key_length': 128, 'casa.attention.value_length': 128, 'casa.embedding_length': 4096 }

export function ollama(over: { rows?: any[]; show?: Record<string, any>; ps?: any[]; chat?: (body: any) => Answer } = {}) {
  const rows = over.rows ?? [{ name: 'casa:8b', model: 'casa:8b', size: 5 * GB, digest: 'a' }]
  return {
    'GET /v1/models': () => ({ json: { data: rows.map((r) => ({ id: r.name, object: 'model', owned_by: 'library' })) } }),
    'GET /api/tags': () => ({ json: { models: rows } }),
    'GET /api/ps': () => ({ json: { models: over.ps ?? [] } }),
    'POST /api/show': (body: any) => ({ json: { model_info: BIG, capabilities: ['completion', 'tools', 'vision', 'thinking'], ...over.show?.[body.model] } }),
    'POST /api/chat': over.chat ?? (() => ({ lines: [{ message: { role: 'assistant', content: 'Hola.' }, done: false }, { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 900, prompt_eval_cached_count: 800, eval_count: 4 }] })),
  }
}
