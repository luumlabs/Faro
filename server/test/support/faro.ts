// A real Faro in a temporary folder with a model that answers what the test says. Fictitious data only.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { until } from './wait.ts'
import type { ChatRequest } from '../../src/providers/types.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../../src/app.ts')
const { PROVIDERS } = await import('../../src/providers/catalog.ts')

/** `input`: the tokens its request is counted as. `atOnce`: nothing of it is seen until it is whole. */
export type Reply = string | { text?: string; calls?: { name: string; args?: unknown }[]; input?: number; atOnce?: boolean }
export const model = {
  calls: [] as ChatRequest[],
  reply: (_req: ChatRequest): Reply | Promise<Reply> => 'Vale.',
}
let made = 0
PROVIDERS.push({
  id: 'fake-faro', label: 'Fake', auth: 'none', defaultBaseUrl: 'http://fake.invalid', 
  async *chat(req: ChatRequest) {
    model.calls.push(req)
    const out = await model.reply(req)
    const r = typeof out === 'string' ? { text: out } : out
    const toolCalls = 'calls' in r && r.calls ? r.calls.map((c) => ({ id: `call_${++made}`, name: c.name, arguments: JSON.stringify(c.args ?? {}) })) : undefined
    if (!('atOnce' in r && r.atOnce)) {
      for (const delta of r.text?.match(/[\s\S]{1,8}/g) ?? []) yield { type: 'text', delta }
      for (const { id, name } of toolCalls ?? []) yield { type: 'tool_call', id, name }
    }
    yield { type: 'done', finishReason: toolCalls ? 'tool_calls' : 'stop', usage: { input: ('input' in r && r.input) || 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: r.text ?? '', ...(toolCalls ? { toolCalls } : {}) } }
  },
  // The second reads so little that it carries the least there is of a chat (agents/window.ts).
  models: async () => [{ id: 'm', tools: true, vision: false }, { id: 'small', tools: true, vision: false, context: 8_000 }],
} as any)

/** The requests of her turns, not a side request of memory or of a title. */
export const turns = () => model.calls.filter((r) => String(r.cacheKey ?? '').startsWith('agent:'))
export const sent = (req: ChatRequest | undefined) => (req?.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')

export async function boot(t: { after: (f: () => Promise<void>) => void }) {
  model.calls.length = 0
  model.reply = () => 'Vale.'
  const dir = mkdtempSync(join(tmpdir(), 'faro-prueba-'))
  const app = new App({ dataDir: dir })
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  await app.providers.configure('fake-faro', { enabled: true })
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-faro', model: 'm', reasoning: 'off' } as any)
  app.db.setSetting('memory.model', { provider: 'fake-faro', model: 'm' })
  const idle = () => until(() => !app.db.all<{ id: string }>('SELECT id FROM conversations').some((c) => app.runtime.isRunning(c.id)), 20_000, 'the turns to end')
  t.after(async () => {
    await idle().catch(() => undefined)
    try {
      await app.stop()
    } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    app,
    agent,
    dir,
    idle,
    /** A conversation as it was left: what she said and what Faro answered, in turns, some days ago. */
    chat(title: string, lines: string[], o: { daysAgo?: number; agentId?: string; kind?: string; tainted?: boolean; incognito?: boolean } = {}) {
      const c = app.conversations.create(o.agentId ?? agent.id, (o.kind ?? 'chat') as any, title, !!o.incognito)
      lines.forEach((content, i) => {
        app.conversations.add(c.id, i % 2 ? { role: 'assistant', source: 'agent', content } : { role: 'user', source: 'mac', content })
        // What it read came after her first words: every answer was written with it in front.
        if (!i && o.tainted) app.conversations.update(c.id, { tainted: true })
      })
      if (o.daysAgo) this.age(c.id, o.daysAgo)
      return c.id
    },
    /** As if it had happened some days ago. */
    age(conversationId: string, days: number) {
      const at = new Date(Date.now() - days * 86_400_000).toISOString()
      app.db.run('UPDATE messages SET created_at = ? WHERE conversation_id = ?', at, conversationId)
      app.db.run("UPDATE conversations SET created_at = ?, updated_at = ?, memory_snapshot = CASE memory_snapshot WHEN '' THEN '' ELSE json_set(memory_snapshot, '$.at', ?) END WHERE id = ?", at, at, at, conversationId)
    },
    /** She writes, and Faro answers. What her message was read with is returned. */
    async say(conversationId: string, text: string) {
      app.runtime.send(conversationId, { text, source: 'mac' })
      await idle()
      const mine = app.conversations.messages(conversationId).filter((m) => m.role === 'user' && m.content === text).at(-1)
      return mine?.context ?? ''
    },
  }
}
