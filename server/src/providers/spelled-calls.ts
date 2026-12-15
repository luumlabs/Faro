import { id, stableJson } from '../util.ts'
import type { ChatMessage, ChatRequest, StreamEvent, ToolCall } from './types.ts'

/*
 * Tool calls a model wrote into its reply as text instead of making them (DeepSeek does it, on its own API and through
 * gateways, and other open models too): her chat showed the markup and nothing ran. Every provider's stream goes through
 * here (providers/service.ts): a call written in one of these forms becomes a real one, of the same shape as the native
 * ones and with a fresh id, and its markup leaves the text — while it streams too, so it never reaches her screen even
 * for a moment.
 *  - DeepSeek's DSML: «<｜DSML｜function_calls>» (or «calls»), «<｜DSML｜invoke name="…">» and
 *    «<｜DSML｜parameter name="…" string="true|false">value</｜DSML｜parameter>», with the bar wide or plain, once or
 *    twice. string="true" is the value as it is; string="false", a JSON value. Read wherever it is written, with
 *    another of its tags after the opening one: a reply that names a tag in its words («empezaba por
 *    <｜DSML｜function_calls>») keeps them.
 *  - «<tool_call>{"name": …, "arguments": {…}}</tool_call>» (Qwen, Hermes and others): only at the start of a line, with
 *    JSON or a Qwen function block after it. Qwen blocks wait for the final event to avoid duplicating native calls.
 * Neither inside what the reply quotes (a code block, fenced or indented, a blockquote or code within a line): explaining
 * the markup she saw, or what a page or an email said, quotes it, and a quote calls nothing.
 * Markup that cannot be read is never shown either: it leaves the text, and the reply says how many such calls it had
 * (`unread` on its done event), so the agent loop asks the model to make them again (agents/runtime.ts). A name that is
 * no tool goes on as any call does, and is refused as unknown.
 */

/** A call read from the text, before it has its id. */
interface Spelled {
  name: string
  arguments: string
}

interface Scan {
  /** The text around the markup, in pieces: one more than the blocks taken out. */
  parts: string[]
  calls: Spelled[]
  qwen: string[]
  /** Blocks of markup that meant to call something and could not be read. */
  unread: number
  /** Blocks of markup taken out of the text. */
  blocks: number
  /** Where the scan stopped: the end, or (mid-stream) where something that may be markup starts. */
  stop: number
  /** A confirmed JSON or Qwen envelope needs only its closing delimiter now. */
  waitingForClose?: boolean
}

type Kind = 'dsml' | 'tool_call' | 'hold'

const DSML_START = /<\/?[｜|]+\s*DSML\s*[｜|]+/g
const DSML_TAG = '<(\\/?)[｜|]+\\s*DSML\\s*[｜|]+\\s*([A-Za-z_]+)([^<>]*)>'
/** The end of a text that may still become the start of a DSML tag. */
const DSML_PARTIAL = /<\/?(?:[｜|]+(?:\s*D(?:S(?:M(?:L\s*)?)?)?)?)?$/
const DSML_PARTIAL_WHOLE = new RegExp(`^${DSML_PARTIAL.source}`)
/** Up to three spaces before it: four, or a tab, make the line a code block. */
const TOOL_CALL_OPEN = /^ {0,3}<tool_call>/gm
const TOOL_CALL_CLOSE = '</tool_call>'
const QWEN_OPEN = '<function='
const FENCE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm

const dsmlClose = (tag: string) => new RegExp(`<\\/[｜|]+\\s*DSML\\s*[｜|]+\\s*${tag}\\s*>`, 'g')

/** Whether a position is inside a fenced code block. */
function fenced(raw: string, at: number): boolean {
  // Shorter runs, a different delimiter or a language label inside the
  // block are quoted content. Counting markers can turn examples into calls.
  let open = ''
  FENCE.lastIndex = 0
  for (let m; (m = FENCE.exec(raw)) && m.index < at; ) {
    const marker = m[1]!
    const suffix = m[2]!
    if (!open) {
      if (marker[0] !== '`' || !suffix.includes('`')) open = marker
    } else if (marker.startsWith(open) && /^[ \t]*$/.test(suffix)) open = ''
  }
  return !!open
}

/** Whether a position is inside what the reply quotes: a code block (fenced or indented), a blockquote, code in a line. */
function quoted(raw: string, at: number): boolean {
  const before = raw.slice(raw.lastIndexOf('\n', at - 1) + 1, at)
  if (/^(?: {4}|\t)/.test(before) || /^ {0,3}>/.test(before)) return true
  // A run of backticks opens code in the line, and the next run as long closes it.
  let open = 0
  for (const run of before.matchAll(/`+/g)) open = !open ? run[0].length : run[0].length === open ? 0 : open
  return open > 0 || fenced(raw, at)
}

/**
 * Whether the DSML tag at `at` starts markup: a closing tag (taken out alone), a parameter, or an opening tag with
 * another tag after it ('hold' mid-stream while what follows is not there yet). Otherwise its words name it.
 */
function dsmlAt(raw: string, at: number, final: boolean): Kind | undefined {
  const tag = new RegExp(DSML_TAG, 'y')
  tag.lastIndex = at
  const open = tag.exec(raw)
  if (!open || open[1] || open[2] === 'parameter') return 'dsml'
  let j = at + open[0].length
  while (j < raw.length && /\s/.test(raw[j]!)) j++
  const next = new RegExp(DSML_START.source, 'y')
  next.lastIndex = j
  if (next.test(raw)) return 'dsml'
  // Cut right after it: the end of a reply the output limit stopped is markup still open.
  if (j === raw.length || DSML_PARTIAL_WHOLE.test(raw.slice(j))) return final ? 'dsml' : 'hold'
  return undefined
}

/** Where the next markup starts at or after `from`; mid-stream, also where something that may still become it starts. */
function nextStart(raw: string, from: number, final: boolean): { at: number; kind: Kind } | undefined {
  const found: { at: number; kind: Kind }[] = []
  let dsml: RegExpExecArray | null = null
  DSML_START.lastIndex = from
  for (let m; (m = DSML_START.exec(raw)); ) {
    const kind = quoted(raw, m.index) ? undefined : dsmlAt(raw, m.index, final)
    if (!kind) continue
    dsml = m
    found.push({ at: m.index, kind })
    break
  }
  TOOL_CALL_OPEN.lastIndex = from
  for (let m; (m = TOOL_CALL_OPEN.exec(raw)) && (!dsml || m.index < dsml.index); ) {
    if (fenced(raw, m.index)) continue
    let j = m.index + m[0].length
    while (j < raw.length && /\s/.test(raw[j]!)) j++
    if (j === raw.length) {
      found.push({ at: m.index, kind: final ? 'tool_call' : 'hold' })
      break
    }
    if (raw[j] === '<' && (raw.startsWith(QWEN_OPEN, j) || QWEN_OPEN.startsWith(raw.slice(j)))) {
      found.push({ at: m.index, kind: 'tool_call' })
      break
    }
    if (raw[j] === '{' || raw[j] === '[') {
      found.push({ at: m.index, kind: 'tool_call' })
      break
    }
  }
  if (!final) {
    const tail = Math.max(from, raw.length - 40)
    const partial = DSML_PARTIAL.exec(raw.slice(tail))
    if (partial) found.push({ at: tail + partial.index, kind: 'hold' })
    // A line that so far is its indentation, or that and the start of «<tool_call>», may still become a call.
    const line = raw.lastIndexOf('\n') + 1
    if (line >= from) {
      const opening = /^ {0,3}(<[a-z_]*)?$/.exec(raw.slice(line))
      if (opening && '<tool_call>'.startsWith(opening[1] ?? '') && !fenced(raw, line)) found.push({ at: line, kind: 'hold' })
    }
  }
  return found.sort((a, b) => a.at - b.at)[0]
}

/** Where a block of markup that starts at `at` ends; undefined while it is still open. */
function blockEnd(raw: string, at: number, kind: 'dsml' | 'tool_call'): { at: number; stray?: boolean } | undefined {
  if (kind === 'tool_call') {
    const close = raw.indexOf(TOOL_CALL_CLOSE, at)
    return close < 0 ? undefined : { at: close + TOOL_CALL_CLOSE.length }
  }
  const tag = new RegExp(DSML_TAG, 'y')
  tag.lastIndex = at
  const open = tag.exec(raw)
  if (!open) return undefined
  // A closing tag with nothing open: only itself goes.
  if (open[1]) return { at: at + open[0].length, stray: true }
  const close = dsmlClose(open[2]!)
  close.lastIndex = at + open[0].length
  const end = close.exec(raw)
  return end ? { at: end.index + end[0].length } : undefined
}

function attr(attrs: string, key: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs)
  return m ? (m[1] ?? m[2]) : undefined
}

function value(raw: string, string: string | undefined): unknown {
  if (string === 'true') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function readDsml(block: string): { calls: Spelled[]; unread: number } {
  const calls: Spelled[] = []
  let unread = 0
  let invoke: { name: string; args: Record<string, unknown>; broken: boolean } | undefined
  const tag = new RegExp(DSML_TAG, 'g')
  for (let m; (m = tag.exec(block)); ) {
    const [, closing, name, attrs = ''] = m
    if (name === 'invoke' && !closing) {
      if (invoke) unread++
      const tool = attr(attrs, 'name')
      invoke = { name: tool ?? '', args: {}, broken: !tool }
    } else if (name === 'invoke') {
      if (invoke && !invoke.broken) calls.push({ name: invoke.name, arguments: JSON.stringify(invoke.args) })
      else unread++
      invoke = undefined
    } else if (name === 'parameter' && !closing) {
      const close = dsmlClose('parameter')
      close.lastIndex = tag.lastIndex
      const end = close.exec(block)
      const key = attr(attrs, 'name')
      if (invoke && key && end) invoke.args[key] = value(block.slice(tag.lastIndex, end.index), attr(attrs, 'string'))
      else if (invoke) invoke.broken = true
      else unread++
      if (!end) break
      tag.lastIndex = end.index + end[0].length
    }
    // The wrapper («calls», «function_calls»…) says nothing more.
  }
  if (invoke) unread++
  if (!calls.length && !unread) unread++
  return { calls, unread }
}

/**
 * Qwen sometimes sends its function format in the text channel. Never infer
 * arguments from fragments or examples. Only a complete call, in a tool turn,
 * for a tool actually offered here can go on to the normal runtime checks.
 */
function readQwen(block: string, tools: ChatRequest['tools']): Spelled | undefined {
  const match = /^ {0,3}<tool_call>\s*<function=([\w.-]+)>([\s\S]*)<\/function>\s*<\/tool_call>$/.exec(block)
  if (!match) return
  const tool = tools.find(t => t.name === match[1])
  if (!tool) return
  const schema = tool.parameters
  const properties = schema.properties as Record<string, { type?: string }> | undefined
  const args: Record<string, unknown> = Object.create(null)
  const body = match[2]!.trim()
  const param = /\s*<parameter=([\w.-]+)>([\s\S]*?)<\/parameter>/y
  while (param.lastIndex < body.length) {
    const part = param.exec(body)
    if (!part) return
    const key = part[1]!
    const value = part[2]!.replace(/^\r?\n|\r?\n$/g, '')
    if (!properties || !Object.hasOwn(properties, key) || Object.hasOwn(args, key) || /<\/?(?:parameter|function|tool_call)\b/.test(value)) return
    const type = properties[key]?.type
    if (type === 'string') args[key] = value
    else {
      let parsed: unknown
      try { parsed = JSON.parse(value) } catch { return }
      if (type === 'integer' ? !Number.isSafeInteger(parsed)
        : type === 'array' ? !Array.isArray(parsed)
        : type === 'object' ? !parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        : type === 'number' ? !Number.isFinite(parsed)
        : type !== 'boolean' || typeof parsed !== 'boolean') return
      args[key] = parsed
    }
  }
  if (Array.isArray(schema.required) && schema.required.some(key => !Object.hasOwn(args, key))) return
  return { name: tool.name, arguments: JSON.stringify(args) }
}

function readToolCall(block: string): { calls: Spelled[]; unread: number } {
  const inner = block.replace(/^[ \t]*<tool_call>/, '').replace(/<\/tool_call>$/, '')
  let parsed: any
  try {
    parsed = JSON.parse(inner)
  } catch {
    return { calls: [], unread: 1 }
  }
  const calls: Spelled[] = []
  let unread = 0
  for (const c of Array.isArray(parsed) ? parsed : [parsed]) {
    const fn = c?.function && typeof c.function === 'object' ? c.function : c
    if (typeof fn?.name !== 'string' || !fn.name) {
      unread++
      continue
    }
    const args = fn.arguments ?? fn.parameters ?? {}
    calls.push({ name: fn.name, arguments: typeof args === 'string' ? args : JSON.stringify(args) })
  }
  if (!calls.length && !unread) unread++
  return { calls, unread }
}

/**
 * The text from `from` on, with its markup read and taken out. `final`: the reply is complete, so markup still open
 * is read as far as it goes; mid-stream, the scan stops where something that may be markup starts.
 */
function scan(raw: string, final: boolean, from = 0, history = false): Scan {
  const out: Scan = { parts: [''], calls: [], qwen: [], unread: 0, blocks: 0, stop: raw.length }
  let i = from
  for (;;) {
    const start = nextStart(raw, i, final)
    out.parts[out.parts.length - 1] += raw.slice(i, start?.at ?? raw.length)
    if (!start) return out
    if (start.kind === 'hold') {
      out.stop = start.at
      return out
    }
    const end = blockEnd(raw, start.at, start.kind)
    if (!end && !final) {
      // A prefix like "<f" can still turn into ordinary text. Wait until
      // nextStart can no longer change its decision as the stream grows.
      out.waitingForClose = start.kind === 'tool_call' &&
        /^ {0,3}<tool_call>\s*(?:\{|\[|<function=)/.test(raw.slice(start.at))
      out.stop = start.at
      return out
    }
    if (!history && !end?.stray) {
      const block = raw.slice(start.at, end?.at ?? raw.length)
      if (start.kind === 'tool_call' && /^ {0,3}<tool_call>\s*</.test(block)) out.qwen.push(block)
      else {
        const read = start.kind === 'dsml' ? readDsml(block) : readToolCall(block)
        out.calls.push(...read.calls)
        out.unread += read.unread
      }
    }
    out.blocks++
    out.parts.push('')
    if (!end) return out
    i = end.at
  }
}

/** The text of a reply its markup was taken out of: the pieces around it, each trimmed, a paragraph apart. */
const joined = (parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join('\n\n')

/** Old assistant messages are display data. Never parse their arguments or issue a call. */
export function visibleReply(text: string): string {
  if (!text.includes('<tool_call>') && !text.includes('DSML')) return text
  const s = scan(text, true, 0, true)
  return s.blocks ? joined(s.parts) : text
}

// Only compare the two representations of the same provider reply. Distinct
// operations in either channel and later replies must keep their own identities.
function callKey(call: Spelled): string {
  try {
    return JSON.stringify([call.name, stableJson(JSON.parse(call.arguments || '{}'))])
  } catch {
    return JSON.stringify([call.name, null, call.arguments])
  }
}

function argsObject(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

/**
 * The provider's own record of the reply, which some replay word for word (Anthropic's blocks, Gemini's parts), told as
 * the message now stands: without the markup and with the calls read from it. Otherwise the next request would carry
 * the markup back, and results for calls the provider never saw.
 */
function replayable(meta: ChatMessage['meta'], content: string, read: ToolCall[]): ChatMessage['meta'] {
  if (!meta) return meta
  const next = { ...meta }
  if (Array.isArray(next.anthropic_content)) {
    const blocks = (next.anthropic_content as any[]).filter((b) => b?.type !== 'text')
    // Thinking first, as the API asks; then the words; then the calls.
    const at = blocks.findIndex((b) => b?.type !== 'thinking' && b?.type !== 'redacted_thinking')
    if (content) blocks.splice(at < 0 ? blocks.length : at, 0, { type: 'text', text: content })
    for (const c of read) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: argsObject(c.arguments) })
    next.anthropic_content = blocks
  }
  // Gemini's parts carry signatures for what it wrote: the reply is rebuilt from the message instead (gemini.ts).
  delete next.gemini_parts
  return Object.keys(next).length ? next : undefined
}

/**
 * A provider's stream with the calls its model wrote as text read into real ones (see above). Without tools in the
 * request, the markup only leaves the text: there is nothing it could call.
 */
export async function* readingSpelledCalls(events: AsyncIterable<StreamEvent>, req: Pick<ChatRequest, 'tools' | 'toolChoice'>): AsyncGenerator<StreamEvent> {
  const calling = req.toolChoice !== 'none' && (req.tools?.length ?? 0) > 0
  // The text streamed so far, where its scan goes on from, what of it was shown, and the ids given to calls read in it.
  let raw = ''
  let from = 0
  let shown = ''
  let openTail: string | undefined
  const ids: string[] = []
  for await (const ev of events) {
    if (ev.type === 'text') {
      raw += ev.delta
      // Do not rescan a growing payload on every token. Carry just enough
      // of the delimiter across chunk boundaries, then parse the block once.
      if (openTail !== undefined) {
        const chunk = openTail + ev.delta
        if (!chunk.includes(TOOL_CALL_CLOSE)) {
          openTail = chunk.slice(1 - TOOL_CALL_CLOSE.length)
          continue
        }
        openTail = undefined
      }
      const s = scan(raw, false, from)
      if (s.waitingForClose) openTail = raw.slice(1 - TOOL_CALL_CLOSE.length)
      const text = s.parts.join('')
      if (text) {
        shown += text
        yield { type: 'text', delta: text }
      }
      if (calling) {
        for (const c of s.calls) {
          const callId = id('call')
          ids.push(callId)
          yield { type: 'tool_call', id: callId, name: c.name }
        }
      }
      from = s.stop
      continue
    }
    if (ev.type !== 'done') {
      yield ev
      continue
    }
    const s = scan(ev.message.content, true)
    // What was held back at the end and turned out to be words (a «<» the reply ended on) is shown before it closes.
    const visible = s.parts.join('')
    if (raw && visible.length > shown.length && visible.startsWith(shown)) yield { type: 'text', delta: visible.slice(shown.length) }
    if (!s.blocks) {
      yield ev
      continue
    }
    // Prefer the provider's structured calls. An echo in the text channel
    // must never perform the same action twice. An interlude has no tools.
    // A block surrounded by prose can be an example in an explanation.
    if (calling && s.qwen.length && !ev.message.toolCalls?.length && !s.calls.length && !visible.trim()) {
      for (const block of s.qwen) {
        const call = readQwen(block, req.tools)
        if (call) s.calls.push(call)
        else s.unread++
      }
    }
    const native = ev.message.toolCalls
    const echoes = native?.length && s.calls.length ? new Set(native.map(callKey)) : undefined
    const read: ToolCall[] = []
    if (calling) for (const [index, c] of s.calls.entries()) {
      if (echoes?.has(callKey(c))) continue
      const callId = ids[index] ?? id('call')
      read.push({ id: callId, ...c })
      if (!ids[index]) yield { type: 'tool_call', id: callId, name: c.name }
    }
    const content = joined(s.parts)
    const toolCalls = [...(ev.message.toolCalls ?? []), ...read]
    yield {
      ...ev,
      finishReason: read.length && ev.finishReason === 'stop' ? 'tool_calls' : ev.finishReason,
      message: { ...ev.message, content, toolCalls: toolCalls.length ? toolCalls : undefined, meta: replayable(ev.message.meta, content, read) },
      ...(calling && s.unread ? { unread: s.unread } : {}),
    }
  }
}
