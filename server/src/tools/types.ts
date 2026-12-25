import type { App } from '../app.ts'
import type { Agent, ToolGroup } from '../agents/agents.ts'
import type { Action } from '../gate/policy.ts'
import type { ImagePart, ToolSpec } from '../providers/types.ts'
import type { VisualPayload } from './visual-schema.ts'
import { toolEffect, toolNext, toolOutcome, unconfirmed, type ToolEffect, type ToolNext, type ToolOutcome } from '../../../shared/tool-outcome.ts'

export interface ToolContext {
  wakeCapture?: import('../services/attention.ts').WakeCapture
  /** Host-owned activation of the one-shot watch whose news this run is handling. */
  watchOnce?: string
  app: App
  agent: Agent
  conversationId: string
  runId: string
  parallelWork?: (command: import('./parallel-work.ts').TeamCommand) => Promise<ToolResult>
  /**
   * A step beside her, over what she has in front (tools/computer.ts panelTools): the process it works in, what the
   * model had read there when it chose it, where the keyboard was for one that has no other place, what is waited for
   * right before it acts, and what is told of the window after (`asMeant`: whether it went so). Set by the tool
   * itself, never by a model.
   */
  onScreen?: {
    pid?: number
    heard?: { numbering?: number; marks: Map<number, string> }
    keyboard?: { window?: number; element?: number; writes: boolean }
    recheck?: () => Promise<void>
    left?: (state: unknown, asMeant: boolean) => import('../agents/companion.ts').Glimpse
  }
  /** Present only on a search command dispatched directly by the host for this human message. */
  commandMessageId?: string
  commandInstanceUrl?: string
  /** The message and the call of this search of a chat: if it waits for her yes, its result goes in that same step. */
  researchCall?: { messageSeq: number; callId: string }
  signal: AbortSignal
  /** 0 for a turn of the agent's own; more for a run inside another one. */
  depth: number
  /** Last authenticated mac/iphone message actually consumed by this turn. Never supplied by a tool/model. */
  humanMessageId?: string
  /** An incorporated correction, authenticated answer or retry before any tool ran, or the order a turn goes on with after she did her part. Ordinary work only, never payment intent. */
  workMessageId?: string
  /** The message that opened this turn: what it works for is kept there (tools/request-scope.ts noteOrder). */
  openedBy?: string
  /**
   * The message of hers this chat goes by while she is in it, also in a turn that goes on from what she decided or gave
   * back. It says that somebody waits for the answer, and is never authority for actions or payments.
   */
  attendedBy?: string
  /** Shared only by this supervisor and its temporary readers, after policy checks. */
  researchReads?: import('./research-reads.ts').ResearchReads
  /** Stable original instruction/task occurrence, including continuations; prevents a second uncertain charge. */
  paymentIntentId?: string
  /** Supplied by the scheduler, never by model output. */
  routineRef?: import('../agents/queue-store.ts').RoutineRef
  /** True once this run has read untrusted content (web pages, emails, MCP output). */
  tainted: boolean
  /**
   * Outside content reached this turn with her words or after them: a document on her message (or on one taken in
   * while it worked), a tainted notice in its <contexto>, the result of an approved step, or a tool of this turn that
   * returned some. `tainted` says it of the whole conversation, for good; this is
   * what a guard that acts only on her own untainted request reads (tools/self.ts readOutsideThisTurn). Set by the
   * runtime (agents/runtime.ts), never from a tool's arguments.
   */
  readOutside?: boolean
  /** A direct grant is live for this one invocation. It cannot be serialized or supplied by tool arguments. */
  grant?: { approvalId: string | null; ruleId: string | null; current?: () => boolean }
  /** What was described and judged; run() must act on exactly this (same site, same amount). */
  action?: import('../gate/policy.ts').Action
  /** The step under way in the browser. `reached`: whether it may have done its work on the page (tools/browser.ts act); while it is false, a failure left nothing done. */
  step?: { reached?: boolean }
  /** Handoff and verification reads never reopen a page that disappeared while being checked. */
  browserNoReopen?: boolean
  /** This handoff is her one retry of a rejected verification (browser_verification reloaded the page). Never read from model arguments. */
  verificationRetry?: boolean
  /** A scheduled task, with nobody watching the screen. */
  background?: boolean
  /**
   * This turn is part of something Faro started by itself (a routine, a look, what followed one of those), not of a
   * message or a decision of hers: what started it (agents/runtime.ts unattended).
   */
  alone?: import('../services/pass.ts').UnattendedKind
  /** A proactive background pass (the vigía, a check): it only looks (gate/background.ts). */
  pass?: boolean
  /** Tool groups this run may use (a routine's tasks.cap); undefined = the agent's own. */
  cap?: string[]
  /**
   * What this run works on came from an incognito chat (a routine set there): nothing of it is kept, as in the
   * incognito chat itself.
   */
  incognito?: boolean
  /**
   * What waits behind this turn in its conversation that it will read, or give way to, at its next step: words of
   * hers, or other work (a task whose hour came, a step she approved). A step that only lets time pass ends for it
   * (tools/core.ts wait). Set by the runtime, never from a tool's arguments.
   */
  waitsBehind?: () => 'her' | 'work' | 'helpers' | undefined
}

/**
 * A question only Faro's code may put to her, because her yes to it does something a model's wording must not be
 * able to steer (installing software on her Mac). The runtime ends the turn with exactly `text` as the agent's
 * reply — no words of the model after the step — and tells `asked` which message carries it, so the tool can tie
 * her answer to that message and to nothing else (agents/runtime.ts putQuestion).
 */
export interface ToolQuestion {
  /** What is being asked, as a fixed word kept on the message (meta.question): a yes right after it is its answer. */
  kind: string
  text: string
  asked: (message: { id: string; seq: number }) => void
}

export interface ToolResult {
  /** No search index could answer this turn. Reading a verified URL remains available. */
  searchUnavailable?: true
  /**
   * The step ended before its time for what waits behind the turn (tools/core.ts wait). If the turn cannot take that
   * in itself (her words in a routine's run, another task's hour), its round ends there, what waits gets its turn now,
   * and the work goes on after it (agents/runtime.ts).
   */
  gaveWay?: true
  /** Transient web_fetch receipt for a single direct read. Never taken from page text. */
  pageRedirect?: { from: string; to: string }
  reachResult?: true
  researchSources?: import('../../../shared/articles.ts').ResearchSource[]
  content: string
  /** What it showed of her screen, for this turn alone: the conversation keeps `content` (agents/runtime.ts). */
  seen?: import('../agents/companion.ts').Glimpse
  /** Host-only revision of a skill read. Kept with the receipt, removed before replaying messages to any model. */
  skillRead?: { skillId: string; path: string; hash: string }
  /** Host/tool evidence, not inferred from model prose. Stored and sent to every client with the receipt. */
  outcome?: ToolOutcome
  /**
   * What the step reached: `observed` = a change was seen, never «it did what you wanted»;
   * `unknown` = it may have been sent and could not be checked. Absent is legacy/unspecified, never proof of success.
   */
  effect?: ToolEffect
  /** Host-only: whether the step was to change something outside Faro (agents/step-guards.ts changesOutside). Absent when it never got to be one. */
  acts?: boolean
  /** What must happen next (observe before repeating, ask the person, report…). Absent = not declared. */
  next?: ToolNext
  /** Screenshots and other images the model should see (only sent to vision models). */
  images?: ImagePart[]
  /** Marks the run as having read untrusted content. */
  tainted?: boolean
  /** What it returns was written from an incognito chat: the rest of the run keeps nothing. */
  incognito?: boolean
  /**
   * What it returns carries of her bank data (1 balances, 2 movements): the conversation carries it from then on, and
   * what is written from there goes only to an agent with that access (services/bank-context.ts).
   */
  bank?: number
  /** Shown to the person in the chat (e.g. a generated image) but not sent to the model. */
  attachments?: ImagePart[]
  /** A validated chart board or slide deck drawn in the chat (stored in the tool message's meta.visual). */
  visual?: VisualPayload
  /** Its light was left on something of her screen: that can be the whole answer, as a chart can. */
  pointed?: true
  /**
   * Pictures of what the agent has in front of it (its browser's page, an app's window) that `visual` keeps for her
   * (stored in meta.captures): when a turn saw a key on that page they leave with the screenshots it took.
   */
  captures?: string[]
  /**
   * Ends the turn: the next model call goes without tools and its sentence closes the turn (agents/runtime.ts).
   * A browser handoff that outlived its short wait sets it: the person holds the window, and her «Listo, sigue»
   * continues the agent in a turn of its own (services/handoff.ts).
   */
  endTurn?: boolean
  /** Built only by plan_check from the saved row and a single authenticated request. */
  watchConfirmation?: string
  /** The turn ends on this question, written by code (ToolQuestion). */
  question?: ToolQuestion
  /**
   * The site Faro's browser was on in this step, as the browser reported it (its origin; never the page's words). Kept
   * with the step (meta.page): what services/own-activity.ts reads as Faro's own visits.
   */
  page?: string
  /** The comments of Reddit that it shows, to open each one as it was read. */
  redditComments?: import('./reddit-citations.ts').CitedComment[]
  /** What a general search got from Reddit, or why it got nothing: a helper keeps it with its work. */
  redditNote?: string
  /**
   * Verified result URLs returned by a successful `web_search` (citations or search-engine links only; never errors,
   * denials or LLM prose). Stored in `meta.searchUrls` so provenance only trusts real search-engine results.
   */
  searchUrls?: string[]
  helpers?: import('../../../shared/helpers.ts').HelperView[]
}

/** Old clients only recognize textual failure prefixes. Keep them truthful alongside the optional contract. */
export function toolResultMessage(result: ToolResult): { content: string; meta?: Record<string, unknown> } {
  const outcome = toolOutcome(result.outcome)
  const effect = toolEffect(result.effect)
  const next = toolNext(result.next)
  const prefix = outcome && unconfirmed(result) ? 'No pude confirmar el resultado de este paso. ' : outcome === 'blocked' ? 'No pude completar este paso. ' : ''
  // Existing consumers use Error as their failure marker; preserve it when the tool already returned one.
  const content = prefix && !result.content.startsWith(prefix) ? /^Error\b/.test(result.content) ? `${result.content}\n${prefix.trim()}` : prefix + result.content : result.content
  const meta = {
    ...(result.reachResult ? { reachResult: true } : {}),
    ...(result.researchSources ? { researchSources: result.researchSources } : {}),
    ...(result.skillRead ? { skillRead: result.skillRead } : {}),
    ...(result.visual ? { visual: result.visual } : {}),
    ...(result.captures?.length ? { captures: result.captures } : {}),
    ...(outcome ? { outcome } : {}),
    ...(effect ? { effect } : {}),
    ...(next ? { next } : {}),
    ...(typeof result.page === 'string' && result.page ? { page: result.page } : {}),
    ...(result.redditComments ? { redditComments: result.redditComments } : {}),
    ...(result.helpers?.length ? { helpers: result.helpers } : {}),
    ...(Array.isArray(result.searchUrls) && result.searchUrls.length ? { searchUrls: result.searchUrls } : {}),
  }
  return { content, ...(Object.keys(meta).length ? { meta } : {}) }
}

export interface Tool<A = any> {
  name: string
  group: ToolGroup
  description: string
  parameters: Record<string, unknown>
  /**
   * Reading and tidying its own skills is not an action: it never asks. Honoured only for the three skill tools
   * (skills/tools.ts isSkillTool compares by identity): a plugin or MCP tool saying it is ignored.
   */
  quiet?: true
  /**
   * Arguments that carry a secret (a provider's key the agent fetched for her). The call runs with them and is kept
   * without them: the history, the apps and what a provider replays only ever hold the mask (secret-args.ts), and a
   * call that carries one never waits on an approval card, which would keep its arguments on disk.
   */
  secretArgs?: readonly string[]
  /**
   * Words of its description and parameters that name the Mac, each with the words a Faro Server base (App.host) reads
   * in their place (specs): there the agent is told of the base it runs on.
   */
  onBase?: readonly (readonly [mac: string, base: string])[]
  /** The connector it is of; `looks`: Faro may look with it when it works by itself, or has yet to ask her (services/connector-looks.ts); `reads`: it only reads, as its connector says. */
  connector?: { name: string; looks?: 'yes' | 'ask'; reads?: boolean }
  /**
   * How long one call may take, in ms, when that is not every tool's limit (tools.timeoutMs): a pause lasts what was
   * asked, a connector what its hub waits (services/mcp.ts). Always Faro's own number: nothing a plugin or an MCP
   * server says sets it.
   */
  lasts?(args: A): number
  /** Server-side description of the effect; this, not the model's words, is what approvals show. */
  describe(args: A, ctx: ToolContext): Action | Promise<Action>
  run(args: A, ctx: ToolContext): Promise<ToolResult>
}

export function obj(properties: Record<string, unknown>, required: string[] = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

export const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra })
export const num = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'number', description, ...extra })
export const bool = (description: string) => ({ type: 'boolean', description })

/** The ordered tool definitions supplied to provider adapters; on a Faro Server base (`host`), in its words (Tool.onBase). */
export function specs(tools: Tool[], host: App['host'] = 'app'): ToolSpec[] {
  return tools.map(({ name, description, parameters, onBase }) => {
    if (host !== 'server' || !onBase?.length) return { name, description, parameters }
    const words = (value: unknown): unknown =>
      typeof value === 'string' ? onBase.reduce((text, [mac, base]) => text.replaceAll(mac, base), value)
        : Array.isArray(value) ? value.map(words)
          : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, words(v)]))
            : value
    return { name, description: words(description) as string, parameters: words(parameters) as Record<string, unknown> }
  })
}

export function defineTool<A>(tool: Tool<A>): Tool<A> {
  return tool
}

export class ToolError extends Error {}

/**
 * A test run (FARO_DISABLE_HOME_SEARCH=1, test/hermetico.mjs) never searches this computer's own home folder, Spotlight
 * or Photos library: the real searchers throw this instead, and no search turns it into a quiet «no respondió».
 */
export class RealSearchRefused extends Error {}

export function refuseRealSearch(what: string): void {
  if (process.env.FARO_DISABLE_HOME_SEARCH === '1') throw new RealSearchRefused(`${what} is never searched in a test run (FARO_DISABLE_HOME_SEARCH=1): put the test's own in its place.`)
}
