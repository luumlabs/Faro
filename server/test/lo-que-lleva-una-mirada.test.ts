// What a pass has at hand (services/pass-tools.ts, tools/at-hand.ts): a few tools and a short prompt, the rest when it
// asks for them, and what it can leave changed. Real App, a model that answers what the test says, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent, type Reply } from './support/faro.ts'
import { until } from './support/wait.ts'
import type { ChatRequest } from '../src/providers/types.ts'

const { backgroundRun, ONLY_LOOKS } = await import('../src/services/pass.ts')
const { hersFirst, PassHand } = await import('../src/services/pass-tools.ts')
const { toolsFor } = await import('../src/tools/registry.ts')

type Faro = Awaited<ReturnType<typeof boot>>
const names = (r: ChatRequest) => r.tools.map((t) => t.name)
const weight = (r: ChatRequest) => r.system.length + JSON.stringify(r.tools).length
/** One look, whose model uses these tools one after another and then says this. */
async function look(f: Faro, calls: { name: string; args?: unknown }[], more: { kind?: 'vigia' | 'check' | 'look'; tainted?: boolean; folderId?: string } = {}) {
  let step = 0
  model.calls.length = 0
  model.reply = (r: ChatRequest): Reply => (!/\[Prueba\]/.test(sent(r)) ? '{}' : step < calls.length ? { calls: [calls[step++]!] } : 'NADA')
  await backgroundRun(f.app, { agentId: f.agent.id, text: `[Prueba]\n${ONLY_LOOKS}`, kind: 'look', ...more })
  await f.idle()
  return model.calls.filter((r) => /\[Prueba\]/.test(sent(r)))
}
/** Something they have in hand: a budget they wait for. */
function bathroom(f: Faro) {
  const chat = f.chat('El baño', ['El fontanero me manda el presupuesto del baño esta semana', 'Vale.'])
  const hers = f.app.conversations.messages(chat)[0]!
  f.app.matters.keep({ news: [{ id: null, title: 'Presupuesto del baño', state: 'El fontanero quedó en mandarlo', turn: 'other', dueAt: null, status: 'open', evidence: hers.content, seq: hers.seq, newsAt: hers.createdAt, category: null }], gone: [], dropped: [] }, { agentId: f.agent.id, conversationId: chat, tainted: false, bank: 0 })
  return f.app.matters.all(f.agent.id)[0]!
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

test('it is told to begin with what is hers, by what there is of it here', async (t) => {
  const { f } = await connected(t)
  const first = () => hersFirst(f.app, f.agent.id)
  assert.match(first(), /^Empieza por lo suyo: lo que ya sabes \(memory_search\), su correo \(mail_search, mail_read\) y su agenda \(calendar_events\)\. Después, la web; y el navegador/)
  noteLooks(f.app.db, { mcp_notion: true, mcp_linear: false })
  assert.match(first(), /su agenda \(calendar_events\) y sus conectores \(Notion\)\./)
  // What she has switched off is not named either.
  f.app.db.setSetting('capabilities.disabled', ['mail', 'browser'])
  assert.match(first(), /^Empieza por lo suyo: lo que ya sabes \(memory_search\), su agenda \(calendar_events\) y sus conectores \(Notion\)\. Después, la web\.$/)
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

test('a look brings what they have in hand up to date; that it is over is hers to say once it has read outside, unless its date has passed', async (t) => {
  const f = await boot(t)
  const m = bathroom(f)
  const steps = await look(f, [
    { name: 'memory_update', args: { id: m.id, content: 'Llegó: 4.200 € con la mampara; falta que digas si sí', toca: 'persona' } },
    { name: 'memory_update', args: { id: m.id, expired: true } },
  ], { tainted: true })
  const now = f.app.matters.get(m.id)
  assert.deepEqual([now.state, now.turn, now.status], ['Llegó: 4.200 € con la mampara; falta que digas si sí', 'person', 'open'])
  assert.match(said(steps.at(-1)!).at(-1)!, /Se cierra cuando ella lo diga/)
  await look(f, [{ name: 'memory_update', args: { id: m.id, expired: true } }])
  assert.equal(f.app.matters.get(m.id).status, 'done')
  f.app.matters.set(m.id, { status: 'open', dueAt: '2020-03-02' })
  await look(f, [{ name: 'memory_update', args: { id: m.id, expired: true } }], { tainted: true })
  assert.equal(f.app.matters.get(m.id).status, 'done')
})

// ── Her connectors ──

const { connectTo } = await import('./support/connector.ts')
const { answerAsk, listAsks } = await import('../src/services/attention.ts')
const { reviewSettingAsks, settle } = await import('../src/services/setting-asks.ts')
const { readSettings, applySetting } = await import('../src/settings/registry.ts')
const { mayLook, noteLooks } = await import('../src/services/connector-looks.ts')

const text = { type: 'string' }
const NOTION = [
  { name: 'search', inputSchema: { type: 'object', properties: { query: text }, required: ['query'] }, annotations: { readOnlyHint: true } },
  { name: 'open_link', inputSchema: { type: 'object', properties: { page_url: text } }, annotations: { readOnlyHint: true } },
  { name: 'create_page', inputSchema: { type: 'object', properties: { title: text } }, annotations: { readOnlyHint: false } },
  { name: 'tidy_up', inputSchema: { type: 'object', properties: {} } },
]
const SEARCH = { name: 'mcp__notion__search', args: { query: 'reforma del baño' } }
const MAC = { kind: 'desktop' as const, strong: false }
/** Faro with two connectors it was never let look at, a shop's (money) and a bank's. */
async function connected(t: Parameters<typeof boot>[0]) {
  const f = await boot(t)
  const reached: string[] = []
  const add = (id: string, name: string, url: string, tools: Parameters<typeof connectTo>[2]) => connectTo(f.app, { id, name, url }, tools, { onCall: (tool, args) => (reached.push(`${name} ${tool} ${JSON.stringify(args)}`), 'El presupuesto llegó el martes.') })
  await add('mcp_notion', 'Notion', 'https://mcp.notion.example/mcp', NOTION)
  await add('mcp_linear', 'Linear', 'https://mcp.linear.example/mcp', [{ name: 'list_issues', annotations: { readOnlyHint: true } }])
  await add('mcp_ynab', 'YNAB', 'https://mcp.ynab.com/mcp', [{ name: 'list_accounts', annotations: { readOnlyHint: true } }])
  return { f, reached, asks: () => listAsks(f.app.db, 'open') }
}

test('it knows which connectors there are, and only what reads in them; none with her money', async (t) => {
  const { f } = await connected(t)
  const [first, second] = await look(f, [{ name: 'more_tools', args: { groups: ['Notion'] } }])
  const more = first!.tools.find((x) => x.name === 'more_tools')!
  assert.match(more.description, /Linear \(conector\), Notion \(conector\)/)
  assert.doesNotMatch(more.description, /YNAB/)
  assert.deepEqual(names(second!).filter((n) => n.startsWith('mcp__')), ['mcp__notion__search'], 'the one it asked for, and not the others')
})

test('the first time it wants to look in one, she is asked once for all of them, without ringing, and it goes on without them', async (t) => {
  const { f, reached, asks } = await connected(t)
  const chat = f.chat('El baño', ['El fontanero me manda el presupuesto del baño', 'Vale.'])
  const steps = await look(f, [SEARCH, { name: 'mcp__linear__list_issues' }])
  assert.deepEqual(reached, [])
  for (const words of said(steps.at(-1)!)) assert.match(words, /^Por tu cuenta no miras en (Notion|Linear) mientras tu persona no lo diga/)
  const [ask] = asks()
  assert.equal(asks().length, 1)
  assert.deepEqual([ask!.question, ask!.nivel, ask!.conversationId], ['¿Miro en Linear y Notion cuando trabajo por mi cuenta? Solo para leer.', 'resumen', f.app.conversations.current(f.agent.id).id])
  assert.equal(f.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications')!.n, 0)
  await look(f, [SEARCH])
  assert.equal(asks().length, 1)

  // One tap, from any of her devices, and it looks there from then on. Nobody has to be told: no turn in her chat.
  const turnsBefore = f.app.conversations.messages(chat).length
  answerAsk(f.app, ask!.id, { option: ask!.options[0]!.id }, new Date(), { kind: 'device', deviceId: 'dev_1', name: 'iPhone', publicKey: 'k' })
  assert.equal(readSettings(f.app).looksAt, 'Linear, Notion')
  const after = await look(f, [SEARCH, { name: 'more_tools', args: { groups: ['Linear', 'Notion'] } }], { tainted: true })
  assert.match(said(after.at(-1)!)[0]!, /El presupuesto llegó el martes/)
  assert.deepEqual(reached, ['Notion search {"query":"reforma del baño"}'])
  assert.equal(asks().length, 0)
  assert.equal(f.app.conversations.messages(chat).length, turnsBefore)
  // What writes there, what says nothing of itself and what opens any address are never its own to use.
  for (const name of ['create_page', 'tidy_up', 'open_link']) assert.ok(!names(after.at(-1)!).includes(`mcp__notion__${name}`), name)
})

test('a no is kept: that connector is not offered again, and a new one is asked about by itself', async (t) => {
  const { f, reached, asks } = await connected(t)
  await look(f, [SEARCH])
  answerAsk(f.app, asks()[0]!.id, { option: asks()[0]!.options[1]!.id }, new Date(), MAC)
  assert.deepEqual([mayLook(f.app.db, 'mcp_notion'), mayLook(f.app.db, 'mcp_linear')], [false, false])
  const again = await look(f, [SEARCH])
  assert.doesNotMatch(again[0]!.tools.find((x) => x.name === 'more_tools')!.description, /Linear|Notion/)
  assert.equal(asks().length, 0)
  assert.deepEqual(reached, [])
  await connectTo(f.app, { id: 'mcp_todo', name: 'Todoist', url: 'https://mcp.todoist.example/mcp' }, [{ name: 'list_tasks', annotations: { readOnlyHint: true } }])
  await look(f, [{ name: 'mcp__todoist__list_tasks' }])
  assert.equal(asks()[0]?.question, '¿Miro en Todoist cuando trabajo por mi cuenta? Solo para leer.')
})

test('taking the yes back works at once, and what it looks for never carries a secret', async (t) => {
  const { f, reached, asks } = await connected(t)
  applySetting(f.app, 'looksAt', 'notion', { by: 'api', who: MAC })
  assert.equal(readSettings(f.app).looksAt, 'Notion')
  assert.equal(mayLook(f.app.db, 'mcp_linear'), undefined, 'the one she was not asked about stays so')
  const secret = await look(f, [{ name: 'mcp__notion__search', args: { query: 'la clave es: Tr3s-Tristes!Tigres' } }, { name: 'mcp__notion__search', args: { query: '4111111111111111' } }])
  assert.match(said(secret.at(-1)!)[0]!, /No miré en Notion: lo que buscabas lleva una contraseña/)
  assert.deepEqual(reached, ['Notion search {"query":"4111111111111111"}'], 'a number of digits alone is an id of its own')
  applySetting(f.app, 'looksAt', '', { by: 'api', who: MAC })
  assert.equal(mayLook(f.app.db, 'mcp_notion'), false)
  await look(f, [SEARCH])
  assert.equal(reached.length, 1)
  assert.equal(asks().length, 0)
  await f.app.mcp.remove('mcp_notion')
  assert.equal(mayLook(f.app.db, 'mcp_notion'), undefined)
})

test('her yes adds the connectors she was asked about, and leaves the others as she has them by then', async (t) => {
  const { f, asks } = await connected(t)
  applySetting(f.app, 'looksAt', 'Linear', { by: 'api', who: MAC })
  await look(f, [SEARCH])
  assert.equal(asks()[0]!.question, '¿Miro en Notion cuando trabajo por mi cuenta? Solo para leer.')
  // Before she answers she takes Linear back, and lets it look in a new one.
  await connectTo(f.app, { id: 'mcp_todo', name: 'Todoist', url: 'https://mcp.todoist.example/mcp' }, [{ name: 'list_tasks', annotations: { readOnlyHint: true } }])
  applySetting(f.app, 'looksAt', 'Todoist', { by: 'api', who: MAC })
  answerAsk(f.app, asks()[0]!.id, { option: asks()[0]!.options[0]!.id }, new Date(), MAC)
  assert.equal(readSettings(f.app).looksAt, 'Notion, Todoist')
})

test('the question about her connectors is there while they connect, at every start, and goes when she has dealt with one', async (t) => {
  const { f, asks } = await connected(t)
  await look(f, [SEARCH])
  const put = asks()[0]!
  // Faro has just started: the connectors are hers, and what each one does is not known yet.
  const hub = f.app.mcp as unknown as Record<'lists' | 'connections', Map<string, unknown>>
  const lists = new Map(hub.lists)
  hub.lists.clear()
  hub.connections.clear()
  reviewSettingAsks(f.app)
  assert.deepEqual(asks().map((a) => a.id), [put.id])
  // What she lets it do in another one is not about these.
  await connectTo(f.app, { id: 'mcp_todo', name: 'Todoist', url: 'https://mcp.todoist.example/mcp' }, [{ name: 'list_tasks', annotations: { readOnlyHint: true } }])
  applySetting(f.app, 'looksAt', 'Todoist', { by: 'api', who: MAC })
  reviewSettingAsks(f.app)
  assert.deepEqual(asks().map((a) => a.id), [put.id])
  answerAsk(f.app, put.id, { option: put.options[0]!.id }, new Date(), MAC)
  assert.equal(readSettings(f.app).looksAt, 'Linear, Notion, Todoist')

  // Asked again, she says no to one of the two in Ajustes: the question that names both is over.
  f.app.db.setSetting('mcp.looks', {})
  for (const [id, list] of lists) hub.lists.set(id, list)
  await look(f, [SEARCH])
  assert.match(asks()[0]!.question, /Linear, Notion y Todoist/)
  noteLooks(f.app.db, { mcp_linear: false })
  reviewSettingAsks(f.app)
  assert.deepEqual(asks(), [])
  // A connector she takes away, or one that turns out to have nothing to look at, leaves nothing to ask.
  await look(f, [SEARCH])
  assert.equal(asks()[0]!.question, '¿Miro en Notion y Todoist cuando trabajo por mi cuenta? Solo para leer.')
  hub.lists.set('mcp_todo', (hub.lists.get('mcp_todo') as { reads: boolean }[]).map((x) => ({ ...x, reads: false })))
  reviewSettingAsks(f.app)
  assert.deepEqual(asks(), [])
  // One that has not come up yet, and nobody was asked about, is not put to her.
  await connectTo(f.app, { id: 'mcp_docs', name: 'Docs', url: 'https://mcp.docs.example/mcp' }, [{ name: 'list_docs', annotations: { readOnlyHint: true } }])
  hub.lists.delete('mcp_docs')
  for (const leaves of [() => f.app.mcp.setEnabled('mcp_notion', false), () => f.app.mcp.remove('mcp_notion')]) {
    f.app.db.run("UPDATE mcp_servers SET enabled = 1 WHERE id = 'mcp_notion'")
    hub.lists.set('mcp_notion', lists.get('mcp_notion'))
    await look(f, [SEARCH])
    assert.equal(asks()[0]!.question, '¿Miro en Notion cuando trabajo por mi cuenta? Solo para leer.')
    await leaves()
    reviewSettingAsks(f.app)
    assert.deepEqual(asks(), [], 'paused, or gone')
  }
})

test('what she has left since she was asked does not come back with her yes', async (t) => {
  const { f } = await connected(t)
  const show = f.app.folders.watch(f.agent.id, { title: 'Exposición de Sorolla', why: 'Le gusta', ref: 'r1', nextAt: new Date().toISOString() })
  for (const [folder, left] of [[f.app.folders.begin(bathroom(f)), 'rest'], [show, 'no']] as const) {
    f.app.folders.set(folder.id, left)
    settle(f.app, { name: 'looksAt', value: 'Notion', folder: folder.id }, MAC)
    assert.equal(f.app.folders.get(folder.id).status, left)
  }
})

test('what it was on when it missed that connector is looked at again as soon as she says yes', async (t) => {
  const { f, reached, asks } = await connected(t)
  const folder = f.app.folders.begin(bathroom(f))
  await look(f, [SEARCH], { folderId: folder.id })
  let step = 0
  model.calls.length = 0
  model.reply = (r) => (!/\[Ronda/.test(sent(r)) ? '{}' : step++ ? 'APUNTE: Llegó el presupuesto\nVOLVER: mañana' : { calls: [SEARCH] })
  answerAsk(f.app, asks()[0]!.id, { option: asks()[0]!.options[0]!.id }, new Date(), MAC)
  await until(() => f.app.folders.notes(folder.id).some((n) => /Llegó el presupuesto/.test(n.text)))
  assert.deepEqual(reached, ['Notion search {"query":"reforma del baño"}'])
})
