// The model of the demo: it thinks nothing. It knows a few scenes (scenes.ts) and answers with them as a model server
// of this computer would, word by word. Everything else in the demo is Faro itself.
import { setTimeout as wait } from 'node:timers/promises'
import { SCENES } from './scenes.ts'
import { L } from './words.ts'

/** Where Faro believes its model is: the port of an oMLX of this computer. Nobody is asked there. */
export const SERVED_AT = 'http://127.0.0.1:8000/v1'
export const MODEL = 'Qwen4-35B-A3B'

interface Message { role: string; content?: string | { text?: string }[] }
interface Asked { messages?: Message[]; tools?: unknown[]; max_tokens?: number }
type Said = { content: string } | { tool_calls: { index: 0; id: string; type: 'function'; function: { name: string; arguments: string } }[] }

const textOf = (message?: Message) => (typeof message?.content === 'string' ? message.content : (message?.content ?? []).map((part) => part.text ?? '').join(' '))
const words = (text: string): Said[] => (text.match(/\S+\s*/g) ?? []).map((content) => ({ content }))
let calls = 0

/** What it says to anything else. */
const THINGS = `${L('This is a demo, and I only know a few things. Try one of these:', 'Esto es una demostración y solo sé unas pocas cosas. Prueba con una de estas:')}\n\n${SCENES.flatMap((one) => one.ask ? [`- ${one.ask}`] : []).join('\n')}`

/** What it answers: a scene's next step, its last words, or what there is to try. */
function reply({ messages = [], tools = [] }: Asked): Said[] {
  const system = textOf(messages.find((message) => message.role === 'system'))
  // What she wrote, the last first, without the note with the hour and the like that travels with it, nor the words
  // Faro has for its model, which go in brackets.
  const wrote = messages.flatMap((message, at) => {
    const text = textOf(message).split('<contexto>')[0]!.trim()
    return message.role === 'user' && !text.startsWith('(') ? [{ at, text }] : []
  }).reverse()
  const hers = wrote[0]?.text ?? ''
  if (!tools.length) {
    if (system.startsWith('Pones títulos cortos')) return words(SCENES.find((one) => one.on.test(/^PERSONA: .*/m.exec(hers)?.[0] ?? ''))?.title ?? '-')
    // Nothing more to keep an eye on, nothing to remember.
    return words(/"vigilar"/.test(system) ? '{"vigilar":[],"dejar":[]}' : /JSON/.test(system) ? '{}' : '-')
  }
  const chosen = /^\[Respuesta a tu pregunta[\s\S]*?\[Tu persona eligió: «([^»]+)»/.exec(hers)?.[1]
  if (chosen) return words(L(`Done: ${chosen}, first thing in the morning.`, `Hecho: ${chosen}, a primera hora.`))
  if (hers.startsWith('[Tu persona no aprobó')) return words(L('Then it stays in the basket, unpaid.', 'Entonces se queda en la cesta, sin pagar.'))
  // What does not come from her (a look at what it keeps an eye on, a routine) finds nothing new.
  if (hers.startsWith('[')) return words('NADA')
  // What has no answer yet: the last thing she wrote, with what she said just before it; and what it left half way to
  // answer her in the middle of its work, when Faro asks it whether anything is left.
  const asked = wrote.map(({ at, text }) => ({ at, scene: SCENES.find((one) => one.on.test(text)) }))
  const say = ({ scene }: (typeof asked)[number]) => scene?.say ?? THINGS
  const told = (one: (typeof asked)[number]) => messages.slice(one.at).some((message) => message.role === 'assistant' && textOf(message).includes(say(one)))
  const owed = asked.filter((one) => !told(one))
  const now = owed.filter(({ at }) => !messages.slice(at, owed[0]!.at).some((message) => message.role === 'assistant')).reverse()
  if (!now[0]) return words('FIN')
  const since = now[0].at, stepsOf = (all: typeof asked) => all.flatMap(({ scene }) => scene?.steps ?? [])
  const done = messages.slice(since).filter((message) => message.role === 'tool').length - stepsOf(asked.filter((one) => one.at > since && told(one))).length
  const step = stepsOf(now)[done]
  if (!step) return words(now.map(say).join('\n\n'))
  return [...words(step.first ?? ''), { tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }]
}

const json = (value: unknown) => Response.json(value)
/** Answers a request for the model server; `pace` is what each word takes. */
export async function answer(request: Request, pace: number): Promise<Response> {
  if (request.method === 'GET') return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] })
  const asked = await request.json() as Asked
  // When a chat is opened, Faro has it read before anything is asked, and wants one word of it: her message waits for that.
  const said = reply(asked).slice(0, asked.max_tokens)
  const text = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(out) {
      const tell = (data: string) => out.enqueue(text.encode(`data: ${data}\n\n`))
      const chunk = (delta: object, finish_reason: string | null = null) => tell(JSON.stringify({ object: 'chat.completion.chunk', model: MODEL, choices: [{ index: 0, delta, finish_reason }] }))
      for (const delta of said) {
        chunk(delta)
        await wait(pace)
      }
      chunk({}, said.some((delta) => 'tool_calls' in delta) ? 'tool_calls' : 'stop')
      tell('[DONE]')
      out.close()
    },
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
}
