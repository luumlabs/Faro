// The model of the demo: it thinks nothing. It knows a few scenes (scenes.ts) and answers with them as a model server
// of this computer would, word by word. Everything else in the demo is Faro itself.
import { setTimeout as wait } from 'node:timers/promises'
import { SCENES } from './scenes.ts'
import { L } from './words.ts'

/** Where Faro believes its model is: the port of an oMLX of this computer. Nobody is asked there. */
export const SERVED_AT = 'http://127.0.0.1:8000/v1'
export const MODEL = 'Qwen4-35B-A3B'

interface Message { role: string; content?: string | { text?: string }[] }
interface Asked { messages?: Message[]; tools?: unknown[] }
type Said = { content: string } | { tool_calls: { index: 0; id: string; type: 'function'; function: { name: string; arguments: string } }[] }

const textOf = (message?: Message) => (typeof message?.content === 'string' ? message.content : (message?.content ?? []).map((part) => part.text ?? '').join(' '))
const words = (text: string): Said[] => (text.match(/\S+\s*/g) ?? []).map((content) => ({ content }))
let calls = 0

/** What it answers: a scene's next step, its last words, or what there is to try. */
function reply({ messages = [], tools = [] }: Asked): Said[] {
  const system = textOf(messages.find((message) => message.role === 'system'))
  const at = messages.map((message) => message.role).lastIndexOf('user')
  // What she wrote, without the note with the hour and the like that travels with it.
  const hers = textOf(messages[at]).split('<contexto>')[0]!.trim()
  const scene = SCENES.find((one) => one.on.test(hers))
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
  if (!scene) return words(`${L('This is a demo, and I only know a few things. Try one of these:', 'Esto es una demostración y solo sé unas pocas cosas. Prueba con una de estas:')}\n\n${SCENES.flatMap((one) => one.ask ? [`- ${one.ask}`] : []).join('\n')}`)
  const step = scene.steps[messages.slice(at).filter((message) => message.role === 'tool').length]
  if (!step) return words(scene.say)
  return [...words(step.first ?? ''), { tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }]
}

const json = (value: unknown) => Response.json(value)
/** Answers a request for the model server; `pace` is what each word takes. */
export async function answer(request: Request, pace: number): Promise<Response> {
  if (request.method === 'GET') return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] })
  const said = reply(await request.json() as Asked)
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
