import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A base that runs Faro Server on its own (the Mac's terminal, Debian, Docker) has no browser and no Mac to drive, so
// no paying either: its agents are not offered them, what they read of themselves says so, and Ajustes lists only what
// it has.
process.env.FARO_SECRETS = 'file'
const { cleanupVisualApps, visualApp } = await import('./support/visual-app.ts')
const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { toolsFor, missingToolNote, REAL_MAC_GROUPS } = await import('../src/tools/registry.ts')
const { browserTools } = await import('../src/tools/browser.ts')
const { INTERNAL_CALENDAR_TOOLS } = await import('../src/tools/calendar.ts')
const { systemPrompt } = await import('../src/agents/prompt.ts')
const { selfTools } = await import('../src/tools/self.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { specs } = await import('../src/tools/types.ts')
import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'

const admin = 'a'.repeat(32)
after(cleanupVisualApps)

function fresh(t: TestContext, options: { host?: 'app' | 'server'; realMac?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-base-sin-app-'))
  const app = new App({ dataDir: dir, ...options })
  t.after(() => { app.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const main = app.agents.create({ template: 'main', provider: 'deepseek', model: 'm', role: 'main' })
  return { app, main, names: new Set(toolsFor(app, main).map((tool) => tool.name)) }
}

const BROWSER = browserTools.map((tool) => tool.name)
/** What grants a payment ahead (a trusted store, a purchase authorized before): only payment_authorize spends it, on a page. */
const GRANTS = ['purchase_authorize', 'payment_trust']

/** faro_status, as the agent reads it. */
async function statusOf(base: ReturnType<typeof fresh>, over: Record<string, unknown> = {}) {
  const status = selfTools.find((tool) => tool.name === 'faro_status')!
  const conversation = base.app.conversations.create(base.main.id)
  const said = await status.run({}, { app: base.app, agent: base.main, conversationId: conversation.id, ...over } as never)
  return typeof said === 'string' ? said : (said as { content: string }).content
}

test('a Faro Server base offers no browser (nor filling or paying on a page), no paying at all, and no Mac; what it has stays', (t) => {
  const { app, names } = fresh(t, { host: 'server' })
  assert.equal(app.realMac, false, 'Faro Server never drives the Mac it runs on')
  for (const name of BROWSER) assert.ok(!names.has(name), `${name} is not offered`)
  assert.ok(BROWSER.includes('browser_fill_login') && BROWSER.includes('payment_authorize') && BROWSER.includes('browser_fill_card'))
  for (const name of GRANTS) assert.ok(!names.has(name), `${name} is not offered: nothing here would spend it`)
  assert.ok(!names.has('proton_connect'), 'setting Proton up installs Proton Mail Bridge on the Mac')
  const onTheMac = toolsFor(app, app.agents.list()[0]!).filter((tool) => REAL_MAC_GROUPS.has(tool.group) && !INTERNAL_CALENDAR_TOOLS.has(tool.name))
  assert.deepEqual(onTheMac.map((tool) => tool.name), [])
  // The web, the Cofre's own tools and Faro's own calendar work on any base.
  for (const name of ['web_search', 'web_fetch', 'vault_accounts', 'calendar_events']) assert.ok(names.has(name), `${name} stays`)
})

test('the Mac app keeps the browser and paying; a development copy keeps them too, without the Mac', (t) => {
  const mine = fresh(t)
  assert.equal(mine.app.host, 'app')
  for (const name of [...BROWSER, ...GRANTS, 'proton_connect']) assert.ok(mine.names.has(name), `${name} is offered by the Mac app`)
  assert.ok(mine.names.has('mac_ui') || [...mine.names].some((name) => name.startsWith('mac_')), 'the Mac app drives the Mac')
  const copy = fresh(t, { realMac: false })
  for (const name of [...BROWSER, ...GRANTS]) assert.ok(copy.names.has(name), `${name} is offered by a copy the Mac app's browser can join`)
  assert.ok(![...copy.names].some((name) => name.startsWith('mac_')), 'a copy never drives the Mac')
  assert.ok(!copy.names.has('proton_connect'), 'nor installs anything on it')
  assert.ok(mine.names.has('find_files') && !copy.names.has('find_files'), 'nor searches the files of the home it runs in')
  assert.match(missingToolNote(copy.app, copy.main, 'find_files'), /esta copia de Faro no busca en los archivos de este equipo/)
})

test('what the agent reads of itself on a Faro Server base is true', async (t) => {
  const server = fresh(t, { host: 'server' })
  const prompt = systemPrompt(server.app, server.main, toolsFor(server.app, server.main), '', '')
  assert.match(prompt, /^You are a Faro agent: you work from your person's base, a computer of hers that runs Faro Server without the Mac app/)
  assert.doesNotMatch(prompt, /# Using the web and the Mac/, 'no guide for a browser it does not have')
  // What the base has not is said as such: no permission or connection the person could give would bring it.
  assert.ok(prompt.endsWith('# Limits\nThis base has no browser, no Mac to drive and no payments.'), prompt.slice(-200))
  assert.doesNotMatch(prompt, /permission or connection is missing/)
  assert.match(missingToolNote(server.app, server.main, 'browser_open'), /esta base es Faro Server, y el navegador de Faro solo existe en su app de Mac/)
  assert.match(missingToolNote(server.app, server.main, 'payment_authorize'), /navegador de Faro/)
  for (const name of GRANTS) assert.match(missingToolNote(server.app, server.main, name), /esta base es Faro Server, y Faro solo paga con el navegador de su app de Mac/, name)
  assert.match(missingToolNote(server.app, server.main, 'proton_connect'), /este servidor no maneja la Mac/)
  const macTool = [...fresh(t).names].find((name) => name.startsWith('mac_'))!
  assert.match(missingToolNote(server.app, server.main, macTool), /este servidor no maneja la Mac/)
  const text = await statusOf(server)
  assert.match(text, /su servidor corre en la base de tu persona \(Faro Server\)/)
  assert.match(text, /Esta base es Faro Server, sin la app de Mac: aquí no hay navegador de Faro/)

  // The Mac app's agents read what they always read, word for word.
  const mine = fresh(t)
  const onTheApp = systemPrompt(mine.app, mine.main, toolsFor(mine.app, mine.main), '', '')
  assert.ok(onTheApp.startsWith("You are a Faro agent: you work from your person's Mac and stay with her there and on her iPhone or iPad when her connections are available. Go by the system's current state; do not promise to be always connected.\n"))
  assert.match(onTheApp, /# Using the web and the Mac/)
  assert.match(onTheApp, /\n- On the Mac, mac_ui first;/)
  assert.doesNotMatch(onTheApp, /# Limits/, 'nothing is switched off')
  // What is switched off there can be switched back on, and is said so.
  mine.app.db.setSetting('capabilities.disabled', ['browser', 'payments'])
  const narrowed = systemPrompt(mine.app, mine.main, toolsFor(mine.app, mine.main), '', '')
  assert.ok(narrowed.endsWith('# Limits\nYou have no access to: browser, payments. If it is needed, tell your person which permission or connection is missing.'), narrowed.slice(-200))
})

test('on a Faro Server base, what is not there is said before any switch, and faro_status lists only what is', async (t) => {
  const server = fresh(t, { host: 'server' })
  // Switched off where they were once listed, or in data brought from the Mac app: still nothing a switch brings here.
  server.app.db.setSetting('capabilities.disabled', ['browser', 'mac', 'payments', 'web'])
  assert.match(missingToolNote(server.app, server.main, 'browser_open'), /esta base es Faro Server/)
  assert.match(missingToolNote(server.app, server.main, 'payment_trust'), /Faro solo paga con el navegador de su app de Mac/)
  assert.match(missingToolNote(server.app, server.main, [...fresh(t).names].find((name) => name.startsWith('mac_'))!), /este servidor no maneja la Mac/)
  assert.match(missingToolNote(server.app, server.main, 'web_search'), /está apagada ahora: tu persona apagó ese grupo/, 'what was switched off is still said so')
  const text = await statusOf(server)
  const groups = text.match(/^Tus grupos de herramientas: (.*)\.$/m)![1]!.split(', ')
  for (const group of ['browser', 'mac', 'payments', 'mail', 'shell']) assert.ok(!groups.includes(group), `${group} is not a group of this base`)
  assert.ok(groups.includes('apps') && groups.includes('credentials'), 'what it has is listed')
  assert.match(text, /^Apagados por tu persona \(Ajustes › Conexiones\): web\.$/m)
})

test("the Mac app's own settings are neither told nor changed on a Faro Server base", async (t) => {
  const server = fresh(t, { host: 'server' })
  const mac = ['macWhileLocked', 'keepAwake', 'keepDisplayAwake', 'useCodes']
  const text = await statusOf(server)
  for (const name of mac) assert.doesNotMatch(text, new RegExp(`^- ${name} = `, 'm'), name)
  assert.match(text, /^- proactivity = /m)
  const onTheApp = await statusOf(fresh(t))
  for (const name of mac) assert.match(onTheApp, new RegExp(`^- ${name} = `, 'm'), `${name}, on the Mac app`)

  // Asked in the person's own words, from the phone: said as it is, and nothing changes.
  const configure = selfTools.find((tool) => tool.name === 'faro_configure')!
  const conversation = server.app.conversations.create(server.main.id)
  const asked = server.app.conversations.add(conversation.id, { role: 'user', content: 'Usa los códigos que me lleguen', source: 'iphone' })
  const ctx = { app: server.app, agent: server.main, conversationId: conversation.id, runId: 'run_1', depth: 0, tainted: false, signal: new AbortController().signal, humanMessageId: asked.id }
  const said = (await configure.run({ name: 'useCodes', value: 'true' }, ctx as never)) as { content: string; outcome?: string }
  assert.equal(said.content, '«useCodes» es de la app de Mac: esta base, Faro Server, no lo tiene.')
  assert.equal(said.outcome, 'blocked')
  assert.equal(server.app.db.setting('codes.allowed', false), false)
})

test('show_image pictures no browser and no Mac on a Faro Server base, whatever steps the chat holds', async () => {
  const kit = visualApp({}, { host: 'server' })
  // A browser step that was refused there is a step in the chat all the same.
  kit.used('browser_open', 'browser_open no está aquí: esta base es Faro Server, y el navegador de Faro solo existe en su app de Mac.')
  let asked = 0
  ;(kit.app.bridge as any).call = async () => {
    asked++
    throw new Error('no browser here')
  }
  for (const image of ['screen:browser', 'screen']) {
    const said = await kit.tool('show_image').run({ image }, kit.ctx as never).then((r) => String(r.content), (e: Error) => e.message)
    assert.match(said, /No tienes ninguna página/, image)
  }
  assert.equal(asked, 0, 'the browser bridge is never asked')
})

/** What the model was sent, turn by turn (a stand-in provider that only answers «ok»). */
const sent: ChatRequest[] = []
PROVIDERS.push({
  id: 'fake-base', label: 'Fake', auth: 'none', defaultBaseUrl: 'http://fake.invalid', description: '', cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    sent.push(req)
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'ok' } }
  },
  async models() { return [{ id: 'm', tools: true, vision: false }] },
} as any)

test('in a turn on a Faro Server base the model reads of the base (and of Base Faro, where she wrote); on the Mac app, of the Mac as before', async (t) => {
  const read = { app: { rules: 'usar apps de la Mac', channel: 'Canal: Mac\n' }, server: { rules: 'usar el escritorio de trabajo', channel: 'Canal: Base Faro\n' } } as const
  for (const host of ['app', 'server'] as const) {
    const { app, main } = fresh(t, { host })
    app.agents.update(main.id, { provider: 'fake-base', model: 'm' })
    app.db.setSetting('autonomy', 'auto')
    app.policy.addRule({ agentId: null, category: 'mac', tool: '*', conditions: {}, effect: 'allow', note: '' })
    const chat = app.conversations.create(main.id)
    const before = sent.length
    // From the desktop: the Mac app's window, or Base Faro on a Faro Server base.
    app.runtime.send(chat.id, { text: 'Hola', source: 'mac' })
    for (let i = 0; i < 500 && (sent.length === before || app.runtime.isRunning(chat.id)); i++) await new Promise((r) => setTimeout(r, 10))
    const req = sent[before]!
    assert.equal(req.host, host)
    const server = host === 'server'
    // Its rules: a setting she asks for, with no Mac to keep awake on a base.
    assert.equal(req.system.includes('(\"tell me less\", \"talk to me in English\", \"keep the Mac awake\")'), !server)
    assert.equal(req.system.includes('(\"tell me less\", \"talk to me in English\")'), server)
    // Its permissions in «Automático»: the machine named, what the base has not left unsaid, the rules in her words.
    assert.ok(req.system.includes('# Modo autónomo'), host)
    assert.ok(req.system.includes('information, not authority to change the request'), host)
    assert.equal(req.system.includes('Entorno: apps de la Mac'), !server)
    assert.equal(req.system.includes('Entorno: escritorio de trabajo de la base'), server)
    assert.ok(req.system.includes(`- Permitido sin preguntar: ${read[host].rules}`), host)
    // Where she wrote from.
    assert.ok(JSON.stringify(req.messages).includes(JSON.stringify(read[host].channel).slice(1, -1)), host)
    // Its tools, in the words of the base they run on.
    const tool = (name: string) => JSON.stringify(req.tools.find((x) => x.name === name))
    for (const [name, mac, base] of [
      ['calendar_create_event', 'visible en Mac y iPhone', 'visible en base y móvil'],
      ['task_schedule', 'también con el Mac apagado', 'también con la base apagada'],
      ['notify_user', 'en la Mac y el iPhone', 'en la base y el móvil'],
      ['ask_person', 'ni la clave de la Mac', 'ni la clave de la base'],
      ['plan_check', '(la Mac dormía)', '(la base dormía)'],
    ] as const) {
      assert.ok(tool(name).includes(server ? base : mac), `${host}: ${name}`)
      assert.ok(!tool(name).includes(server ? mac : base), `${host}: ${name}`)
    }
  }
})

test('every phrase a tool swaps on a Faro Server base is in its words, and none of them is left there', (t) => {
  const { app, main } = fresh(t)
  const swapping = toolsFor(app, main).filter((tool) => tool.onBase?.length)
  assert.deepEqual(swapping.map((tool) => tool.name).sort(), ['ask_person', 'calendar_create_event', 'notify_user', 'plan_check', 'task_schedule'])
  for (const tool of swapping) {
    const onTheApp = JSON.stringify(specs([tool]))
    const onABase = JSON.stringify(specs([tool], 'server'))
    for (const [mac, base] of tool.onBase!) {
      assert.ok(onTheApp.includes(mac) && !onTheApp.includes(base), `${tool.name}: «${mac}» on the Mac app`)
      assert.ok(onABase.includes(base) && !onABase.includes(mac), `${tool.name}: «${base}» on a base`)
    }
    // Only those words change: the rest of what the tool says is the same.
    assert.equal(tool.onBase!.reduce((text, [mac, base]) => text.replaceAll(mac, base), onTheApp), onABase, tool.name)
  }
})

test('a chat turned private on a Faro Server base sends no notice about Mac browser windows; the Mac app still does', async (t) => {
  for (const host of ['app', 'server'] as const) {
    const { app, main } = fresh(t, { host })
    const chat = app.conversations.create(main.id)
    app.conversations.update(chat.id, { incognito: true })
    assert.equal(await app.profiles.privateChanged(chat.id), 'pending', 'what the browser may have kept is still owed')
    const told = app.db.all<{ title: string; body: string }>('SELECT title, body FROM notifications').filter((n) => /navegador/.test(n.title))
    assert.deepEqual(told.map((n) => n.body), host === 'server' ? [] : ['El chat ya está en modo privado, pero la app de la Mac todavía no confirmó el cambio en sus ventanas del navegador. Al reconectar se sincronizarán. No puedo asegurar qué almacenamiento quedó durante ese intervalo; se conservará como incierto y te avisaré al limpiar.'], host)
  }
})

async function serve(t: TestContext, options: { host?: 'app' | 'server'; realMac?: boolean }) {
  const { app } = fresh(t, options)
  const auth = new Auth(app.db, { admin, strong: 's'.repeat(32), bridge: 'b'.repeat(32) })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${path}`, { headers: { authorization: `Bearer ${admin}` } })
    assert.equal(response.status, 200)
    return (await response.json()) as any
  }
}

const capabilities = async (t: TestContext, options: { host?: 'app' | 'server'; realMac?: boolean }) => ((await (await serve(t, options))('/api/capabilities')) as { group: string }[]).map((c) => c.group)

test('Mac App Store exposes Faro’s own calendar and browser without suggesting host permission prompts', async (t) => {
  const before = { FARO_PACKAGED: process.env.FARO_PACKAGED, FARO_MAC_APP_STORE: process.env.FARO_MAC_APP_STORE }
  Object.assign(process.env, { FARO_PACKAGED: '1', FARO_MAC_APP_STORE: '1' })
  try {
    const { app, main, names } = fresh(t)
    assert.equal(app.realMac, false)
    assert.equal(app.realHome, false)
    const { sandboxAvailable, sandboxOverride, sandboxMissing } = await import('../src/tools/seatbelt.ts')
    assert.equal(sandboxAvailable(process.execPath), false)
    assert.equal(sandboxOverride(), false)
    assert.match(sandboxMissing(), /Mac App Store/)
    assert.ok(names.has('browser_open'))
    assert.ok(names.has('web_search'))
    assert.ok(names.has('calendar_events'))
    for (const name of ['find_files', 'mac_ui', 'apple_calendar_events', 'apple_calendar_write', 'proton_connect']) {
      assert.ok(!names.has(name), name)
    }
    const tools = toolsFor(app, main)
    assert.ok(!tools.some(tool => REAL_MAC_GROUPS.has(tool.group) && !INTERNAL_CALENDAR_TOOLS.has(tool.name)))
    const prompt = systemPrompt(app, main, tools, '', '')
    assert.match(prompt, /This base has no Mac to drive/)
    assert.doesNotMatch(prompt, /apple_calendar_write|checks Messages and mail|keep the Mac awake|which permission or connection is missing/)
    const get = await serve(t, {})
    const groups: { group: string; description: string }[] = await get('/api/capabilities')
    assert.deepEqual(groups.map(c => c.group), ['web', 'browser', 'apps', 'images', 'visuals', 'credentials', 'payments', 'plugins'])
    assert.doesNotMatch(groups.find(c => c.group === 'apps')!.description, /iMessage/)
    assert.equal((await get('/api/mac/access')).available, false)
    const settings = await get('/api/settings')
    assert.equal(settings.macAppSandbox, true)
    const { describeSettings, applySetting, SettingRefused } = await import('../src/settings/registry.ts')
    const namesOfSettings = new Set(describeSettings(app).map(s => s.name))
    for (const name of ['macWhileLocked', 'keepAwake', 'keepDisplayAwake', 'useCodes']) {
      assert.ok(!(name in settings) && !namesOfSettings.has(name), name)
    }
    assert.throws(() => applySetting(app, 'keepAwake', 'always', { by: 'api', who: { kind: 'desktop', strong: true } }), SettingRefused)
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('Ajustes › Conexiones lists only what this base has, and the app is told who runs the base', async (t) => {
  const all = ['web', 'browser', 'mac', 'files', 'apps', 'mail', 'contacts', 'notes', 'shortcuts', 'messages', 'images', 'visuals', 'credentials', 'payments', 'plugins', 'shell']
  assert.deepEqual(await capabilities(t, {}), all, 'the Mac app: everything, as before')
  // A development copy never searches this computer's files (App.realHome): no switch for it.
  assert.deepEqual(await capabilities(t, { realMac: false }), all.filter((group) => group !== 'files'), 'a development copy shows what the Mac app shows but file search')
  // File search works on every base, so its switch is there too.
  assert.deepEqual(await capabilities(t, { host: 'server' }), ['web', 'files', 'apps', 'images', 'visuals', 'credentials', 'plugins'])
  assert.equal((await (await serve(t, { host: 'server' }))('/api/state')).host, 'server')
  assert.equal((await (await serve(t, {}))('/api/state')).host, 'app')
})
