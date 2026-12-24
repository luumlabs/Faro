// Reddit with her account, from the chat (tools/web.ts): when she is asked, what her answer does, and who else learns of
// it. Real App, a browser and pages of the test's own, invented data.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, after, test, type TestContext } from 'node:test'
import { boot, model, sent, turns, type Reply } from './support/faro.ts'
import { articleHtml, publicWeb, type Said } from './support/public-web.ts'
import { publicIndex } from './support/public-index.ts'
import { browserOf, drawnSearch, drawnThread } from './support/reddit.ts'
import type { AsideAnswer } from '../src/tools/aside.ts'
import type { Principal } from '../src/api/auth.ts'

const { answerAsk, listAsks } = await import('../src/services/attention.ts')
const { readSettings } = await import('../src/settings/registry.ts')
const { setLanguage } = await import('../src/i18n/index.ts')
const { visits } = await import('../src/tools/reddit-session.ts')
const { checkSearchPause } = await import('../src/tools/search-budget.ts')
const { invited, webTools } = await import('../src/tools/web.ts')

type Faro = Awaited<ReturnType<typeof boot>>
const REDDIT = 'https://www.reddit.com'
const MAC: Principal = { kind: 'desktop', strong: false }
const guide = 'https://observatorio.example/vega'
const said: Said[] = [{ id: 'c1aa', by: 'azul', text: 'La batería del Vega me dura nueve noches.', votes: 180 }, { id: 'c2bb', by: 'roja', text: 'La mía dura cuatro noches con frío.', votes: 41 }]
const LOOK = { name: 'web_search', args: { query: 'batería del telescopio Vega' } }
const ABOUT = { name: 'web_search', args: { query: 'batería del Vega', source: 'reddit' } }

const rested = () => { for (const origin of [REDDIT, 'https://arctic-shift.photon-reddit.com']) checkSearchPause(origin, Number.MAX_SAFE_INTEGER); Object.assign(visits, { at: [], signedIn: undefined }); invited.at = 0 }
beforeEach(() => { setLanguage('es'); rested() })
afterEach(rested)
after(() => void setLanguage('auto'))

/** Faro with its browser, where she has signed in to Reddit or not, and a web with one good page and no thread. */
async function faro(t: TestContext, { signedIn = true, connected = true, opens = (url: string): string | AsideAnswer | Promise<string> => url.includes('/search/') ? drawnSearch([{ post: 'abc123', title: 'Vega en el balcón' }]) : drawnThread('abc123', said) } = {}) {
  const f = await boot(t)
  const browser = browserOf(url => opens(url), { signedIn, connected })
  Object.defineProperty(f.app.bridge, 'connected', { get: () => browser.seat.connected, configurable: true })
  f.app.bridge.call = browser.bridge.call as typeof f.app.bridge.call
  const index = publicIndex(t, ({ channel }) => channel === 'web' ? [{ url: guide, title: 'Guía del Vega', text: 'La batería' }] : [])
  publicWeb(t, call => call.url === guide ? { body: articleHtml('Guía del Vega', 'La batería del telescopio Vega dura ocho horas y se carga en una tarde. '.repeat(6)) } : undefined)
  return { ...f, browser, opened: () => browser.opened(), indexes: () => index.mock.calls.map(call => call.arguments[0].channel) }
}

/** She writes; Faro uses these tools one after another and then answers. What each of them gave it comes back. */
async function says(f: Faro, chat: string, text: string, calls: { name: string; args?: unknown }[] = [LOOK], source: 'mac' | 'iphone' = 'mac') {
  let step = 0
  model.calls.length = 0
  model.reply = (r): Reply => r.tools.length && step < calls.length ? { calls: [calls[step++]!] } : 'Dura unas ocho horas.'
  f.app.runtime.send(chat, { text, source })
  await f.idle()
  return (turns().at(-1)?.messages ?? []).filter(m => m.role === 'tool').map(m => String(m.content))
}
const questions = (f: Faro) => listAsks(f.app.db, 'open').filter(ask => ask.options.some(option => option.set?.name === 'readsReddit'))

test('a search that finds Reddit closed asks her once, and goes on without it', async t => {
  const f = await faro(t)
  const chat = f.chat('Telescopio', ['Hola', 'Hola.'])
  const [found] = await says(f, chat, '¿Cuánto dura la batería del Vega?')
  const [ask] = questions(f)
  assert.equal(ask!.question, '¿Leo Reddit con tu cuenta cuando busco algo?')
  assert.match(ask!.why, /sin votar ni escribir nada\. Reddit verá esas búsquedas como tuyas, y sus normas limitan la lectura automática\.$/)
  assert.deepEqual([ask!.conversationId, ask!.options.map(option => option.label)], [chat, ['Sí', 'No']])
  // The model has the web's part, and knows that it is not to ask her itself.
  assert.match(found!, /Reddit: los buscadores no conocen ningún hilo sobre esto\. Ya le pregunté yo si lo leo con su cuenta[\s\S]*# Guía del Vega/)
  assert.equal(f.app.conversations.messages(chat).at(-1)!.content, 'Dura unas ocho horas.')
  assert.deepEqual(f.opened(), [])

  await says(f, chat, '¿Y en invierno?')
  await says(f, f.chat('Otra cosa', ['Hola', 'Hola.']), '¿Cuánto dura la batería del Vega?')
  assert.equal(listAsks(f.app.db).filter(one => one.options.some(option => option.set?.name === 'readsReddit')).length, 1)
})

test('with her yes it goes back to what it was looking for, and Reddit is read with her account', async t => {
  const f = await faro(t)
  const chat = f.chat('Telescopio', ['Hola', 'Hola.'])
  await says(f, chat, '¿Cuánto dura la batería del Vega?')
  let step = 0
  model.calls.length = 0
  model.reply = (r): Reply => r.tools.length && !step++ ? { calls: [LOOK] } : 'En Reddit dicen que nueve noches.'
  answerAsk(f.app, questions(f)[0]!.id, { option: questions(f)[0]!.options[0]!.id }, new Date(), MAC)
  await f.idle()
  assert.equal(readSettings(f.app).readsReddit, true)
  assert.match(sent(turns()[0]), /Ya está cambiado: «readsReddit» es true[\s\S]*Busca otra vez en Reddit lo que mirabas/)
  assert.deepEqual(f.opened().map(url => new URL(url).pathname), ['/search/', '/r/telescopes/comments/abc123/'])
  const [found] = turns().at(-1)!.messages.filter(m => m.role === 'tool').slice(-1).map(m => String(m.content))
  assert.match(found!, /Reddit: hilos encontrados 1, leídos 1, con 2 comentarios\./)
  assert.match(found!, /# Vega en el balcón\n\S+\nHilo de r\/telescopes, 2 comentarios · [\s\S]*u\/azul · 180 votos[\s\S]*nueve noches/)
  // Nobody else is asked for its threads, and every page is opened in the session of the agent's own browser.
  assert.equal(f.indexes().filter(channel => channel === 'reddit').length, 1)
  assert.ok(f.browser.asked.filter(one => one.op === 'aside').every(one => one.agentId === f.agent.id && one.signedIn.includes('reddit_session')))
  assert.equal(questions(f).length, 0)
})

test('without her session, her yes brings her the sign-in page, and Reddit is read once she gives it back', async t => {
  const f = await faro(t, { signedIn: false })
  const chat = f.chat('Telescopio', ['Hola', 'Hola.'])
  // What she wrote does not name the site: her yes does.
  await says(f, chat, 'Mira en los foros cuánto dura la batería del Vega', [ABOUT])
  t.mock.method(f.app.bridge, 'waitForHandback', async () => { f.browser.seat.signedIn = true; return 'returned' })
  // Even if it looks once more before that: what it found with Reddit closed is not kept for later.
  const steps = [ABOUT, { name: 'browser_open', args: { url: REDDIT + '/login' } }, { name: 'browser_handoff', args: { reason: 'Entra en Reddit', motivo: 'persona' } }, ABOUT]
  let next = 0
  model.calls.length = 0
  model.reply = (r): Reply => r.tools.length && next < steps.length ? { calls: [steps[next++]!] } : 'En Reddit dicen que nueve noches.'
  answerAsk(f.app, questions(f)[0]!.id, { option: questions(f)[0]!.options[0]!.id }, new Date(), MAC)
  await f.idle()
  assert.match(sent(turns()[0]), /En tu navegador no hay sesión de Reddit: ábrele https:\/\/www\.reddit\.com\/login \(browser_open\) y pásale el control/)
  const [opened, given, found] = turns().at(-1)!.messages.filter(m => m.role === 'tool').slice(-3).map(m => String(m.content))
  assert.match(opened!, /^Ahora en: Reddit — https:\/\/www\.reddit\.com\/login/)
  // A page that asks for a password, after reading what others wrote: hers to open, because she said so.
  assert.match(given!, /^Tu persona te devolvió el control del navegador/)
  // She gave it back and the page was read: nothing of it is left for somebody to confirm.
  const step = f.app.conversations.messages(chat).find(m => m.toolName === 'browser_handoff')!
  assert.deepEqual([step.meta?.outcome, step.meta?.effect], ['unverified', 'none'])
  assert.match(found!, /Reddit: hilos encontrados 1, leídos 1, con 2 comentarios\./)
})

test('with her yes and no session, how she signs in is told once a day, and never to Faro’s own work', async t => {
  const f = await faro(t, { signedIn: false })
  f.app.db.setSetting('web.redditSession', true)
  const chat = f.chat('Telescopio', ['Hola', 'Hola.'])
  const search = webTools.find(tool => tool.name === 'web_search')!
  const ctx = { app: f.app, agent: f.agent, conversationId: chat, runId: 'run', tainted: false, signal: new AbortController().signal, depth: 0, background: true, alone: 'look' } as any
  const alone = await search.run(ABOUT.args as any, { ...ctx, action: await search.describe(ABOUT.args as any, ctx) })
  assert.equal(alone.redditNote, 'Reddit: ahora no se pudieron buscar sus hilos. En el navegador de Faro no hay sesión de Reddit.')
  const [first] = await says(f, chat, '¿Cuánto dura la batería del Vega?')
  assert.match(first!, /no hay sesión de Reddit\. Si quiere entrar, ábrele https:\/\/www\.reddit\.com\/login/)
  assert.match((await says(f, chat, '¿Y en invierno?')).at(-1)!, /no hay sesión de Reddit\.\n/)
  // Nothing was opened, so nothing counts among the pages of the hour.
  assert.deepEqual([questions(f).length, visits.at], [0, []])
})

test('her yes does not reach a chat that leaves no trace, nor what she searches in private', async t => {
  for (const [name, kind, only] of [['no trace', { incognito: true }, false], ['private', undefined, true]] as const) await t.test(name, async t => {
    const f = await faro(t)
    f.app.db.setSetting('web.redditSession', true)
    f.app.db.setSetting('web.privateSearchOnly', only)
    const chat = f.chat('', ['Hola', 'Hola.'], kind)
    const thread = `${REDDIT}/r/telescopes/comments/abc123/vega/`
    const found = await says(f, chat, `Busca en Reddit la batería del Vega y lee ${thread}`, [ABOUT, { name: 'web_fetch', args: { url: thread } }])
    assert.equal(found.length, 2)
    assert.deepEqual([f.opened(), visits.at], [[], []])
  })
})

test('a no is the end of it: Reddit is not opened and nobody asks again', async t => {
  const f = await faro(t)
  const chat = f.chat('Telescopio', ['Hola', 'Hola.'])
  await says(f, chat, '¿Cuánto dura la batería del Vega?')
  model.reply = () => 'Vale, sin Reddit.'
  answerAsk(f.app, questions(f)[0]!.id, { option: questions(f)[0]!.options[1]!.id }, new Date(), MAC)
  await f.idle()
  // Even when the question itself is no longer kept.
  f.app.db.run('DELETE FROM asks')
  const found = (await says(f, chat, 'Busca en Reddit la batería del Vega')).at(-1)!
  assert.match(found, /Reddit: los buscadores no conocen ningún hilo sobre esto\.\n/)
  assert.doesNotMatch(found, /pregunté/)
  assert.deepEqual([questions(f).length, f.opened(), readSettings(f.app).readsReddit], [0, [], false])
})

test('she is asked only when it would help and where she is', async t => {
  for (const [name, { world, text = 'Mira la batería del Vega', calls = [LOOK], source, setup, kind, asked }] of Object.entries<{
    world?: Parameters<typeof faro>[1]; text?: string; calls?: { name: string; args?: unknown }[]; source?: 'iphone'; setup?: (f: Faro) => void; kind?: { incognito: true }; asked: number
  }>({
    'without her session, one fact looked up': { world: { signedIn: false }, asked: 0 },
    'without her session, a search in depth': { world: { signedIn: false }, calls: [{ name: 'web_search', args: { query: 'batería del Vega', also: ['autonomía del Vega'] } }], asked: 1 },
    'without her session, a search of Reddit': { world: { signedIn: false }, calls: [ABOUT], asked: 1 },
    'without her session, a thread of Reddit': { world: { signedIn: false }, text: `Lee ${REDDIT}/r/telescopes/comments/abc123/vega/`, calls: [{ name: 'web_fetch', args: { url: `${REDDIT}/r/telescopes/comments/abc123/vega/` } }], asked: 1 },
    'from her phone': { source: 'iphone', asked: 1 },
    'a base without a browser': { world: { connected: false }, calls: [ABOUT], asked: 0 },
    'private searches': { setup: f => f.app.db.setSetting('web.privateSearchOnly', true), calls: [ABOUT], asked: 0 },
    'a chat that leaves no trace': { kind: { incognito: true }, calls: [ABOUT], asked: 0 },
    'a search that leaves Reddit out': { calls: [{ name: 'web_search', args: { query: 'batería del Vega', source: 'web_only' } }], asked: 0 },
  })) await t.test(name, async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response('<html></html>'))
    const f = await faro(t, world)
    setup?.(f)
    const chat = f.chat('', ['Hola', 'Hola.'], kind)
    const [found] = await says(f, chat, text, calls, source)
    assert.ok(found)
    assert.equal(questions(f).length, asked)
    assert.deepEqual(f.opened(), [])
  })
})

test('Faro’s own work never asks her; with her yes it reads less, and only Reddit learns of it', async t => {
  const f = await faro(t)
  const chat = f.chat('Rutina', ['Hola', 'Hola.'])
  const search = webTools.find(tool => tool.name === 'web_search')!
  const alone = async () => {
    const ctx = { app: f.app, agent: f.agent, conversationId: chat, runId: 'run', tainted: false, signal: new AbortController().signal, depth: 0, background: true, alone: 'look' } as any
    const input = { query: 'batería del Vega', also: ['autonomía del Vega', 'pilas del Vega'] } as any
    const action = await search.describe(input, ctx)
    return { action, result: await search.run(input, { ...ctx, action }) }
  }
  await alone()
  assert.deepEqual([questions(f).length, f.opened()], [0, []])
  f.app.db.setSetting('web.redditSession', true)
  const { action, result } = await alone()
  assert.match(action.details.Sitio!, /^Web \+ Reddit con tu cuenta · /)
  assert.equal(f.opened().filter(url => url.includes('/search/')).length, 1)
  assert.equal(result.redditNote, 'Reddit: hilos encontrados 1, leídos 1, con 2 comentarios.')
})

test('switched off while it looks, nothing more of Reddit is opened', async t => {
  let f!: Awaited<ReturnType<typeof faro>>
  f = await faro(t, { opens: url => {
    f.app.db.setSetting('web.redditSession', false)
    return url.includes('/search/') ? drawnSearch([{ post: 'abc123', title: 'Vega en el balcón' }]) : drawnThread('abc123', said)
  } })
  f.app.db.setSetting('web.redditSession', true)
  const [found] = await says(f, f.chat('Telescopio', ['Hola', 'Hola.']), '¿Cuánto dura la batería del Vega?')
  assert.deepEqual(f.opened().map(url => new URL(url).pathname), ['/search/'])
  assert.doesNotMatch(found!, /nueve noches/)
})
