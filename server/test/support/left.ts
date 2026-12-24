import type { ChatRequest, StreamEvent } from '../../src/providers/types.ts'

/** The request that asks, once she has written as it worked, whether anything is left to do (agents/runtime.ts). */
export const asksWhatIsLeft = (req: ChatRequest) => /Ya ha leído tu respuesta/.test(String(req.messages.at(-1)?.content ?? ''))

/** What she wrote as it worked, in the request that takes it in: the word that she did goes after it. */
export const writtenMeanwhile = (req: ChatRequest) => req.messages.filter((m) => m.role === 'user').at(-2)!

/** A model with nothing left to do: its FIN, that nobody reads. */
export async function* nothingLeft(): AsyncGenerator<StreamEvent> {
  yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'FIN' } }
}
