import type { App } from '../app.ts'
import type { Agent } from '../agents/agents.ts'
import { ChatHand } from '../agents/chat-hand.ts'
import { systemPrompt } from '../agents/prompt.ts'
import { withHers } from '../agents/relief.ts'
import { contextBudget, FITS_SHARE, fixedTokens, forWindow, historyTokens } from '../agents/window.ts'
import { freezeMemory, memorySection, skillsSection } from '../memory/snapshot.ts'
import type { ChatRequest, HowFar, ModelInfo, ProviderConfig, ReasoningLevel } from '../providers/types.ts'
import { atHand, howAtHand, type AtHand } from '../tools/at-hand.ts'
import { chatSpecs } from '../tools/chat-specs.ts'
import { toolsFor } from '../tools/registry.ts'
import { specs } from '../tools/types.ts'
import { bus } from '../bus.ts'
import { log } from '../util.ts'
import { bankCarried } from './bank-context.ts'
import { isBeside } from './companion-there.ts'
import { ownModel, savesBattery } from './means.ts'
import { modelHome, openProgram } from './model-home.ts'

/*
 * What her next message will need read, read before it comes.
 *
 * Nearly all of a request is known before she has said a word: who Faro is, what it has at hand, what was said. An
 * engine on her own computer keeps in mind only the last thing it read, or the last few, so once Faro has worked by
 * itself, or the older part of a chat has become a summary, that chat is read again from the start: ten or twenty
 * seconds, a minute and more for a long one, and that used to be while she looked at an empty screen. It is read when
 * she opens the chat, at her first key at the latest, and as soon as a summary has taken its place. What still has to
 * be read while she waits is told as it goes, by the engines that say it.
 */

/** Longer than this and her message may as well ask for it itself. */
const WITHIN_MS = 5 * 60_000

interface Reading {
  agent: Agent
  cfg: ProviderConfig
  info: ModelInfo | undefined
  conversationId: string
  hand: AtHand
  reasoning: ReasoningLevel
  /** She is writing in it, or speaking to it; otherwise she only has it before her. */
  writing: boolean
  signal?: AbortSignal
}

/**
 * What the conversation's next request says before her words: the same, to the letter, as its turn will say it
 * (agents/runtime.ts), or none of it is of any use. `fits`: that turn will not have to fold the conversation first.
 */
async function beginning(app: App, { agent, info, conversationId, hand, reasoning, signal }: Omit<Reading, 'cfg' | 'writing'>): Promise<{ request: ChatRequest; fits: boolean }> {
  const chat = app.conversations.find(conversationId)
  const vision = info?.vision ?? false
  const tools = atHand(hand, toolsFor(app, agent), info)
  const bank = bankCarried(app.db, conversationId)
  const frozen = chat
    ? freezeMemory(app, chat, agent, tools, app.conversations.lastActivity(conversationId), true)
    : { text: memorySection(app, agent, { bank }).text, skills: skillsSection(app, agent, tools, bank) }
  const system = systemPrompt(app, agent, tools, frozen.text, frozen.skills, { conversationId, bank, hand: howAtHand(hand, info) })
  const toolSpecs = specs(tools, app.host)
  const weight = app.runtime.weighs(agent)
  const budget = contextBudget(info, fixedTokens(system, toolSpecs) * weight)
  const history = chat ? forWindow(await app.conversations.providerHistory(chat, vision, Infinity, agent.provider, 'work', new Map(), budget), info) : []
  const incognito = !!chat?.incognito
  return {
    fits: historyTokens(history) * weight <= budget,
    request: {
      model: agent.model,
      system,
      messages: history,
      tools: chatSpecs(toolSpecs, {
        storeWeb: app.storeWeb, attachments: app.conversations.hasAttachments(conversationId), incognito, privateSearch: app.db.setting('web.privateSearchOnly', false),
        parallelWork: hand.how !== 'beside' && agent.role === 'main' && !incognito && !bank,
      }),
      reasoning,
      cacheKey: `agent:${agent.id}`, agentId: agent.id, userId: app.installId, host: app.host,
      chat: conversationId, signal,
    },
  }
}

export async function read(app: App, reading: Reading): Promise<void> {
  const { request, fits } = await beginning(app, reading)
  if (!fits || reading.signal?.aborted || app.runtime.isRunning(reading.conversationId)) return
  // Only its beginning is wanted. A service is let go of at its first word; an engine of hers is asked for one word and
  // ends by itself, since what it keeps of a request that was cut is its own affair.
  const hers = ownModel(reading.agent)
  const { conversationId } = reading
  const asked: ChatRequest = {
    ...request, messages: [...request.messages, { role: 'user', content: '…' }],
    ahead: reading.writing ? 'writing' : 'looking', withinMs: WITHIN_MS, ...(hers ? { maxTokens: 1 } : {}),
    // Her message came while it was being read, and waits for it.
    onMove: tellHowFar((read) => {
      if (app.runtime.isRunning(conversationId)) bus.publish({ type: 'message.delta', conversationId, messageId: 'ahead', kind: 'reading', delta: '', read })
    }),
  }
  for await (const _ of app.providers.get(reading.agent.provider).chat(asked, reading.cfg)) if (!hers) break
}

/** How a chat's next turn will ask its model. Nothing for one whose turns say something else: the panel's. */
async function chatOf(app: App, conversationId: string) {
  const chat = app.conversations.find(conversationId)
  if (chat?.kind !== 'chat' || isBeside(app, conversationId)) return undefined
  const agent = chat.incognito ? withHers(app, app.agents.get(chat.agentId)) : app.agents.get(chat.agentId)
  const [cfg, info] = await Promise.all([app.providers.config(agent.provider), app.providers.modelInfo(agent.provider, agent.model).catch(() => undefined)])
  return { agent, cfg, info, conversationId, hand: new ChatHand(app, chat, () => ({ provider: agent.provider, info })), reasoning: app.runtime.reasoningFor(agent, info, false) }
}

/**
 * What her chat's model has in mind of it since its last answer, for something to be asked at its end: a summary of
 * its older part (memory/reflect.ts), which an engine of hers would otherwise read whole again to write it.
 */
export async function inMind(app: App, conversationId: string): Promise<{ request: ChatRequest; cfg: ProviderConfig; provider: string } | undefined> {
  const chat = await chatOf(app, conversationId)
  if (!chat) return undefined
  const { request } = await beginning(app, chat)
  const weighs = (fixedTokens(request.system, request.tools) + historyTokens(request.messages)) * app.runtime.weighs(chat.agent)
  if (chat.info?.context && weighs > chat.info.context * FITS_SHARE) return undefined
  return { request, cfg: chat.cfg, provider: chat.agent.provider }
}

/** With less than this left to read there is nothing to tell: the words would be gone before they are read. */
const WORTH_TELLING_MS = 3_000

/** Tells, from 0 to 1, how much of what a model of hers has to read before it answers it has read. */
export function tellHowFar(tell: (read: number) => void): (far?: HowFar) => void {
  let told: number | undefined
  return (far) => {
    if (!far || far.of <= far.kept) return
    const read = Math.floor((far.read - far.kept) / (far.of - far.kept) * 100) / 100
    const left = read > 0 ? far.ms / read * (1 - read) : 0
    if (told === undefined ? left < WORTH_TELLING_MS : read <= told) return
    tell(told = read)
  }
}

const underWay = new WeakMap<App, string>()

/**
 * She has opened a chat, or is `writing` in it; or its beginning has just `changed`, since a summary took the place of
 * its older part. Only for an engine of hers.
 */
export async function readAhead(app: App, conversationId: string, writing: boolean, changed = false): Promise<void> {
  if (app.runtime.isPaused() || app.runtime.isRunning(conversationId)) return
  const chat = await chatOf(app, conversationId)
  if (!chat) return
  const { agent, cfg, info } = chat
  const turns = app.providers.turnsOf(agent.provider, cfg, info)
  if (changed) turns?.forget(conversationId)
  if (!turns?.hasToRead(conversationId, writing) || underWay.get(app) === conversationId || (!writing && savesBattery(app, agent))) return
  underWay.set(app, conversationId)
  // Its program may be closed: opened at her first key, it is up by the time she has said what she wants.
  if (writing) void openProgram(app, modelHome(app, agent, cfg.baseUrl))
  try {
    await read(app, { ...chat, writing })
  } catch (e: any) {
    log.info('a chat could not be read ahead:', e?.message ?? e)
  } finally {
    if (underWay.get(app) === conversationId) underWay.delete(app)
  }
}
