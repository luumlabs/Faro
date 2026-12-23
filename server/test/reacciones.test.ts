import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'

/*
 * What she did with each thing Faro told her (services/reactions.ts): written down where it happens, read in one call.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const A = await import('../src/services/attention.ts')
const { reactions } = await import('../src/services/reactions.ts')

const servers: Server[] = []
after(() => servers.forEach((s) => { s.close(); s.closeAllConnections() }))

const HOUR = 3_600_000
const twoOptions = [
  { etiqueta: 'Sí', entonces: 'Confirma la cita de prueba.' },
  { etiqueta: 'No', entonces: 'No hagas nada.' },
]

async function setup(t: { after(fn: () => unknown): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-reacciones-'))
  const app = new App({ dataDir: dir, realMac: false })
  t.after(() => (app.db.close(), rmSync(dir, { recursive: true, force: true })))
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'm', reasoning: 'off' })
  const chat = app.conversations.create(agent.id)
  ;(app.runtime as any).resume = () => undefined
  const hour = new Date().getHours()
  app.db.setSetting('rhythm.quiet', { start: `${String((hour + 4) % 24).padStart(2, '0')}:00`, end: `${String((hour + 6) % 24).padStart(2, '0')}:00` })
  const admin = 'a'.repeat(32)
  const handle = createApi(app, new Auth(app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32) }), { get: () => null, set() {} } as any)
  const server = createServer((req, res) => void handle(req, res))
  servers.push(server)
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
  const seen = async (body: unknown) => assert.equal((await fetch(`http://127.0.0.1:${port}/api/notifications/seen`, { method: 'POST', headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 200)
  const tell = (title: string, over: Record<string, unknown> = {}) => A.deliverNotice(app, { agentId: agent.id, conversationId: chat.id, origin: 'background', title, body: 'x', nivel: 'ahora', asunto: title, ...over }).notification!.id
  const ask = (question: string) => A.createAsk(app, { agentId: agent.id, originConversationId: chat.id, conversationId: chat.id, question, options: twoOptions, tainted: false, origin: 'background', foreground: false, nivel: 'ahora', asunto: question }).ask
  const did = (at = new Date()) => Object.fromEntries(reactions(app.db, new Date(Date.now() - 90 * 24 * HOUR), at).map((r) => [r.title, r.did]))
  return { app, agent, chat, seen, tell, ask, did }
}

test('a notice keeps what she did with it: opened it, put it away, or left it a day; what waited in silence or Faro took back says nothing', async (t) => {
  const { app, seen, tell, did } = await setup(t)
  const opened = tell('Abierto')
  const away = tell('Apartado')
  tell('Dejado')
  tell('Callado', { nivel: 'resumen' })
  const gone = tell('Retirado')
  const old = tell('Sustituido', { asunto: 'mismo' })
  const now = tell('El que lo sustituye', { asunto: 'mismo' })
  assert.deepEqual(new Set(Object.values(did())), new Set([null]), 'nothing is known yet')

  await seen({ ids: [opened, away] })
  assert.deepEqual([did()['Abierto'], did()['Apartado']], [null, null], 'in front of her, and nothing more')
  await seen({ ids: [opened], read: true })
  await seen({ ids: [away], read: true, away: true })
  await seen({ ids: [opened], read: true, away: true })
  app.notifications.markRead([gone])
  assert.deepEqual(did(), { Abierto: 'opened', Apartado: 'put_away', Dejado: null, Callado: null, Retirado: null, 'El que lo sustituye': null })
  assert.equal(app.notifications.get(away)!.read, true)
  assert.equal(app.notifications.get(old)!.replacedBy, now)

  assert.deepEqual(did(new Date(Date.now() + 25 * HOUR)), { Abierto: 'opened', Apartado: 'put_away', Dejado: 'ignored', Callado: null, Retirado: null, 'El que lo sustituye': 'ignored' })
  const first = reactions(app.db, new Date(Date.now() - HOUR)).find((r) => r.id === opened)!
  assert.deepEqual([first.kind, first.rang, first.hers, first.tainted, first.seen], ['notice', true, false, false, true])
  assert.ok(first.didAt)
})

test('a question says how it ended: answered, «Más tarde», opened and left, or seen and let expire', async (t) => {
  const { app, seen, ask, did } = await setup(t)
  const answered = ask('¿Confirmo la cita de prueba?')
  const later = ask('¿Renuevo el abono de prueba?')
  const opened = ask('¿Cambio la hora de la clase de prueba?')
  const left = ask('¿Pido otra copia de la llave de prueba?')
  const never = ask('¿Riego las plantas de prueba?')
  A.answerAsk(app, answered.id, { option: 'o1' })
  A.laterAsk(app, later.id)
  const noticeOf = (id: string) => app.db.get<{ n: string }>('SELECT notification_id AS n FROM asks WHERE id = ?', id)!.n
  await seen({ ids: [noticeOf(opened.id)], read: true })
  await seen({ ids: [noticeOf(left.id)] })
  app.db.run("UPDATE asks SET status = 'expired' WHERE id IN (?, ?)", left.id, never.id)
  assert.deepEqual(did(), {
    '¿Confirmo la cita de prueba?': 'answered',
    '¿Renuevo el abono de prueba?': 'put_away',
    '¿Cambio la hora de la clase de prueba?': 'opened',
    '¿Pido otra copia de la llave de prueba?': 'ignored',
    '¿Riego las plantas de prueba?': null,
  })
})
