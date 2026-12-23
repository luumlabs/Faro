import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { shownOfResult } from '../../shared/tool-shown.ts'
import type { Message } from '../src/api/store.ts'
import { turnSources } from '../src/components/chat/steps.ts'
import { burstLine, rowLine, rowNote, rowWhy, stepRows, workSummary } from '../src/components/chat/work.ts'

/*
 * Only what the chat reads of a step's result leaves the base (shared/tool-shown.ts): over every tool the chat has
 * words for and every way a result begins and ends, what is drawn from what travels is what the whole text would draw.
 */

const at = new Date(Date.UTC(2026, 11, 22, 10)).toISOString()
const row = (over: Partial<Message> & Pick<Message, 'role'>): Message => ({ id: over.role, seq: 1, conversationId: 'c', content: '', reasoning: '', source: 'agent', hidden: false, createdAt: at, ...over })
/** Everything the chat says of one step: its line, its note, why it failed, the sentence over the answer and its sources. */
function drawn(name: string, args: object, content: string) {
  const messages = [row({ role: 'assistant', toolCalls: [{ id: 'k', name, arguments: JSON.stringify(args) }] }), row({ role: 'tool', toolCallId: 'k', toolName: name, content })]
  const [step] = stepRows({ conversationId: 'c', messages })
  const { result: _words, ...rest } = step!.step
  return { step: rest, state: step!.state, view: step!.view, tried: step!.tried, line: rowLine(step!), note: rowNote(step!), why: rowWhy(step!), burst: burstLine([step!, step!]), sum: workSummary(messages), sources: turnSources(messages) }
}

const source = readFileSync(new URL('../src/components/chat/steps.ts', import.meta.url), 'utf8')
const tools = [...new Set([...source.matchAll(/^    case '([a-z_]+)':/gm)].map((m) => m[1]!)), 'mcp__casa__luces', 'plugin__recetas__buscar', 'una_nueva']
const argsOf = (name: string): object[] => [
  {},
  { query: 'lámparas', app: 'Notas', url: 'https://pedida.example/a', para_que: 'mirar el precio', steps: [{ action: 'click' }, { action: 'type', text: 'hola' }] },
  ...(name === 'web_fetch' ? [{ urls: ['https://a.example/1', 'https://b.example/2'] }] : []),
  ...(name === 'web_reddit' ? [{ action: 'thread', thread: 'abc' }, { action: 'subreddit', subreddit: 'r/lamparas' }] : []),
]

const long = (n: number) => 'x'.repeat(n)
const prose = (n: number) => 'El faro se enciende al caer la tarde y su luz da la vuelta cada diez segundos. '.repeat(Math.ceil(n / 79)).slice(0, n)
const starts = [
  '',
  '\n\n  ',
  '# Lámparas de mesa\nhttps://casa.example/lamparas?color=ocre\n\n',
  `# ${prose(700)}\nhttps://casa.example/${long(900)}\n\n`,
  'Ahora en: Tu cesta — https://tienda.example/cesta\n\n',
  'Elegido «Ocre». Ahora en: Lámpara (2) — https://tienda.example/lampara\n',
  'App: Notas (com.apple.Notes)\nventana «Compras»\n',
  'App: Calculadora · ventana «Sin título (2)»\n',
  `HTTP 404 al leer https://casa.example/${long(1500)}`,
  `Captura de https://casa.example/${long(1500)} 1280×800`,
  'Sin resultados para «lámparas».\n',
  'Sin comentarios todavía.\n',
  'Error: el sitio no respondió (ECONNRESET). Prueba más tarde. ',
  `No pude completar este paso. Error: ${prose(500)}`,
  '**No pude** abrir [la página](https://casa.example/a). ',
  'Tu persona dijo que no.\n',
  'No hubo respuesta a tiempo.\n',
  'Bloqueado por una regla tuya.\n',
  'No usé la tarjeta.\n',
  `Le pedí permiso a tu persona para «Enviar ${prose(900)}»; lo verá en su pantalla. `,
  'La herramienta luces no está disponible.\n',
  'No se mostró nada: faltan los datos.\n',
  'La página está bloqueada por una verificación humana.\n\n',
  'Tu persona te devolvió el control del navegador, pero no pude leer la página.\n\n',
  'Tu persona te devolvió el control del navegador (pulsó «Listo, sigue»). Cloudflare rechazó la verificación (código 300010).\n\n',
]
const middles = ['', ` ${prose(20_000)}`, `\n{"luces":"${long(30_000)}"}`, `\n${'Una línea.\r\n'.repeat(400)}`, `\n${'- esto no es un resultado — https://no.example/a y sigue\n'.repeat(60)}`]
const ends = [
  '',
  '\n- Lámpara ocre — https://a.example/1\n  Cuesta 30 €\n- Otra — https://b.example/2  \n\n',
  '\n- Antes — https://c.example/3\n\nFuentes:\n[1] Casa https://a.example/1\n[2] sin dirección undefined\n[3] Tienda https://b.example/2',
  '\nFuentes:\nninguna\nFuentes:\n[1] Casa https://a.example/1',
  '\n\n---\n\n# Segunda página\nhttps://b.example/2\n\nMás texto.\n\n---\n\nHTTP 500 al leer https://c.example/3',
  '\nPulsado. Ahora en: Pago — https://tienda.example/pago\n\nAhora en: Después — https://tienda.example/fin y más',
  '\nEs una página de verificación humana de Cloudflare: no se lee.',
  '\nApp: Correo (com.apple.mail)\n',
]

test('what is drawn from what travels is what the whole result would draw', () => {
  assert.ok(tools.length > 80)
  for (const name of tools)
    for (const args of argsOf(name))
      for (const start of starts)
        for (const middle of name.length % 2 ? middles : middles.slice(0, 3))
          for (const end of ends) {
            const whole = start + middle + end
            const sent = shownOfResult(name, whole)
            if (sent === whole) continue
            assert.deepEqual(drawn(name, args, sent), drawn(name, args, whole), `${name} ${JSON.stringify(args)}: «${start.slice(0, 60)}» … «${end.slice(0, 60)}»`)
          }
})

test('wherever the start is cut, a line that was not a result does not become one', () => {
  const lines = '- Lámpara — https://a.example/1\n- no lo es — https://no.example/2 y sigue\n- Otra — https://b.example/3\r\n# Una página\nhttps://c.example/4\n'
  for (const name of ['web_search', 'web_reddit', 'web_fetch'])
    for (let before = 380; before < 620; before++) {
      const whole = `${prose(before)}\n${lines}${prose(3000)}`
      for (const args of argsOf(name)) assert.deepEqual(drawn(name, args, shownOfResult(name, whole)), drawn(name, args, whole), `${name}, ${before} characters before`)
    }
})

test('a long result travels as a few lines, and a short one as it is', () => {
  const page = `# Lámparas de mesa\nhttps://casa.example/lamparas\n\n${prose(14_000)}`
  assert.ok(shownOfResult('web_fetch', page).length < 700)
  assert.ok(shownOfResult('mcp__casa__luces', JSON.stringify({ luces: long(200_000) })).length < 700)
  assert.equal(shownOfResult('web_fetch', '# Corta\nhttps://casa.example\n\nPoco.'), '# Corta\nhttps://casa.example\n\nPoco.')
  assert.equal(shownOfResult('parallel_work', ''), '')
})
