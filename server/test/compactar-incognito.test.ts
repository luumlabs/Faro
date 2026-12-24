// A turn that works on something written in an incognito chat thinks with her own model, and its chat is marked up to
// there (skill_blocked_seq). A later compaction that folds that turn is read by her own model, as that turn was.
// Invented data.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const W = '../src'
process.env.FARO_SECRETS = 'file'
const { App } = await import(`${W}/app.ts`)
const { PROVIDERS } = await import(`${W}/providers/catalog.ts`)

/** What each model was asked, as one text. */
const asked: { provider: string; text: string }[] = []
for (const id of ['fake-suyo', 'fake-memoria']) {
  PROVIDERS.push({
    id, label: id, auth: 'none', defaultBaseUrl: 'http://fake.invalid', description: '', cacheStrategy: '',
    async *chat(req: any) {
      asked.push({ provider: id, text: req.messages.map((m: any) => m.content).join('\n') })
      yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'Entendido.' } }
    },
    async models() {
      return [{ id: 'm', tools: true, vision: false }]
    },
  } as any)
}

const dirs: string[] = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 6000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await sleep(5)
  }
}

test('a later compaction reads the stretch that carried words of an incognito chat with her own model', async () => {
  const d = mkdtempSync(join(tmpdir(), 'faro-rev-incog-'))
  dirs.push(d)
  const app = new App({ dataDir: d })
  app.db.setSetting('memory.model', { provider: 'fake-memoria', model: 'm' })
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  const mk = (template: string, extra: Record<string, unknown> = {}) => app.agents.create({ template, provider: 'fake-suyo', model: 'm', reasoning: 'off', ...extra } as any)
  const faro = app.agents.list().find((a: any) => a.role === 'main') ?? mk('main', { role: 'main' })
  app.agents.update(faro.id, { provider: 'fake-suyo', model: 'm', reasoning: 'off' } as any)
  const c = app.conversations.create(faro.id)
  // Her turn also works on something written in an incognito chat (agents/runtime.ts, opts.incognito).
  app.runtime.enqueue(c.id, { kind: 'person', input: { text: '¿Alguna novedad?', source: 'mac' }, opts: { depth: 0, incognito: true } })
  await until(() => !app.runtime.isRunning(c.id) && app.conversations.messages(c.id).some((m: any) => m.role === 'assistant' && m.content))
  for (let i = 0; i < 12; i++) {
    app.conversations.add(c.id, { role: 'user', content: `Otra cosa ${i}`, source: 'mac' })
    app.conversations.add(c.id, { role: 'assistant', content: `Respuesta ${i}`, source: 'agent' })
  }
  // A later turn's compaction (no incognito word in that turn): privately = false. Asked in its chat, and read apart.
  for (const apart of [false, true]) {
    app.conversations.update(c.id, { summary: '', summaryUntil: 0 })
    if (apart) app.runtime.inMind = async () => undefined
    asked.length = 0
    await app.reflection.compact(c.id, app.agents.get(faro.id), false)
    assert.ok(app.conversations.get(c.id).summaryUntil > 0)
    assert.deepEqual(asked.map((a) => a.provider), ['fake-suyo'], 'her own model, as that turn')
    assert.equal(asked[0]!.text.includes('Conversación a resumir'), apart)
    assert.ok(asked[0]!.text.includes('¿Alguna novedad?'), 'the compaction did fold that turn')
  }
  app.db.close()
})
