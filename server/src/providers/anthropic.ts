import { getJson, postWithRetry, readSSE, errorMessage } from './http.ts'
import { isTokenCount, measuredCacheRead, ProviderError, refusedReply, streamError, type ChatMessage, type ChatRequest, type ModelInfo, type Provider, type StreamEvent, type ToolCall, type Usage } from './types.ts'
import { noteProviderResponse } from '../services/model-usage-state.ts'
import { parseToolArgs, pastArgs } from '../tools/args.ts'
import { REASONING_LEVELS, claudeThinking } from '../../../shared/model-policy.ts'

/*
 * Native Anthropic Messages API. Prompt caching is explicit here: Faro places cache_control breakpoints on the
 * last tool, the system prompt and the newest user turn, so each request reads the previous turn's prefix
 * from cache. The first two open every request of the agent and people take minutes to answer, so those and the
 * newest turn of a chat are kept for an hour; the newest turn of what nobody waits for, for the usual five minutes.
 * Thinking blocks (with signatures) are kept verbatim in message meta and replayed on tool loops.
 */

const BUDGET: Record<string, number> = { minimal: 1024, low: 2048, medium: 4096, high: 8000, xhigh: 16000, max: 24000 }
const EPHEMERAL = { type: 'ephemeral' }
const HOUR = { type: 'ephemeral', ttl: '1h' }
const THINKING = new Set(['thinking', 'redacted_thinking'])
const SONNET_5_5 = /sonnet-5-5/
// How a reply ends when the prompt plus its room to answer filled the model's window (newer models answer up to it).
const WINDOW_FULL = 'model_context_window_exceeded'

function userBlocks(m: ChatMessage): any[] {
  const blocks: any[] = []
  for (const img of m.images ?? []) blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.data } })
  blocks.push({ type: 'text', text: m.content || ' ' })
  return blocks
}

function assistantBlocks(m: ChatMessage, thinking: boolean): any[] {
  const raw = m.meta?.anthropic_content
  if (Array.isArray(raw) && raw.length) {
    // The verbatim blocks are replayed only as far as the message still stands: a tool_use the turn let go (a closing
    // reply after endTurn, agents/runtime.ts) has no tool_result after it, and the API rejects the whole request.
    const called = new Set((m.toolCalls ?? []).map((c) => c.id))
    // Always a new list: the messages that follow in the same role are added to it, never to the stored one.
    const kept = raw.filter((b: any) => (b?.type !== 'tool_use' || called.has(b.id)) && (thinking || !THINKING.has(b?.type)))
    // Thinking alone is not a reply: without words or calls left, the plain message below is sent instead.
    if (kept.length === raw.length || kept.some((b: any) => b?.type === 'text' || b?.type === 'tool_use')) return kept
  }
  const blocks: any[] = []
  if (m.content) blocks.push({ type: 'text', text: m.content })
  for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: pastArgs(c.arguments) })
  if (!blocks.length) blocks.push({ type: 'text', text: ' ' })
  return blocks
}

/** `mark` closes the newest user turn. `thinking: false` leaves out the thinking blocks of earlier replies. */
function toWire(messages: ChatMessage[], mark: typeof EPHEMERAL, thinking = true): any[] {
  const out: { role: 'user' | 'assistant'; content: any[] }[] = []
  const push = (role: 'user' | 'assistant', blocks: any[]) => {
    const last = out[out.length - 1]
    if (last && last.role === role) last.content.push(...blocks)
    else out.push({ role, content: blocks })
  }
  for (const m of messages) {
    if (m.role === 'user') push('user', userBlocks(m))
    else if (m.role === 'assistant') push('assistant', assistantBlocks(m, thinking))
    else push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content || ' ' }])
  }
  const lastUser = [...out].reverse().find((m) => m.role === 'user')
  if (lastUser?.content.length) lastUser.content[lastUser.content.length - 1] = { ...lastUser.content[lastUser.content.length - 1], cache_control: mark }
  return out
}

/**
 * The most a reply may take, its thinking included: this API makes a limit compulsory. At its two highest levels Claude
 * thinks far past an ordinary reply, and running into the limit would leave the answer cut or empty.
 */
export function replyTokens(req: Pick<ChatRequest, 'model' | 'reasoning' | 'maxTokens' | 'maxOutput'>): number {
  const deep = (req.reasoning === 'xhigh' || req.reasoning === 'max') && claudeThinking(req.model) !== 'budget'
  const least = req.reasoning === 'off' ? 0 : deep ? 64_000 : (BUDGET[req.reasoning] ?? 8000) + 4096
  return Math.min(Math.max(req.maxTokens ?? 16_000, least), req.maxOutput ?? Infinity)
}

export interface AnthropicChatOpts {
  /** Override messages endpoint URL (defaults to `${cfg.baseUrl}/v1/messages`). */
  endpoint?: string
  /** Override request headers (defaults to `x-api-key` + `anthropic-version`). */
  headers?: Record<string, string>
  /** Provider id recorded for usage/rate-limit tracking (defaults to `'anthropic'`). */
  providerId?: string
}

export async function* anthropicChat(req: ChatRequest, cfg: { apiKey?: string; baseUrl: string }, opts: AnthropicChatOpts = {}): AsyncGenerator<StreamEvent> {
  const thinks = req.reasoning !== 'off'
  // Asked only of Anthropic itself: a gateway may not know `ttl`.
  const kept = opts.headers ? EPHEMERAL : HOUR
  const newest = req.interactive && !req.interlude ? kept : EPHEMERAL
  const payload: Record<string, any> = {
    model: req.model,
    system: [{ type: 'text', text: req.system, cache_control: kept }],
    messages: toWire(req.messages, newest, thinks),
    max_tokens: replyTokens(req),
    stream: true,
  }
  // `req.toolChoice` is not sent here: on this API a different tool_choice invalidates the cached messages, so the
  // closing reply of a turn keeps `auto` and whatever it still calls is let go (agents/runtime.ts).
  if (req.tools.length) {
    payload.tools = req.tools.map((t, i) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
      ...(i === req.tools.length - 1 ? { cache_control: kept } : {}),
    }))
  }
  const endpoint = opts.endpoint ?? `${cfg.baseUrl.replace(/\/$/, '')}/v1/messages`
  const providerId = opts.providerId ?? 'anthropic'
  const headers: Record<string, string> = opts.headers ?? { 'content-type': 'application/json', 'x-api-key': cfg.apiKey ?? '', 'anthropic-version': '2023-06-01' }

  const budgeted = claudeThinking(req.model) === 'budget'
  if (budgeted) {
    if (thinks) payload.thinking = { type: 'enabled', budget_tokens: BUDGET[req.reasoning] ?? 8000 }
  } else if (!thinks) {
    // Said outright: left out, the ones that can go without thinking think all the same. Sonnet 5.5 has its own word for it.
    payload.thinking = { type: SONNET_5_5.test(req.model) ? 'between_tools' : 'disabled' }
  } else {
    payload.thinking = { type: 'adaptive' }
    payload.output_config = { effort: req.reasoning }
    // Both are asked only of Anthropic itself: a gateway may not know them.
    if (!opts.headers) {
      // The newest models take back what they thought only while everything before it stands as it was, and a chat's past
      // changes: it is summed up, old window readings are cut. What no longer fits is dropped instead of refused.
      payload.thinking.block_binding = { prefix_mismatch_behavior: 'drop_block' }
      headers['anthropic-beta'] = 'thinking-binding-controls-2026-08-01'
      // From Opus and Sonnet 5.5 on, what they tell the person between two steps comes as a thinking block too, empty
      // unless it is asked for. Their reasoning stays out either way.
      if (claudeThinking(req.model) === 'always' || SONNET_5_5.test(req.model)) {
        payload.thinking.display = 'updates'
        headers['anthropic-beta'] += ',thinking-display-updates-2026-08-18'
      }
    }
  }

  const send = () => postWithRetry(
    endpoint,
    {
      headers,
      body: JSON.stringify(payload),
      signal: req.signal,
      beforeSend: req.beforeSend,
      onResponse: (r) => noteProviderResponse(providerId, r.headers, { model: req.model, status: r.status }),
    },
    req.onRetry,
  )
  let res: Response
  try {
    res = await send()
  } catch (e) {
    // What it refused is the thinking it was sent back, or how it was asked to think. The plainest request there is goes on.
    if (!(e instanceof ProviderError) || e.status !== 400 || !/thinking/i.test(e.message)) throw e
    if (!thinks) req = { ...req, reasoning: 'low' }
    Object.assign(payload, { messages: toWire(req.messages, newest, false), max_tokens: replyTokens(req) },
      budgeted ? { thinking: undefined } : { thinking: { type: 'adaptive' }, output_config: { effort: req.reasoning } })
    delete headers['anthropic-beta']
    res = await send()
  }
  if (!res.body) throw new ProviderError('Respuesta vacía de Anthropic')

  const blocks: any[] = []
  const usage: Usage = { input: 0, output: 0, cachedInput: 0, cacheWrite: 0 }
  let freshInput: number | undefined
  let reportedCached: number | undefined
  const readUsage = (u: any) => {
    if (!u) return
    if (isTokenCount(u.input_tokens)) freshInput = u.input_tokens
    if (isTokenCount(u.cache_read_input_tokens)) reportedCached = u.cache_read_input_tokens
    if (isTokenCount(u.cache_creation_input_tokens)) usage.cacheWrite = u.cache_creation_input_tokens
    if (isTokenCount(u.cache_creation?.ephemeral_1h_input_tokens)) usage.cacheWriteHour = u.cache_creation.ephemeral_1h_input_tokens
    if (isTokenCount(u.output_tokens)) usage.output = u.output_tokens
    usage.cachedInput = reportedCached ?? 0
    usage.input = (freshInput ?? 0) + usage.cachedInput + (usage.cacheWrite ?? 0)
    usage.cacheReadReported = freshInput !== undefined && measuredCacheRead(reportedCached, usage.input)
  }
  let stop = 'end_turn'
  // Complete only with message_stop (or a stop reason): a stream that just stops is cut.
  let ended = false
  for await (const sse of readSSE(res.body, { signal: req.signal, idleMs: req.idleMs, ended: () => ended })) {
    let ev: any
    try {
      ev = JSON.parse(sse.data)
    } catch {
      continue
    }
    if (ev.type === 'message_stop') {
      ended = true
      break
    }
    switch (ev.type) {
      case 'message_start':
        readUsage(ev.message?.usage)
        yield { type: 'usage', usage: { ...usage } }
        break
      case 'content_block_start': {
        const b = { ...ev.content_block }
        if (b.type === 'tool_use') {
          b._json = ''
          yield { type: 'tool_call', id: b.id, name: b.name }
        }
        blocks[ev.index] = b
        break
      }
      case 'content_block_delta': {
        const b = blocks[ev.index]
        const d = ev.delta
        if (!b) break
        if (d.type === 'text_delta') {
          b.text = (b.text ?? '') + d.text
          yield { type: 'text', delta: d.text }
        } else if (d.type === 'thinking_delta') {
          b.thinking = (b.thinking ?? '') + d.thinking
          yield { type: 'reasoning', delta: d.thinking }
        } else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + d.signature
        else if (d.type === 'input_json_delta') b._json += d.partial_json
        break
      }
      case 'content_block_stop': {
        const b = blocks[ev.index]
        if (b?.type === 'tool_use') b._done = true
        break
      }
      case 'message_delta':
        if (ev.delta?.stop_reason) {
          stop = ev.delta.stop_reason
          ended = true
        }
        readUsage(ev.usage)
        break
      case 'error':
        throw streamError(new ProviderError(errorMessage(ev, 'Error de Anthropic')), ev.error?.type)
    }
  }
  if (!ended) throw new ProviderError('La respuesta de Anthropic se cortó antes de terminar', undefined, true, 'stream_incomplete')

  const toolCalls: ToolCall[] = []
  const raw: any[] = []
  let text = ''
  let reasoning = ''
  const tells = payload.thinking?.display === 'updates' || payload.thinking?.type === 'between_tools'
  const written = blocks.filter(Boolean)
  for (const [i, b] of written.entries()) {
    if (b.type === 'tool_use') {
      // A call the full window cut half way is let go: the turn makes room and the reply goes on. One that ran out of
      // max_tokens stays as far as it got, and its result tells the model so (agents/runtime.ts).
      if (stop === WINDOW_FULL && (!b._done || 'error' in parseToolArgs(b._json))) continue
      const args = b._json || (b._done ? '{}' : '')
      toolCalls.push({ id: b.id, name: b.name, arguments: args })
      raw.push({ type: 'tool_use', id: b.id, name: b.name, input: pastArgs(args) })
    } else if (b.type === 'text') {
      text += b.text ?? ''
      raw.push({ type: 'text', text: b.text ?? '' })
    } else if (b.type === 'thinking') {
      // The words that announce a step are part of the reply, as in the models that send them as text.
      if (tells && b.thinking && written[i + 1]?.type === 'tool_use') text += `${text ? '\n\n' : ''}${b.thinking}`
      else reasoning += b.thinking ?? ''
      raw.push({ type: 'thinking', thinking: b.thinking ?? '', signature: b.signature ?? '' })
    } else if (b.type === 'redacted_thinking') raw.push(b)
  }
  // A refusal with nothing else: its words stand in, so the reply is never blank.
  if (stop === 'refusal' && !text.trim() && !toolCalls.length) {
    text = refusedReply()
    raw.push({ type: 'text', text })
    yield { type: 'text', delta: text }
  }
  yield {
    type: 'done',
    // Keep the full-window reason: the runtime makes room before continuing the cut reply.
    finishReason: stop === 'tool_use' ? 'tool_calls' : stop,
    usage,
    message: {
      role: 'assistant',
      content: text,
      reasoning: reasoning || undefined,
      toolCalls: toolCalls.length ? toolCalls : undefined,
      meta: { anthropic_content: raw },
    },
  }
}

export const anthropic: Provider = {
  id: 'anthropic',
  label: 'Anthropic',
  auth: 'api-key',
  defaultBaseUrl: 'https://api.anthropic.com',
  keyUrl: 'https://console.anthropic.com/settings/keys',
  description: 'Claude con API key de la Console de Anthropic.',
  cacheStrategy: 'Breakpoints cache_control explícitos en herramientas, system prompt y último mensaje, guardados una hora en los chats: cada turno lee el prefijo del anterior.',
  chat: (req, cfg) => anthropicChat(req, cfg),
  async models(cfg) {
    const body = await getJson(`${cfg.baseUrl.replace(/\/$/, '')}/v1/models?limit=100`, {
      'x-api-key': cfg.apiKey ?? '',
      'anthropic-version': '2023-06-01',
    })
    return (body.data ?? []).map((m: any): ModelInfo => {
      const can = m.capabilities
      // An effort is what the models that decide by themselves go by. The list does not say which can go without thinking.
      const efforts = can?.thinking?.types?.adaptive?.supported ? REASONING_LEVELS.filter((level) => can.effort?.[level]?.supported) : []
      return {
        id: m.id,
        label: m.display_name ?? m.id,
        vision: can?.image_input?.supported ?? true,
        tools: true,
        reasoning: true,
        ...(isTokenCount(m.max_input_tokens) ? { context: m.max_input_tokens } : {}),
        ...(isTokenCount(m.max_tokens) ? { maxOutput: m.max_tokens } : {}),
        ...(efforts.length ? { reasoningLevels: claudeThinking(m.id) === 'optional' ? ['off', ...efforts] : efforts } : {}),
      }
    })
  },
}
