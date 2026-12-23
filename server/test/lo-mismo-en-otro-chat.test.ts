import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model } from './support/faro.ts'
import type { App as AppT } from '../src/app.ts'

/*
 * The same thing asked for in two chats, or done by a routine and again from a chat: whoever does it the second time is
 * told, as a fact beside its result. Nothing is refused nor joined: two may be wanted.
 */

const { App } = await import('../src/app.ts')

test('a task set twice from two chats: both stay, and the second one is told of the first', async (t) => {
  const { app, agent, idle } = await boot(t)
  app.db.setSetting('autonomy', 'auto')
  const home = app.conversations.create(agent.id, 'chat', 'Casa'), day = app.conversations.create(agent.id, 'chat', 'Día a día')
  const asks = async (chat: string, args: Record<string, unknown>) => {
    model.reply = (req) => (req.messages.at(-1)?.role === 'tool' ? 'Listo.' : { calls: [{ name: 'task_schedule', args }] })
    app.runtime.send(chat, { text: `Pon esto: ${args.title}`, source: 'mac' })
    await idle()
    return app.conversations.messages(chat, { includeHidden: true }).filter((m) => m.role === 'tool').at(-1)!.content
  }
  const flight = { title: 'Precio del vuelo a Lisboa', instructions: 'Mira el precio y dímelo', daily_at: '09:00' }
  assert.doesNotMatch(await asks(home.id, flight), /otra tarea parecida/)
  const first = app.tasks.list()[0]!
  const second = await asks(day.id, { ...flight, title: 'Precio vuelo Lisboa', instructions: 'Comprueba cuánto cuesta' })
  assert.match(second, new RegExp(`^Listo: "Precio vuelo Lisboa".* Ya había otra tarea parecida: «Precio del vuelo a Lisboa» \\([^)]*9:00\\), id ${first.id}, pedida en otra conversación «Casa»\\. Siguen las dos\\.`))
  assert.equal(app.tasks.list().filter((x) => x.enabled).length, 2)
  assert.doesNotMatch(await asks(day.id, { title: 'Regar las plantas', instructions: 'Avisa', daily_at: '10:00' }), /parecida/)
  // Nothing of a private chat is told outside it.
  const secret = app.conversations.create(agent.id, 'chat', '', true)
  await asks(secret.id, { title: 'Reservar mesa en La Parra', instructions: 'Resérvala', daily_at: '11:00' })
  assert.doesNotMatch(await asks(home.id, { title: 'Reservar mesa La Parra', instructions: 'Resérvala', daily_at: '12:00' }), /parecida/)
})

test('a message a routine had sent, sent again from a chat: its result says so, also after a restart', async (t) => {
  const { app, agent, dir } = await boot(t)
  app.db.setSetting('autonomy', 'auto')
  const mail = (to: string, subject: string) => ({
    name: 'mail_send', group: 'mail', parameters: { type: 'object', properties: {} },
    describe: () => ({ tool: 'mail_send', category: 'messages', tier: 2, title: `Enviar correo a ${to}: «${subject}»`, details: {}, recipient: to, app: 'Mail' }),
    run: async () => ({ content: 'Enviado.' }),
  })
  let n = 0
  const sends = async (from: AppT, conversationId: string, to: string, subject: string) => {
    const tool = mail(to, subject)
    from.policy.addRule({ agentId: null, category: '*', tool: '*', conditions: {}, effect: 'allow', note: '' })
    const ctx: any = { app: from, agent: from.agents.get(agent.id), conversationId, runId: 'r', signal: new AbortController().signal, depth: 0, background: false, tainted: false }
    return (await (from.runtime as any).execute({ id: `c${++n}`, name: tool.name, arguments: '{}' }, [tool], ctx)).content as string
  }
  const task = app.tasks.create({ agentId: agent.id, title: 'Enviar las nóminas', instructions: 'Envíalas', schedule: { type: 'daily', time: '09:00' } } as any)
  const chat = app.conversations.create(agent.id, 'chat', 'Papeles')
  assert.equal(await sends(app, app.tasks.executionConversation(task.id), 'gestoria@example.com', 'Nóminas'), 'Enviado.')
  assert.equal(await sends(app, chat.id, 'ana@example.com', 'Nóminas'), 'Enviado.', 'somebody else')
  await app.stop()

  const again = new App({ dataDir: dir })
  t.after(() => again.stop())
  assert.match(await sends(again, chat.id, 'Gestoria@example.com', 'Las nóminas de este mes'), new RegExp(`^Enviado\\.\\n\\nYa se había hecho lo mismo, o algo para el mismo destinatario, .+ desde una tarea programada «Enviar las nóminas» \\(${task.id}\\)\\.$`))
  // What this very chat did is in its history, and what a private one did is told nowhere.
  assert.doesNotMatch(await sends(again, chat.id, 'ana@example.com', 'Otra cosa'), /Ya se había hecho/)
  const secret = again.conversations.create(agent.id, 'chat', '', true)
  await sends(again, secret.id, 'luis@example.com', 'Sorpresa')
  assert.equal(await sends(again, chat.id, 'luis@example.com', 'Hola'), 'Enviado.')
})
