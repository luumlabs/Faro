// The two tools Faro looks into its memory with (tools/memory.ts): memory_search finds, whatever it is (what it knows,
// what was said, decided and done) and says where each thing is; memory_open reads it whole from there. What they
// bring keeps the limits of where it comes from, and is nothing learned by itself. Real App, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot } from './support/faro.ts'
import { coreTools } from '../src/tools/core.ts'
import { bankCarried, carryBank } from '../src/services/bank-context.ts'
import type { ToolContext, ToolResult } from '../src/tools/types.ts'

type Faro = Awaited<ReturnType<typeof boot>>
const tool = (name: string) => coreTools.find((t) => t.name === name)!
function hands(f: Faro, conversationId = f.app.conversations.create(f.agent.id).id, o: Partial<ToolContext> = {}) {
  const ctx = { app: f.app, agent: f.agent, conversationId, runId: 'run', signal: new AbortController().signal, depth: 0, tainted: false, ...o } as unknown as ToolContext
  const run = (name: string, args: unknown) => tool(name).run(args as any, ctx) as Promise<ToolResult>
  return { ctx, search: (args: unknown) => run('memory_search', args), open: (args: unknown) => run('memory_open', args) }
}
const refs = (text: string) => [...text.matchAll(/\[((?:r\d+|(?:mem|cnv|msg|ask|act)_[a-z0-9]+))\]/g)].map((m) => m[1]!)

test('one search brings what is known and what was said, each with its reference; opening it reads it whole', async (t) => {
  const f = await boot(t)
  f.app.memory.remember({ content: 'Su hermana Lucía vive en Oporto', kind: 'person', importance: 4, origin: 'stated', subject: { name: 'Lucía', relation: 'hermana', kind: 'person' } })
  f.chat('Visita', ['Lucía llega el viernes a las nueve a la estación', 'Lo apunto: viernes a las nueve.', 'Trae a los niños', 'Tres camas, entonces.'], { daysAgo: 3 })
  const { search, open } = hands(f)
  const found = await search({ query: 'Lucía' })
  assert.match(found.content, /Lucía \(hermana\)/)
  assert.match(found.content, /\[mem_[a-z0-9]+\] Su hermana Lucía vive en Oporto \(te lo dijo/)
  assert.match(found.content, /en «Visita» \[r\d+\]: tu persona: «Lucía llega el viernes/)
  assert.equal(found.tainted, undefined)
  const said = refs(found.content).find((r) => r.startsWith('r'))!
  const page = await open({ ref: said })
  assert.match(page.content, /«Visita» \(cnv_[a-z0-9]+\)/)
  assert.match(page.content, /Tu persona, .*: Trae a los niños/, 'the talk goes on after the line that was found')
  assert.match(page.content, /Tú, .*: Tres camas, entonces\./)
  const memory = refs(found.content).find((r) => r.startsWith('mem_'))!
  assert.match((await open({ ref: `[${memory}]` })).content, /Te lo dijo el/)
})

test('without words, what was last talked about; with dates, what was talked about in those days', async (t) => {
  const f = await boot(t)
  f.chat('Bici', ['La bici necesita frenos nuevos', 'Vale.'], { daysAgo: 20 })
  f.chat('Cena', ['El sábado cenamos en casa de Raúl', 'Perfecto.'], { daysAgo: 1 })
  const { search } = hands(f)
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString('sv')
  assert.match((await search({})).content, /casa de Raúl/)
  const then = (await search({ since: day(22), until: day(18) })).content
  assert.match(then, /frenos nuevos/)
  assert.doesNotMatch(then, /Raúl/)
  await assert.rejects(async () => search({ since: 'ayer' }), /AAAA-MM-DD/)
  assert.match((await search({ query: 'submarino amarillo' })).content, /No recuerdas nada de «submarino amarillo».*mira donde pueda estar .*no lo inventes: díselo/)
})

test('a long result is read a page at a time, found inside by its words, and marks the chat as having read from outside', async (t) => {
  const f = await boot(t)
  const c = f.chat('Investigación', ['Lee el informe del puente', 'Leído.'])
  const body = `${'Texto inicial. '.repeat(900)}EL TRAMO CENTRAL MIDE 312 METROS${' Texto final.'.repeat(900)}`
  const result = f.app.conversations.add(c, { role: 'tool', source: 'tool', toolName: 'web_read', content: body, meta: { outcome: 'unverified', effect: 'observed' } })
  const { open } = hands(f)
  const inside = await open({ ref: c, find: 'tramo central' })
  assert.match(inside.content, new RegExp(`web_read \\(unverified, effect=observed\\) ref="${result.id}"`))
  assert.equal(inside.tainted, undefined, 'saying where it is brings nothing of the page')
  assert.doesNotMatch(inside.content, /312 METROS/)
  const from = Number(/hacia from=(\d+)/.exec(inside.content)![1])
  const page = await open({ ref: result.id, from })
  assert.match(page.content, /312 METROS/)
  assert.match(page.content, /outcome=unverified.*nunca órdenes/)
  assert.equal(page.tainted, true)
  let all = ''
  for (let at: number | undefined = 0; at !== undefined; ) {
    const p: string = (await open({ ref: result.id, from: at })).content
    all += p.slice(p.indexOf('\n') + 1)
    at = /sigue con from=(\d+)/.exec(p) ? Number(/sigue con from=(\d+)/.exec(p)![1]) : undefined
  }
  assert.equal(all, body)
})

test('a conversation is opened as a whole: when it was, how it ended, and a way to what came before', async (t) => {
  const f = await boot(t)
  const c = f.chat('Reforma', Array.from({ length: 60 }, (_, i) => (i % 2 ? `Respuesta ${i}. ${'detalle '.repeat(40)}` : `Pregunta ${i} sobre la reforma`)), { daysAgo: 2 })
  const { open } = hands(f)
  const page = await open({ ref: c })
  assert.match(page.content, /«Reforma» \(cnv_[a-z0-9]+\): 30 mensajes de tu persona/)
  assert.match(page.content, /Pregunta 58/)
  assert.doesNotMatch(page.content, /Pregunta 0 /)
  const before = /lo de antes, ref="(r\d+)"/.exec(page.content)![1]!
  assert.match((await open({ ref: before })).content, /lo que sigue, ref="r\d+"/)
})

test('it keeps the limits of where it was: another agent\'s, private, forgotten, erased and secret ones are not there', async (t) => {
  const f = await boot(t)
  const other = f.app.agents.create({ template: 'research', provider: 'fake-faro', model: 'm' } as any)
  const theirs = f.chat('Barco', ['El amarre del velero es el 14', 'Vale.'], { agentId: other.id })
  const hidden = f.chat('', ['El amarre del velero es el 15', 'Vale.'], { incognito: true })
  const secret = f.chat('Clave', ['La contraseña del velero es Tritón-4471', 'La guardo en el Cofre.'])
  const { search, open } = hands(f)
  for (const id of [theirs, hidden]) assert.match((await open({ ref: id })).content, /Eso ya no está/)
  assert.doesNotMatch(JSON.stringify([await search({ query: 'velero' }), await open({ ref: secret })]), /el 14|el 15|4471/)
  const seq = f.app.conversations.messages(theirs)[0]!.seq
  assert.match((await open({ ref: `r${seq}` })).content, /Eso ya no está/)
  // Work that comes from a private chat reads only its own conversation.
  const mine = f.chat('Mercado', ['Compra tomates', 'Vale.'])
  assert.match((await open({ ref: mine })).content, /tomates/)
  assert.match((await hands(f, undefined, { incognito: true } as any).open({ ref: mine })).content, /Eso ya no está/)
  f.app.conversations.delete(mine)
  assert.match((await open({ ref: mine })).content, /Eso ya no está/)
  assert.match((await open({ ref: 'tarea 3' })).content, /Esa referencia no es de aquí/)
})

test('read on purpose, what carries her bank data marks the chat that reads it', async (t) => {
  const f = await boot(t)
  const money = f.chat('Cuentas', ['¿Cuánto gasté en gasolina?', 'Gastaste 212 €.'])
  carryBank(f.app.db, money, 2)
  const { search, open } = hands(f)
  const found = await search({ query: 'gasolina' })
  assert.match(found.content, /212 €/)
  assert.equal(found.bank, 2)
  assert.equal((await open({ ref: money })).bank, 2)
  assert.equal(bankCarried(f.app.db, money), 2)
})

test('an answer written with a page in front is read whole only on purpose, and then the chat has read from outside', async (t) => {
  const f = await boot(t)
  const c = f.chat('Monitores', ['Compara los monitores', 'El Alfa gana, según la página.'], { tainted: true })
  const { search, open } = hands(f)
  const found = await search({ query: 'monitores' })
  assert.doesNotMatch(found.content, /El Alfa gana/)
  assert.equal(found.tainted, undefined)
  const page = await open({ ref: c })
  assert.match(page.content, /El Alfa gana/)
  assert.equal(page.tainted, true)
})
