import type { App } from '../app.ts'
import type { Agent } from '../agents/agents.ts'
import { ChatHand } from '../agents/chat-hand.ts'
import { inViewRoom } from '../agents/in-view.ts'
import { systemPrompt } from '../agents/prompt.ts'
import { withHers } from '../agents/relief.ts'
import { contextBudget, fixedTokens, forWindow, historyTokens } from '../agents/window.ts'
import { freezeMemory, memorySection, skillsSection } from '../memory/snapshot.ts'
import type { ChatRequest, ModelInfo, ProviderConfig, ReasoningLevel } from '../providers/types.ts'
import { atHand, howAtHand, type AtHand } from '../tools/at-hand.ts'
import { chatSpecs } from '../tools/chat-specs.ts'
import { toolsFor } from '../tools/registry.ts'
import { specs } from '../tools/types.ts'
import { log } from '../util.ts'
import { bankCarried } from './bank-context.ts'
import { isBeside } from './companion-there.ts'
import { savesBattery } from './means.ts'
import { modelHome, openProgram } from './model-home.ts'

/*
 * What her next message will need read, read before it comes.
 *
 * Nearly all of a request is known before she has said a word: who Faro is, what it has at hand, what was said. Most
 * engines on her own computer keep in mind only the last thing they read, so each time Faro has worked by itself her
 * chat is read again from the start, for ten or twenty seconds, and that used to be while she looked at an empty
 * screen. It is read when she opens the chat, or at her first key at the latest.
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
  signal?: AbortSignal
}

/**
 * What the conversation's next request says before her words: the same, to the letter, as its turn will say it
 * (agents/runtime.ts), or none of it is of any use. Nothing when that turn has to fold the conversation first.
 */
export async function beginning(app: App, { agent, info, conversationId, hand, reasoning, signal }: Omit<Reading, 'cfg'>): Promise<ChatRequest | undefined> {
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
  const budget = contextBudget(app, info, fixedTokens(system, toolSpecs) * weight)
  const history = chat ? forWindow(await app.conversations.providerHistory(chat, vision, Infinity, agent.provider, 'work', new Map(), inViewRoom(budget)), info) : []
  if (historyTokens(history) * weight > budget) return undefined
  const incognito = !!chat?.incognito
  return {
    model: agent.model,
    system,
    messages: [...history, { role: 'user', content: '…' }],
    tools: chatSpecs(toolSpecs, {
      storeWeb: app.storeWeb, attachments: app.conversations.hasAttachments(conversationId), incognito, privateSearch: app.db.setting('web.privateSearchOnly', false),
      parallelWork: hand.how !== 'beside' && agent.role === 'main' && !incognito && !bank,
    }),
    reasoning,
    cacheKey: `agent:${agent.id}`, agentId: agent.id, userId: app.installId, host: app.host,
    chat: conversationId, ahead: true, withinMs: WITHIN_MS, signal,
  }
}

export async function read(app: App, reading: Reading): Promise<void> {
  const request = await beginning(app, reading)
  if (!request || reading.signal?.aborted || app.runtime.isRunning(reading.conversationId)) return
  // Only its beginning is wanted: the answer is let go of at its first word.
  for await (const _ of app.providers.get(reading.agent.provider).chat(request, reading.cfg)) break
}

const underWay = new WeakMap<App, string>()

/** She has opened a chat, or is `writing` in it. Only for an engine that has nobody else to see to whose turn it is. */
export async function readAhead(app: App, conversationId: string, writing: boolean): Promise<void> {
  const chat = app.conversations.find(conversationId)
  if (chat?.kind !== 'chat' || app.runtime.isPaused() || app.runtime.isRunning(conversationId) || isBeside(app, conversationId)) return
  const agent = chat.incognito ? withHers(app, app.agents.get(chat.agentId)) : app.agents.get(chat.agentId)
  const [cfg, info] = await Promise.all([app.providers.config(agent.provider), app.providers.modelInfo(agent.provider, agent.model).catch(() => undefined)])
  const turns = app.providers.turnsOf(agent.provider, cfg, info)
  if (!turns?.hasToRead(conversationId, writing) || underWay.get(app) === conversationId || (!writing && savesBattery(app, agent))) return
  underWay.set(app, conversationId)
  // Its program may be closed: opened at her first key, it is up by the time she has said what she wants.
  if (writing) void openProgram(app, modelHome(app, agent, cfg.baseUrl))
  try {
    await read(app, { agent, cfg, info, conversationId, hand: new ChatHand(app, chat, () => ({ provider: agent.provider, info })), reasoning: app.runtime.reasoningFor(agent, info, false) })
  } catch (e: any) {
    log.info('a chat could not be read ahead:', e?.message ?? e)
  } finally {
    if (underWay.get(app) === conversationId) underWay.delete(app)
  }
}
