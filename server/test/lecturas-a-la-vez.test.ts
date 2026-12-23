import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { boot, model, sent, turns } from './support/faro.ts'
import { until } from './support/wait.ts'
import type { ToolContext } from '../src/tools/types.ts'

/*
 * Pages and searches that one reply asks for one after another go out at once, and their results are kept in the order
 * they were asked in. Everything else waits for what comes before it.
 */

const { toolsFor } = await import('../src/tools/registry.ts')
const { webTools } = await import('../src/tools/web.ts')

const address = (what: string) => `https://ejemplo.test/${what}`
const page = (what: string) => ({ name: 'web_fetch', args: { url: address(what) } })
const search = (what: string) => ({ name: 'web_search', args: { query: what } })
const memory = (what: string) => ({ name: 'memory_search', args: { query: what } })

const shortly = (_what: string, signal?: AbortSignal): Promise<void> => sleep(20, undefined, { signal })

/** What each read does goes to `log` as it happens: «+a» when it starts, «-a» when it ends. `takes`: what it waits for. */
async function setup(t: TestContext, takes = shortly) {
  const f = await boot(t)
  const log: string[] = []
  const reads = async (what: string, signal: AbortSignal, after = '') => {
    log.push(`+${what}${after}`)
    await takes(what, signal)
    log.push(`-${what}`)
    return `Leído ${what}`
  }
  for (const tool of webTools)
    t.mock.method(tool, 'run', async (args: any, ctx: ToolContext) => ({ content: await reads(args.query ?? args.url.split('/').at(-1), ctx.signal), tainted: true }))
  t.mock.method(toolsFor(f.app, f.agent).find((x) => x.name === 'memory_search')!, 'run', async (args: any, ctx: ToolContext) => ({ content: await reads(args.query, ctx.signal, ctx.tainted ? ' tras leer de fuera' : '') }))
  return {
    ...f,
    log,
    /** Faro answers her words with those calls, and once it has read them, with a sentence. */
    asks(text: string, ...calls: { name: string; args: object }[]) {
      model.reply = (req) => (req.messages.at(-1)?.role === 'tool' ? 'Ya está.' : { calls })
      const c = f.app.conversations.create(f.agent.id)
      f.app.runtime.send(c.id, { text, source: 'mac' })
      return c.id
    },
    results: (id: string) => f.app.conversations.messages(id, { includeHidden: true }).filter((m) => m.role === 'tool').map((m) => /Leído \S+/.exec(m.content)?.[0] ?? m.content),
  }
}

test('pages and searches of one reply go out at once, and are read in the order they were asked in', async (t) => {
  const ends = new Map(['dos', 'cuatro', 'tres', 'uno'].map((what) => [what, Promise.withResolvers<void>()]))
  const f = await setup(t, (what) => ends.get(what)!.promise)
  const id = f.asks('Mira esto', page('uno'), search('dos'), search('tres'), page('cuatro'))
  await until(() => f.log.length === 4)
  assert.deepEqual(f.log, ['+uno', '+dos', '+tres', '+cuatro'])
  let ended = 0
  for (const end of ends.values()) {
    end.resolve()
    ended++
    await until(() => f.app.conversations.get(id).taskProgress?.steps === ended)
    if (ended < 4) assert.match(f.app.conversations.get(id).taskProgress?.currentStep ?? '', /uno|tres|cuatro/, 'what it is doing says one that is still under way')
  }
  await f.idle()
  assert.deepEqual(f.results(id), ['Leído uno', 'Leído dos', 'Leído tres', 'Leído cuatro'])
  assert.match(sent(turns()[1]), /Leído uno[^]*Leído dos[^]*Leído tres[^]*Leído cuatro/)
  assert.equal(f.app.conversations.get(id).tainted, true)
})

test('only reads outside go together: what comes between two of them waits for the first, and the second for it', async (t) => {
  const f = await setup(t)
  const id = f.asks(`Mira ${address('luego')} y ${address('ultima')}`, page('antes'), memory('recuerdo'), page('luego'), page('ultima'))
  await f.idle()
  assert.deepEqual(f.log, ['+antes', '-antes', '+recuerdo tras leer de fuera', '-recuerdo', '+luego', '+ultima', '-luego', '-ultima'])
  assert.deepEqual(f.results(id), ['Leído antes', 'Leído recuerdo', 'Leído luego', 'Leído ultima'])
})

test('six searches in one reply: four at once, then the rest, and none is lost', async (t) => {
  const f = await setup(t)
  const all = ['a', 'b', 'c', 'd', 'e', 'f']
  const id = f.asks('Busca', ...all.map(search))
  await f.idle()
  assert.deepEqual([f.log.slice(0, 4), f.log.slice(8, 10)], [['+a', '+b', '+c', '+d'], ['+e', '+f']])
  assert.deepEqual(f.results(id), all.map((x) => `Leído ${x}`))
})

test('«Detener» with several under way stops them all: what was read stays, and each of the others has its line', async (t) => {
  const f = await setup(t, (what, signal) => (what === 'uno' ? shortly(what) : sleep(60_000, undefined, { signal })))
  const id = f.asks('Mira esto', page('uno'), page('dos'), search('tres'))
  await until(() => f.log.includes('-uno'))
  f.app.runtime.stop(id)
  await f.idle()
  assert.deepEqual([f.results(id).length, f.results(id)[0]], [3, 'Leído uno'])
  assert.deepEqual(f.log, ['+uno', '+dos', '+tres', '-uno'])
  assert.equal(turns().length, 1, 'and nothing goes on after it')
})
