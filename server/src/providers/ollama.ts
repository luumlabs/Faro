import { pastArgs } from '../tools/args.ts'
import { id } from '../util.ts'
import { errorMessage, eventBody, postWithRetry, readSSE } from './http.ts'
import { engineRoot } from './local-engines.ts'
import { ProviderError, streamError, type ChatRequest, type ProviderConfig, type StreamEvent, type ToolCall } from './types.ts'

/*
 * Ollama by its own route (docs.ollama.com/api/chat). The one it shares with everybody else has no way to say how much
 * the model may read, nor for how long it stays in memory: by that one it gives a model its own few thousand tokens and
 * drops the beginning of whatever does not fit. Here every request says both, always with the same number for the same
 * model, since another one makes Ollama load it again.
 */

/** Faro is at work all day: between one thing and the next its model is not to be loaded again. */
const STAYS_LOADED = '30m'
/** As much as it writes in one go: a small model that begins to repeat itself does not go on for ever. */
const MOST_WRITTEN = 16_384

function wireMessages(req: ChatRequest, toolsOn: boolean): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [{ role: 'system', content: req.system }]
  // What it thought is given back within the work it was thought for, and not later: so its makers ask.
  const now = req.messages.findLastIndex((m) => m.role === 'user')
  req.messages.forEach((m, at) => {
    if (m.role === 'user') return void out.push({ role: 'user', content: m.content, ...(m.images?.length ? { images: m.images.map((i) => i.data) } : {}) })
    if (m.role === 'tool') return void out.push(toolsOn ? { role: 'tool', tool_name: m.toolName, tool_call_id: m.toolCallId, content: m.content } : { role: 'user', content: `[resultado de ${m.toolName}]\n${m.content}` })
    const calls = m.toolCalls ?? []
    out.push({
      role: 'assistant',
      content: calls.length && !toolsOn ? `${m.content}\n\n${calls.map((c) => `[usé la herramienta ${c.name}]`).join('\n')}`.trim() : m.content,
      ...(at > now && m.reasoning ? { thinking: m.reasoning } : {}),
      ...(calls.length && toolsOn ? { tool_calls: calls.map((c, index) => ({ id: c.id, function: { index, name: c.name, arguments: pastArgs(c.arguments) } })) } : {}),
    })
  })
  return out
}

export async function* ollamaChat(req: ChatRequest, cfg: ProviderConfig, startMs: number): AsyncGenerator<StreamEvent> {
  const toolsOn = req.tools.length > 0 && req.engine?.tools !== false
  const think = req.engine?.thinks?.[req.reasoning]
  const res = await postWithRetry(`${engineRoot(cfg)}/api/chat`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: req.model,
      messages: wireMessages(req, toolsOn),
      ...(toolsOn ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
      ...(req.json ? { format: 'json' } : {}),
      ...(think === undefined ? {} : { think }),
      options: { num_ctx: req.engine?.context, num_predict: req.maxTokens ?? MOST_WRITTEN },
      keep_alive: STAYS_LOADED,
      // What does not fit is refused, and Faro makes a summary of it, instead of being dropped without a word.
      truncate: false,
      shift: false,
      stream: true,
    }),
    signal: req.signal,
    startMs,
    tellsSoon: req.interactive,
    beforeSend: req.beforeSend,
  }, req.onRetry)
  if (!res.body) throw new ProviderError('Respuesta vacía del proveedor')

  let content = ''
  let reasoning = ''
  const calls: ToolCall[] = []
  let last: Record<string, any> | undefined
  for await (const line of readSSE(res.body, { signal: req.signal, idleMs: req.idleMs, startMs, begun: () => !!(content || reasoning || calls.length), calls: toolsOn, lines: true })) {
    const chunk = eventBody(line)
    if (!chunk) continue
    if (chunk.error) throw streamError(new ProviderError(errorMessage(chunk, 'Error del proveedor'), chunk.status_code), chunk.error)
    const { message } = chunk
    if (typeof message?.thinking === 'string' && message.thinking) {
      reasoning += message.thinking
      yield { type: 'reasoning', delta: message.thinking }
    }
    if (typeof message?.content === 'string' && message.content) {
      content += message.content
      yield { type: 'text', delta: message.content }
    }
    for (const c of Array.isArray(message?.tool_calls) ? message.tool_calls : []) {
      if (typeof c?.function?.name !== 'string' || !c.function.name) continue
      const call: ToolCall = { id: c.id || id('call'), name: c.function.name, arguments: typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments ?? {}) }
      calls.push(call)
      yield { type: 'tool_call', id: call.id, name: call.name }
    }
    if (chunk.done) {
      last = chunk
      break
    }
  }
  if (!last) throw new ProviderError('La respuesta se cortó antes de terminar', undefined, true, 'stream_incomplete')
  const input = last.prompt_eval_count ?? 0
  const cachedInput = last.prompt_eval_cached_count ?? 0
  yield {
    type: 'done',
    finishReason: last.done_reason === 'length' ? 'length' : calls.length ? 'tool_calls' : 'stop',
    usage: { input, output: last.eval_count ?? 0, cachedInput, cacheReadReported: last.prompt_eval_cached_count !== undefined && input >= cachedInput },
    message: { role: 'assistant', content, reasoning: reasoning || undefined, toolCalls: calls.length ? calls : undefined },
  }
}
