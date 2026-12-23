// What a pass has at hand (services/pass-tools.ts, tools/at-hand.ts): a few tools and a short prompt, the rest when it
// asks for them, and what it can leave changed. Real App, a model that answers what the test says, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent, type Reply } from './support/faro.ts'
import type { ChatRequest } from '../src/providers/types.ts'

const { backgroundRun, ONLY_LOOKS } = await import('../src/services/pass.ts')
const { PassHand } = await import('../src/services/pass-tools.ts')
const { toolsFor } = await import('../src/tools/registry.ts')

type Faro = Awaited<ReturnType<typeof boot>>
const names = (r: ChatRequest) => r.tools.map((t) => t.name)
const weight = (r: ChatRequest) => r.system.length + JSON.stringify(r.tools).length
/** One look, whose model uses these tools one after another and then says this. */
async function look(f: Faro, calls: { name: string; args?: unknown }[], more: { kind?: 'vigia' | 'check' | 'look'; tainted?: boolean } = {}) {
  let step = 0
  model.calls.length = 0
  model.reply = (r: ChatRequest): Reply => (!/\[Prueba\]/.test(sent(r)) ? '{}' : step < calls.length ? { calls: [calls[step++]!] } : 'NADA')
  await backgroundRun(f.app, { agentId: f.agent.id, text: `[Prueba]\n${ONLY_LOOKS}`, kind: 'look', ...more })
  await f.idle()
  return model.calls.filter((r) => /\[Prueba\]/.test(sent(r)))
}
/** What its tools answered, in order. */
const said = (r: ChatRequest) => r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content))

test('a look carries what a look uses, a fifth of what a chat does; what it could never do is not there', async (t) => {
  const f = await boot(t)
  const talk = f.chat('Una charla', ['Hola', 'Hola.'])
  await f.say(talk, '¿Qué tal?')
  const chat = model.calls.find((r) => sent(r).includes('¿Qué tal?') && r.tools.length)!
  const [first] = await look(f, [])
  assert.ok(weight(first!) * 5 < weight(chat), `${weight(first!)} against ${weight(chat)}`)
  for (const name of ['web_search', 'web_fetch', 'mail_search', 'calendar_events', 'memory_open', 'notify_user', 'ask_person', 'more_tools']) assert.ok(names(first!).includes(name), name)
  assert.ok(!names(first!).some((n) => /^(?:browser|mac|payment|shell|show)_|_(?:send|draft|create)$/.test(n)), names(first!).join())
  // It says when it comes back in its note; the ones that go over everything plan it.
  assert.ok(!names(first!).includes('plan_check'))
  assert.ok(names((await look(f, [], { kind: 'vigia' }))[0]!).includes('plan_check'))
  assert.match(first!.system, /This is time of your own/)
  assert.doesNotMatch(first!.system, /payment_authorize|task_schedule|# Modo |Your plugins|Show rather than list|have no access to/)

  // Whoever adds a tool says here if it is not for a look: the others can be asked for.
  const all = toolsFor(f.app, f.agent)
  const hand = new PassHand('look')
  const offered = new Set(hand.tools(all, false).map((x) => x.name))
  for (const x of all) if (hand.named([], x.name).length) offered.add(x.name)
  const out = all.filter((x) => !offered.has(x.name) && !['payments', 'images', 'visuals', 'shell', 'shortcuts'].includes(x.group)).map((x) => x.name).sort()
  assert.deepEqual(out, [
    'apple_calendar_write', 'brief_publish', 'browser_handoff', 'browser_upload', 'browser_verification', 'calendar_create_event', 'calendar_delete_event', 'calendar_update_event',
    'conversation_title', 'faro_configure', 'imessage_send', 'mac_handoff', 'mail_draft', 'mail_send', 'notes_create', 'parallel_work', 'plugin_create', 'preference_remove', 'preference_save',
    'proton_connect', 'provider_connect', 'reminder_create', 'skill_manage', 'task_schedule', 'vault_edit', 'vault_import_file', 'vault_prepare_account', 'wait', 'work_rhythm',
  ].filter((n) => all.some((x) => x.name === n)))
})

test('it asks for the others and has them, with what guides them, at its next step; one it calls by its name is there too', async (t) => {
  const f = await boot(t)
  const steps = await look(f, [{ name: 'more_tools', args: { groups: ['browser'] } }])
  assert.ok(!names(steps[0]!).includes('browser_open') && names(steps[1]!).includes('browser_open') && names(steps[1]!).includes('browser_snapshot'))
  assert.ok(!names(steps[1]!).includes('browser_handoff'), 'nor then what is not for a look')
  assert.doesNotMatch(steps[0]!.system, /# Using the web and the Mac/)
  assert.match(steps[1]!.system, /# Using the web and the Mac/)

  const named = await look(f, [{ name: 'skills_list' }])
  assert.doesNotMatch(said(named[1]!)[0]!, /no existe|no está|fondo/i)
  assert.ok(names(named[1]!).includes('skills_list'))
  // What it opened was for that look.
  assert.ok(!names((await look(f, []))[0]!).includes('skills_list'))
})

test('it reads the skills there are and writes none', async (t) => {
  const f = await boot(t)
  assert.doesNotMatch((await look(f, []))[0]!.system, /# Tus habilidades/, 'nothing to say while there are none')
  const [name, description] = ['mirar-la-caldera', 'Cómo mirar el parte de la caldera en su web']
  f.app.skills.store.insert({ agentId: f.agent.id, name, category: null, title: name, description, content: `---\nname: ${name}\ndescription: ${description}\n---\n\n# Mirar la caldera\n\n1. Abre la web de la comunidad.\n2. Entra en «Averías».`, origin: 'turn', sensitiveCategory: null })
  const [first] = await look(f, [])
  assert.match(first!.system, /# Tus habilidades[\s\S]*mirar-la-caldera/)
  assert.ok(names(first!).includes('skill_view') && !first!.system.includes('skill_manage'))
})

test('a look brings what they have in hand up to date; that it is over is hers to say once it has read outside', async (t) => {
  const f = await boot(t)
  const chat = f.chat('El baño', ['El fontanero me manda el presupuesto del baño esta semana', 'Vale.'])
  const hers = f.app.conversations.messages(chat)[0]!
  f.app.matters.keep({ news: [{ id: null, title: 'Presupuesto del baño', state: 'El fontanero quedó en mandarlo', turn: 'other', dueAt: null, status: 'open', evidence: hers.content, seq: hers.seq, newsAt: hers.createdAt, category: null }], gone: [], dropped: [] }, { agentId: f.agent.id, conversationId: chat, tainted: false, bank: 0 })
  const [m] = f.app.matters.all(f.agent.id)
  const steps = await look(f, [
    { name: 'memory_update', args: { id: m!.id, content: 'Llegó: 4.200 € con la mampara; falta que digas si sí', toca: 'persona' } },
    { name: 'memory_update', args: { id: m!.id, expired: true } },
  ], { tainted: true })
  const now = f.app.matters.get(m!.id)
  assert.deepEqual([now.state, now.turn, now.status], ['Llegó: 4.200 € con la mampara; falta que digas si sí', 'person', 'open'])
  assert.match(said(steps.at(-1)!).at(-1)!, /Se cierra cuando ella lo diga/)
  await look(f, [{ name: 'memory_update', args: { id: m!.id, expired: true } }])
  assert.equal(f.app.matters.get(m!.id).status, 'done')
})
