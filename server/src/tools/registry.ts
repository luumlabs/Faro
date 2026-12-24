import { inMacAppSandbox } from '../host-paths.ts'
import { parallelWork } from './parallel-work.ts'
import { readSections } from './read-sections.ts'
import { localSandboxAvailable, sandboxMissing } from './seatbelt.ts'
import { bankConnector, moneyConnector } from '../services/mcp-money.ts'
export { moneyConnector } from '../services/mcp-money.ts'
import { CALL_MAX_MS, McpCallBlocked, McpCallUnverified } from '../services/mcp.ts'
import { defineTool, ToolError, type Tool } from './types.ts'
import { withRetryVerification } from './effects.ts'
import { coreTools } from './core.ts'
import { skillTools } from '../skills/tools.ts'
import { productSearch, webTools } from './web.ts'
import { browserTools } from './browser.ts'
import { macTools, appTools, shellTools } from './mac.ts'
import { findFilesTool } from './find-files.ts'
import { guestDesktopTools } from './guest-desktop.ts'
import { guestSocket } from '../headless/desktop.ts'
import { INTERNAL_CALENDAR_TOOLS } from './calendar.ts'
import { appleTools } from './apple.ts'
import { createTools, pluginTier } from './create.ts'
import { visualTools } from './visuals.ts'
import { paymentResult } from './payment-result.ts'
import { paymentTrust } from './payment-trust.ts'
import { purchaseAuthorize } from './purchase.ts'
import { preferenceTools } from './preferences.ts'
import { selfTools } from './self.ts'
import { protonTools } from './proton.ts'
import { providerTools } from './provider-connect.ts'
import { vaultManage, vaultAccounts, vaultPrepareAccount } from './vault-manage.ts'
import { vaultImportFile } from './vault-import.ts'
import { conversationTools } from './conversation-tools.ts'
import { attachmentTools } from './attachments.ts'
import { noteHerCodes } from './her-codes.ts'
import type { App } from '../app.ts'
import type { Agent } from '../agents/agents.ts'
import { say } from '../i18n/index.ts'
import { mayReceiveBank } from '../services/bank-context.ts'
import { mayLook } from '../services/connector-looks.ts'
import { outboundLeak } from '../gate/privacy.ts'
import { sha256, stableJson } from '../util.ts'

/**
 * What a plugin or MCP tool will receive, one row per argument and nothing cut: the approval must show all of
 * it (a mail body or a bank account in the 401st character is still sent). Only absurd sizes are shortened, and
 * the row says so.
 */
export function argumentRows(args: Record<string, unknown>, schema?: Record<string, unknown>): Record<string, string> {
  const props = (schema?.properties ?? {}) as Record<string, { title?: unknown }>
  const rows: Record<string, string> = {}
  for (const [key, value] of Object.entries(args ?? {})) {
    if (value === undefined) continue
    const title = props[key]?.title
    const label = typeof title === 'string' && title.trim() ? title.trim() : key
    let text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    if (text.length > 20_000) text = `${text.slice(0, 20_000)}\n… (y ${text.length - 20_000} caracteres más)`
    rows[rows[label] === undefined ? label : key] = text
  }
  return rows
}

/** "create_page", "API-post-search", "getUser" → "create page", "post search", "get user": an approval says what, not an identifier. */
export function toolWords(name: string): string {
  return name.replace(/^API[-_]/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase() || name
}

// The skill tools sit right after the core ones: their place in this order is part of every agent's cached prefix.
const STATIC: Tool[] = [...coreTools, readSections, parallelWork, ...conversationTools, ...skillTools, ...webTools, ...browserTools, paymentResult, paymentTrust, purchaseAuthorize, ...preferenceTools, ...selfTools, ...providerTools, ...protonTools, vaultManage, vaultAccounts, vaultPrepareAccount, vaultImportFile, ...macTools, findFilesTool, ...appTools, ...appleTools, ...createTools, ...visualTools, ...shellTools, ...attachmentTools]

export { pluginTier }

/**
 * What a plugin or a connector answers is its own text, never one of Faro's receipts. The line she reads in the
 * conversation tells those receipts apart by how they begin («Le pedí permiso a tu persona para…», «Tu persona dijo
 * que no»…), so an outside answer that begins like one is given a plain lead: it reads as the service's words.
 */
const OWN_RECEIPT = /^\s*(?:Le pedí permiso a tu persona|Tu persona dijo que no|No hubo respuesta a tiempo|Bloqueado por una regla|Tu persona te devolvió el control)/
export function outsideText(text: string): string {
  return OWN_RECEIPT.test(text) ? `Respuesta del servicio: ${text.trimStart()}` : text
}

function pluginTools(app: App): Tool[] {
  const used = new Set<string>()
  const alias = (slug: string, tool: string) => {
    const base = `plugin__${slug.replace(/-/g, '_')}__${tool}`
    let name = base.slice(0, 64)
    for (let i = 2; used.has(name); i++) { const suffix = `_${i}`; name = base.slice(0, 64 - suffix.length) + suffix }
    used.add(name)
    return name
  }
  return app.plugins
    .list()
    .filter((p) => p.enabled)
    .flatMap((p) =>
      p.tools.map((t) =>
        withRetryVerification(defineTool<Record<string, unknown>>({
          name: alias(p.slug, t.name),
          group: 'plugins',
          description: `[${p.name}] ${t.description}`,
          parameters: t.parameters,
          // The risk is what the agent declared when it wrote the plugin; with internet, a tool can send its arguments
          // anywhere, so it counts as an external effect (asked in «Pregúntame antes», like sending), whatever it said.
          describe: (args) => ({ tool: `plugin__${p.slug}__${t.name}`, category: 'plugins', tier: pluginTier(t.risk, p.network), title: say('registry.usarToolwordsDeName', { toolWords: toolWords(t.name), name: p.name }), details: argumentRows(args, t.parameters) }),
          async run(args, ctx) {
            const r = await app.plugins.run(p.slug, t, args, ctx.signal)
            return { content: outsideText(r.text), tainted: p.network }
          },
        })),
      ),
    )
}

/**
 * How the gate weighs a connector's tool from its verified effects: reading is tier 0; a change to the
 * person's own things that destroys nothing and reaches no one (moving or labelling mail) is tier 1, like
 * organizing; sending, publishing or deleting is tier 2; a payments connector's actions are money (tier 3).
 */
export function mcpTier(t: { readOnly: boolean; destructive?: boolean; openWorld?: boolean }, money: boolean): 0 | 1 | 2 | 3 {
  if (money) return 3
  if (t.readOnly) return 0
  return t.destructive === false && t.openWorld === false ? 1 : 2
}

/** Connectors of the catalog that are her own mail. */
const MAIL_CONNECTORS = new Set(['gmail', 'outlook', 'google-workspace-local'])

/**
 * Whether a connector's tool reads her mail: Faro's own Proton tools that do, or a tool of a mail connector named
 * after mail. What it answers may carry a one-time code sent to her (tools/her-codes.ts).
 */
export function readsHerMail(t: { bundledProton: boolean; name: string }, server: { catalogId?: string | null } | undefined): boolean {
  if (t.bundledProton) return t.name === 'proton_mail_read' || t.name === 'proton_mail_search'
  return MAIL_CONNECTORS.has(server?.catalogId ?? '') && /mail|message|thread|inbox/i.test(t.name)
}

/** Who a mail says it is from, as a connector writes it: a From line, or an object with the address. */
function senderIn(from: unknown): string | undefined {
  const one = Array.isArray(from) ? from[0] : from
  if (typeof one === 'string') return one
  const o = one && typeof one === 'object' ? (one as Record<string, any>) : undefined
  const address = o?.address ?? o?.email ?? o?.emailAddress?.address ?? o?.text
  return typeof address === 'string' ? address : undefined
}

/** Who a mail is from and to, and when: never its words. */
const NOT_WORDS = /^(?:from|sender|to|cc|bcc|reply|date|u?ids?|size|timestamp|mod_?seq|seq(?:_?(?:no|num|uence))?|uid_?(?:validity|next)|etag|change_?key)/i
/** What a connector says of the mail itself, not in it: its ids, its dates, its size («historyId», «threadID», «imapUid», «internalDate», «received_at»). */
const ABOUT_THE_MAIL = /(?<=[a-z\d])(?:(?:Uid|UID|Id|ID)s?|Date|At|Time|Size|ModSeq|Seq(?:No|Num)?)$|[_-](?:u?ids?|U?IDS?|date|DATE|at|AT|time|TIME|size|SIZE|mod_?seq|MOD_?SEQ|seq(?:_?(?:no|num))?|uid_?validity)$/

/**
 * The mails a connector's answer holds, each with its sender (its own `from` or `sender`, or the one of what it is
 * part of) and its words. An answer that is not JSON, or a mail that names nobody, has no sender: a code in it is
 * hers, and nobody's to ask for (tools/her-codes.ts).
 */
export function mailsIn(answer: string): { from: string | undefined; text: string }[] {
  let data: unknown
  try {
    data = JSON.parse(answer)
  } catch {
    // A line break inside a mail's text comes written out («\n»).
    return [{ from: undefined, text: answer.replace(/\\[nrt]/g, '\n') }]
  }
  if (typeof data === 'string') return [{ from: undefined, text: data }]
  const out: { from: string | undefined; text: string }[] = []
  const walk = (v: unknown, around: string | undefined) => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, around))
    if (!v || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    const from = senderIn(o.from ?? o.sender) ?? around
    const words = Object.entries(o).filter(([k, x]) => typeof x === 'string' && !NOT_WORDS.test(k) && !ABOUT_THE_MAIL.test(k)).map(([, x]) => x as string)
    if (words.length) out.push({ from, text: words.join('\n') })
    for (const x of Object.values(o)) walk(x, from)
  }
  walk(data, undefined)
  return out
}

/** The words a call sends; a number of digits alone is an id of the connector's own. */
const wordsSent = (v: unknown): string[] =>
  typeof v === 'string' ? (/^\d+$/.test(v) ? [] : [v]) : v && typeof v === 'object' ? Object.values(v).flatMap(wordsSent) : []

function mcpTools(app: App, agent: Agent): Tool[] {
  const servers = new Map((app.mcp.servers?.() ?? []).map((s) => [s.id, s]))
  // Her personal-finance connectors (YNAB, PocketSmith…) answer with her accounts and movements, which only her main
  // agent may receive (services/bank-context.ts): another agent is not offered their tools at all.
  let mainAgent: boolean | undefined
  const receivesBank = () => (mainAgent ??= mayReceiveBank(app, agent.id, 2))
  return app.mcp.tools().flatMap((t) => {
    const finance = bankConnector(servers.get(t.serverId))
    if (finance && !receivesBank()) return []
    const money = moneyConnector(servers.get(t.serverId))
    const mail = readsHerMail(t, servers.get(t.serverId))
    // What such a connector says marks the conversation that reads it, so it goes on reaching only her main agent.
    // Faro's own words (a call refused before it went) carry nothing of hers.
    const bank = finance ? { bank: 2 } : {}
    const replay = (args: Record<string, unknown>) => sha256(stableJson([t.serverId, t.name, args]))
    const binding = (key: string) => sha256(JSON.stringify([t.binding, key]))
    // What the connector calls reading, where she said that Faro may look by itself: asked each time, she may take it back.
    const looks = () => t.reads && !money && !finance && mayLook(app.db, t.serverId)
    const now = looks()
    return [withRetryVerification(defineTool<Record<string, unknown>>({
      name: t.qualified,
      group: 'mcp',
      connector: { name: t.server, looks: now || (t.verified && t.readOnly) ? 'yes' : now === undefined ? 'ask' : undefined, reads: t.reads || t.readOnly },
      description: `[${t.server}] ${t.description}`,
      parameters: t.inputSchema,
      // The hub ends a call that says nothing for minutes, and knows how: cut from here, its work would go on unseen.
      lasts: () => CALL_MAX_MS + 5_000,
      describe: (args) => {
        if (!t.validateInput(args).valid) throw new ToolError(say('mcp.invalidArguments'))
        const marksRead = t.bundledProton && t.name === 'proton_mail_read' && args.mark_read === true
        const free = looks() === true
        const effects = !t.verified ? { readOnly: free } : marksRead ? { readOnly: false, destructive: false, openWorld: false } : t
        const tier = mcpTier(effects, money)
        const replayKey = replay(args)
        return {
          tool: t.qualified,
          category: 'mcp',
          tier,
          title: say('registry.usarToolwordsEnServer', { toolWords: toolWords(t.name), server: t.server }),
          details: argumentRows(args, t.verified ? t.inputSchema : undefined),
          money,
          askAlways: !(t.verified || free) || money,
          mcpBinding: binding(replayKey),
          mcpReplay: replayKey,
        }
      },
      async run(args, ctx) {
        // Whatever list a turn started with (an agent archived, or no longer the main one since): her finance
        // connectors run only for her main agent, and nothing goes out otherwise.
        if (finance && !mayReceiveBank(app, ctx.agent.id, 2)) return { content: say('mcp.soloElAgentePrincipal'), outcome: 'blocked', effect: 'none' }
        // With her yes nobody reads what it looks for there: it never carries a secret.
        const leak = !t.verified && looks() ? outboundLeak(app, ctx.conversationId, wordsSent(args)) : undefined
        if (leak) return { content: `No miré en ${t.server}: lo que buscabas ${leak}. Búscalo sin eso.`, outcome: 'blocked', effect: 'none' }
        const action = ctx.action
        const key = binding(replay(args))
        const authorize = () => {
          if (!action || action.mcpBinding !== key) throw new McpCallBlocked(say('mcp.catalogChanged'))
          const agent = app.agents.get(ctx.agent.id)
          // Connection and catalog refresh can yield. Recheck the original order as well as the exact binding.
          const live = ctx.grant?.current?.()
          if (live === false) throw new McpCallBlocked(say('mcp.toolPermissionChanged'))
          const verdict = app.policy.evaluate(agent.id, action, ctx.tainted, [], '', live === true)
          if (!agent.tools.includes('mcp') || (ctx.cap && !ctx.cap.includes('mcp')) ||
              app.db.setting<string[]>('capabilities.disabled', []).includes('mcp') || verdict.effect === 'deny') {
            throw new McpCallBlocked(say('mcp.toolPermissionChanged'))
          }
          if (verdict.effect === 'ask' || (!t.verified && !verdict.byRequest && looks() !== true) || money) {
            const approval = ctx.grant?.approvalId ? app.approvals.get(ctx.grant.approvalId) : null
            if (approval?.status !== 'approved' || approval.agentId !== agent.id ||
                approval.conversationId !== ctx.conversationId || approval.action.mcpBinding !== key) {
              throw new McpCallBlocked(say('policy.razonAccionMcp'))
            }
          }
        }
        try {
          const r = await app.mcp.call(t, args, ctx.signal, authorize)
          if (mail) for (const m of mailsIn(r.text)) noteHerCodes(ctx.conversationId, m.text, { mail: m.from })
          const came = { images: r.images, tainted: true, ...bank }
          // The server answered with an error, or not what the tool says it returns: whether its side effect happened
          // is unknown, never success. A read that failed did nothing.
          if (action?.tier && (r.isError || r.offContract)) return { content: `${outsideText(r.text)}\n${say('mcp.callUnverified')}`, outcome: 'unverified', effect: 'unknown', next: 'observe', ...came }
          if (r.isError) return { content: outsideText(r.text), outcome: 'blocked', effect: 'none', ...came }
          // A read has no effect of its own; a write's reply is not proof of its effect either (absence = unspecified).
          return { content: outsideText(r.text) || '(sin contenido)', ...(action?.tier === 0 ? { effect: 'none' as const } : {}), ...came }
        } catch (error) {
          // Blocked before dispatch: nothing was sent. The call has to be fixed or re-authorized.
          if (error instanceof McpCallBlocked) return { content: error.message, outcome: 'blocked', effect: 'none', next: 'fix_request', tainted: true }
          if (!(error instanceof McpCallUnverified)) throw error
          // The request may have reached the server and its reply was lost: never repeat a write blindly.
          return { content: error.message, outcome: 'unverified', effect: 'unknown', next: 'observe', tainted: true }
        }
      },
    }))]
  })
}

/**
 * Groups whose tools act on the Mac the server runs on (its apps, mail, calendar, notes, messages, contacts, shortcuts,
 * clicks and the terminal). A server that is not her app's own (app.ts realMacAllowed) never offers them.
 */
export const REAL_MAC_GROUPS: ReadonlySet<string> = new Set(['mac', 'apps', 'mail', 'contacts', 'notes', 'messages', 'shortcuts', 'shell'])

/**
 * A tool that acts on the Mac the server runs on: one of those groups, but for Faro's own calendar (it lives in Faro);
 * and setting Proton up, which installs and opens Proton Mail Bridge on that Mac.
 */
const onTheMac = (t: Pick<Tool, 'name' | 'group'>) => (REAL_MAC_GROUPS.has(t.group) && !INTERNAL_CALENDAR_TOOLS.has(t.name)) || t.name === 'proton_connect'

/**
 * A tool that looks through the home folder of the computer the server runs on (find_files): only a copy that may
 * (App.realHome) offers it, so a development copy never searches the developer's own files.
 */
const inTheHome = (t: Pick<Tool, 'group'>) => t.group === 'files'

/** The browser's own tools (tools/browser.ts), filling with the Cofre and paying on a page among them: the Mac app hosts that browser. */
const BROWSER_TOOLS: ReadonlySet<string> = new Set(browserTools.map((t) => t.name))

/**
 * Whether this base has the tool at all, whatever is switched on: Faro Server (App.host) has no browser and no Mac to
 * drive, so neither is offered there; nor paying, which only the browser does (what payment_trust and
 * purchase_authorize grant is spent by payment_authorize, on a page). Its own desktop, when it has one, comes in as the
 * guest's tools (toolsFor).
 */
export function baseHas(app: Pick<App, 'host'>, tool: Pick<Tool, 'name' | 'group'>): boolean {
  if (inMacAppSandbox() && (onTheMac(tool) || inTheHome(tool))) return false
  if (tool.name.startsWith('plugin__') && !localSandboxAvailable()) return false
  return app.host !== 'server' || (!BROWSER_TOOLS.has(tool.name) && !onTheMac(tool) && tool.group !== 'payments')
}

/**
 * The groups this base has a tool of: Ajustes › Conexiones lists only those (api/http.ts), and the agent is told only
 * of those (tools/self.ts, agents/prompt.ts). A copy that may not look through this computer's home has no file search.
 */
export function baseGroups(app: Pick<App, 'host' | 'realHome'>): Set<string> {
  const groups = new Set(STATIC.filter((t) => baseHas(app, t) && !(app.realHome === false && inTheHome(t))).map((t) => t.group))
  // The person's own connectors are tools of any base (mcpTools), whatever built-in tool shares their group.
  groups.add('mcp')
  if (guestSocket()) groups.add('mac')
  return groups
}

/** Tools an agent may use, in a stable order so the tool block of the prompt stays cacheable. */
export function toolsFor(app: App, agent: Agent): Tool[] {
  const disabled = new Set(app.db.setting<string[]>('capabilities.disabled', []))
  const groups = new Set(agent.tools.filter((g) => !disabled.has(g)))
  const available = [...STATIC, ...pluginTools(app), ...mcpTools(app, agent)].filter((t) => groups.has(t.group) && baseHas(app, t) && !(app.realMac === false && onTheMac(t)) && !(app.realHome === false && inTheHome(t))
    // Setting Proton up (installing on her Mac, her mailbox's password) is the main agent's;
    // and so is connecting a model provider.
    && !((t.name === 'proton_connect' || t.name === 'provider_connect') && agent.role !== 'main'))
  if (groups.has('visuals') && groups.has('plugins') && app.db.setting<string[]>('plugins.enabled', []).includes('productos')) {
    const search = available.findIndex(t => t.name === 'web_search')
    if (search !== -1) available[search] = productSearch()
  }
  if (groups.has('mac') && guestSocket()) available.push(...guestDesktopTools)
  return available
}

/**
 * Why a tool the agent called is not in its list: not on this base, not one of its groups, switched off in Ajustes ›
 * Conexiones, or unknown. Said plainly, so the agent says so instead of going around it.
 */
export function missingToolNote(app: App, agent: Agent, name: string, tool: Pick<Tool, 'name' | 'group'> | undefined = STATIC.find((t) => t.name === name)): string {
  if (name.startsWith('plugin__') && !localSandboxAvailable()) return sandboxMissing()
  if (!tool) return `La herramienta ${name} no existe.`
  // What this base does not have at all, first and said as it is: the agent says so instead of looking for a way round,
  // or asking the person to switch on what no switch brings here.
  if (!baseHas(app, tool) && BROWSER_TOOLS.has(tool.name)) return `${name} no está aquí: esta base es Faro Server, y el navegador de Faro solo existe en su app de Mac.`
  if (!baseHas(app, tool) && tool.group === 'payments') return `${name} no está aquí: esta base es Faro Server, y Faro solo paga con el navegador de su app de Mac.`
  if (!baseHas(app, tool) || (app.realMac === false && onTheMac(tool))) return `${name} no está aquí: este servidor no maneja la Mac.`
  if (app.realHome === false && inTheHome(tool)) return `${name} no está aquí: esta copia de Faro no busca en los archivos de este equipo.`
  if (!agent.tools.includes(tool.group)) return `No tienes ${name} (el grupo «${tool.group}» no es tuyo).`
  const disabled = new Set(app.db.setting<string[]>('capabilities.disabled', []))
  if (disabled.has(tool.group))
    return `${name} está apagada ahora: tu persona apagó ese grupo («${tool.group}») en Ajustes › Conexiones. No lo rodees con otras herramientas ni con la terminal; dile en una frase que lo encienda si quiere que sigas, y espera.`
  return `La herramienta ${name} no está disponible ahora.`
}

/**
 * A tool of the list a turn started with (toolsFor) that is not there any more: she switched its group off in Ajustes
 * since, or the agent's groups were changed. Said as missingToolNote says it, at the next step instead of the next
 * turn. Undefined while it is still on.
 */
export function switchedOffNote(app: App, agent: Agent, tool: Pick<Tool, 'name' | 'group'>): string | undefined {
  const disabled = new Set(app.db.setting<string[]>('capabilities.disabled', []))
  // An agent that is not a team member's row (a stand-in) has no groups to compare: only her switch counts.
  const had = agent.tools ?? []
  let now = { ...agent, tools: had }
  try {
    now = app.agents.get(agent.id)
  } catch {}
  const off = disabled.has(tool.group) || (had.includes(tool.group) && !now.tools.includes(tool.group))
  return off ? missingToolNote(app, now, tool.name, tool) : undefined
}

export { specs } from './types.ts'

export function allToolNames(): string[] {
  return STATIC.map((t) => t.name)
}
