import { directLinkOnly } from '../../../shared/publisher-access.ts'
import { PAGE_BATCH_LIMIT } from '../../../shared/helpers.ts'
import type { Action } from '../gate/policy.ts'
import { bool, defineTool, num, obj, str, ToolError, type ToolContext, type ToolResult } from './types.ts'
import { currentSearchCommand, type SearchCommand } from './search-command.ts'
import { searxngBaseUrl } from './private-index.ts'
import type { ToolSpec } from '../providers/types.ts'
import { runAgentReach, searchCoolingDown } from './agent-reach.ts'
import { asksOf, onReddit, pageKey, research, researchText, worthKeeping, type Question } from './research.ts'
import { backupSearch, redditBackup } from './search-backup.ts'
import { askDuck, askInOrder, askOnline, askSearxng, type Ask } from './search-index.ts'
import { ordinarySearchChat, webSearchScope } from './search-profile.ts'
import { saveResearchCheckpoint } from '../services/research-checkpoints.ts'
import { sha256, truncate } from '../util.ts'
import { canFill, readPage, readThroughJina, type PageReading } from './page-reader.ts'
import { dayOf } from './public-rows.ts'
import { readThread, threadKey, threadPassage, type ThreadComment } from './reddit-thread.ts'
import { checkOutboundUrl, checkSearchQuery, rememberOpened, urlOrigin } from './provenance.ts'
import { ResearchReads } from './research-reads.ts'
import { roomEach, searchPassage } from './search-passage.ts'
import { detectStoredSecret } from '../memory/memory.ts'
import { say, language } from '../i18n/index.ts'
export { decodeEntities, htmlToText, lowerAscii, extractPageMarkdown } from '../services/html-text.ts'
export { duck } from './private-index.ts'

export const reach = { run: runAgentReach }
type Channel = 'web' | 'youtube' | 'reddit'
type Reading = Awaited<ReturnType<typeof runAgentReach>>
interface SearchArgs {
  query: string
  also?: string[]
  products?: boolean
  source?: Channel | 'web_only'
  limit?: number
  commandSource?: SearchCommand['source']
}

function productChat(ctx: ToolContext) {
  if (!ordinarySearchChat(ctx) || webSearchScope(ctx) !== 'agent-reach') return false
  const disabled = ctx.app.db.setting<string[]>('capabilities.disabled', [])
  return ctx.app.db.setting<string[]>('plugins.enabled', []).includes('productos') &&
    (['web', 'plugins', 'visuals'] as const).every(g => ctx.agent.tools.includes(g) && !disabled.includes(g) && (!ctx.cap || ctx.cap.includes(g)))
}

/** The words of a search that may leave the base, or the reason why they may not. */
function publicWords(raw: unknown, ctx: ToolContext): string {
  const words = typeof raw === 'string' ? raw.trim() : ''
  if (!words || words.length > 500) throw new ToolError(say('web.searchInput'))
  checkSearchQuery(ctx, words)
  if (detectStoredSecret(words)) throw new ToolError(say('web.privateTerms'))
  return words
}

function searchArgs(args: SearchArgs, ctx: ToolContext) {
  const query = publicWords(args.query, ctx)
  const also: string[] = []
  for (const raw of [args.also ?? []].flat()) {
    // One that may not leave does not stop the others.
    try {
      const words = publicWords(raw, ctx)
      if (also.length < 7 && ![query, ...also].some(known => known.toLowerCase() === words.toLowerCase())) also.push(words)
    } catch { continue }
  }
  const products = args.products === true && !args.commandSource &&
    (!args.source || args.source === 'web' || args.source === 'web_only') && productChat(ctx)
  let source = args.source ?? 'web'
  if (!['web', 'web_only', 'youtube', 'reddit'].includes(source)) throw new ToolError(say('web.searchInput'))
  if (source === 'web' && onReddit(query)) source = 'reddit'
  const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(10, Math.max(1, Math.floor(args.limit))) : undefined
  return { query, also, products, source, limit }
}

const scopeOf = (ctx: ToolContext) => webSearchScope(ctx) === 'private' ? 'private' as const : 'agent-reach' as const

// YouTube has its own provider and its own clock.
export function availableSearchTools(tools: ToolSpec[]): ToolSpec[] {
  if (!searchCoolingDown('youtube')) return tools
  return tools.map(t => {
    if (t.name !== 'web_search') return t
    const description = 'YouTube en pausa. Puedes buscar en la web y Reddit.'
    const source = str(description, { enum: ['web', 'web_only', 'reddit'] })
    const properties = { ...t.parameters.properties as Record<string, unknown>, source }
    return { ...t, description, parameters: { ...t.parameters, properties, required: ['query'] } }
  })
}

/** Who is asked besides the first index. A delayed or restored approval may only use what it described, kept as a digest and not as a private address. */
function backupPlan(ctx: ToolContext, { source, also, query, products }: ReturnType<typeof searchArgs>) {
  if (ctx.app.storeWeb || source === 'youtube' || scopeOf(ctx) !== 'agent-reach') return
  const channels = new Set(asksOf({ query, also, source }).map(ask => ask.channel))
  const instance = channels.has('reddit') ? redditBackup(ctx.app) : undefined
  const label = [channels.has('web') && 'Mwmbl', (products || channels.has('reddit') && !instance) && 'DuckDuckGo', instance && 'SearXNG'].filter(Boolean).join(' / ')
  return { label, key: sha256(JSON.stringify([label, products, instance?.url])), instance }
}

const reasonOf = (status: Reading['status']) => say(status === 'empty' ? 'web.reachEmpty' : status === 'blocked' ? 'web.reachBlocked' :
  status === 'rate-limited' ? 'web.reachLimited' : status === 'timeout' ? 'web.reachTimeout' : 'web.reachUnavailable')

async function searchVideos(query: string, limit: number, ctx: ToolContext): Promise<ToolResult> {
  const { status, items } = await reach.run({ channel: 'youtube', action: 'search', query, limit }, { dataDir: ctx.app.options.dataDir, signal: ctx.signal })
  if (status !== 'ok' || !items.length) return { content: reasonOf(status), tainted: true, researchSources: [], ...(status === 'empty' ? {} : { outcome: 'unverified' }) }
  return {
    content: items.map(item => ['# ' + item.title, item.url, ['Vídeo', item.author, dayOf(item.published)].filter(Boolean).join(' · '), item.text].filter(Boolean).join('\n')).join('\n\n'),
    tainted: true, reachResult: true, progressObserved: 'search-sources',
    searchUrls: items.map(item => item.url), researchSources: items.map(({ url, title }) => ({ url, title, listing: true })),
  }
}

/**
 * A base paired with the App Store app finds links through Mwmbl's documented API and gives nothing but the links: it
 * reads no results page and takes no private question to another provider.
 */
async function searchLinks({ query, source, limit = 5 }: ReturnType<typeof searchArgs>, ctx: ToolContext): Promise<ToolResult> {
  const why = source === 'youtube' ? '' : '\n\n' + say('web.redditNotAsked', { why: say('web.redditStore') })
  const check = () => {
    ctx.signal?.throwIfAborted()
    if (!ctx.app.storeWeb || scopeOf(ctx) === 'private' || (ctx.action && ctx.action.searchBackup !== 'mwmbl-links')) throw new ToolError(say('web.scopeChanged'))
    checkSearchQuery(ctx, query)
  }
  if ((source !== 'web' && source !== 'web_only') || scopeOf(ctx) === 'private' || !ordinarySearchChat(ctx)) return { content: say('web.linksOnly') + why, outcome: 'blocked', researchSources: [] }
  try {
    check()
    const { items } = await backupSearch({ channel: 'web', query }, { check, signal: ctx.signal })
    check()
    const urls = items.map(item => item.url).filter(url => !directLinkOnly(url)).slice(0, limit)
    return { content: (urls.map(url => '- ' + new URL(url).hostname + ' — ' + url).join('\n') || say('web.reachEmpty')) + why, tainted: true, searchUrls: urls,
      researchSources: urls.map(url => ({ url, title: new URL(url).hostname, listing: true })), ...(urls.length ? { progressObserved: 'search-sources' } : {}) }
  } catch {
    ctx.signal?.throwIfAborted()
    return { content: say('web.reachUnavailable') + why, outcome: 'unverified', researchSources: [] }
  }
}

/** The search itself (research.ts), with the indexes that this chat may ask and the rules of its person. */
async function searchWeb(args: ReturnType<typeof searchArgs>, ctx: ToolContext, index: 'agent-reach' | 'private' | 'searxng'): Promise<ToolResult> {
  const { query, also, limit, products } = args
  const source = args.source as Question['source']
  const hosted = index === 'agent-reach'
  const plan = hosted ? backupPlan(ctx, args) : undefined
  // Whoever is asking may turn to a private search, or the approval may be from before: look again before anything leaves.
  const check = () => {
    ctx.signal?.throwIfAborted()
    if (index === 'searxng' ? !currentSearchCommand(ctx, 'searxng', query) || ctx.commandInstanceUrl !== searxngBaseUrl(ctx.app)
      : ctx.app.storeWeb || scopeOf(ctx) !== index) throw new ToolError(say('web.scopeChanged'))
    for (const words of [query, ...also]) checkSearchQuery(ctx, words)
  }
  const { signal } = ctx
  const ask = (asks: Ask[]) => index === 'private' ? askInOrder(asks, { signal, check, ask: one => askDuck(one, check, signal) })
    : index === 'searxng' ? askInOrder(asks, { signal, check, ask: one => askSearxng(ctx.app, one, signal) })
    : askOnline(asks, { signal, check, others: plan && (!ctx.action || ctx.action.searchBackup === plan.key) ? async (one, turn) => {
      if (backupPlan(ctx, args)?.key !== plan.key) throw new ToolError(say('web.scopeChanged'))
      return backupSearch(one, { check, signal: turn, instance: plan.instance, products })
    } : undefined })
  const found = await research({ query, also, source, limit }, {
    signal, check, ask, alone: !hosted, reads: ctx.researchReads ?? new ResearchReads(),
    allow: url => ctx.app.policy.evaluate(ctx.agent.id, { tool: 'web_fetch', category: 'web', tier: 0, title: say('web.leerUrl', { url }), details: {}, domain: new URL(url).hostname }, true, [], ctx.task?.chain ?? []).effect === 'allow',
  })
  const sources = [...found.pages, ...found.threads, ...found.forums]
  const comments = found.threads.flatMap(one => citedComments(one.page, one.comments))
  keepForReader(ctx, sources.map(one => one.page))
  return {
    content: researchText(found), tainted: true, redditNote: found.redditNote, ...(comments.length ? { redditComments: comments } : {}),
    searchUrls: [...sources, ...comments].map(one => one.url), researchSources: sources.map(({ url, title, page }) => ({ url, title, ...(page ? {} : { listing: true as const }) })),
    ...(hosted ? { reachResult: true } : {}), ...(found.turnedAway ? { searchUnavailable: true } : {}),
    ...(sources.length ? { progressObserved: 'search-sources' } : found.incomplete ? { outcome: 'unverified' } : {}),
  }
}

/** The comments that a result shows, to be kept with it. */
const citedComments = (page: PageReading | undefined, shown: readonly ThreadComment[] = []) => shown.map(one => ({ ...one, via: page!.thread!.via }))

/** A page that was read opens at once from the answer, unless its chat leaves no trace. */
function keepForReader(ctx: ToolContext, pages: readonly (PageReading | undefined)[]) {
  if (scopeOf(ctx) === 'private') return
  for (const page of pages) if (page?.article && !page.partial) ctx.app.previews.keepRead(page.url, page.article, page.arrived)
}

const webSearch = defineTool<SearchArgs>({
  name: 'web_search', group: 'web',
  description: 'Busca en la web y en Reddit, abre lo mejor y devuelve sus pasajes. Atribuye sólo lo leído.',
  parameters: obj({
    query: str('Tema público de búsqueda.'),
    also: { type: 'array', items: { type: 'string' }, maxItems: 7, description: 'Otras formas de buscarlo, también en otro idioma: cuantas más, más a fondo.' },
    source: str('web_only excluye Reddit.', { enum: ['web', 'youtube', 'reddit', 'web_only'] }),
    limit: num('Número de páginas.'),
  }, ['query']),
  describe(args, ctx): Action {
    const search = searchArgs(args, ctx)
    const { query, source } = search
    if (args.commandSource && !currentSearchCommand(ctx, args.commandSource, query)) throw new ToolError(say('web.scopeChanged'))
    const scope = scopeOf(ctx)
    // Whoever approves it sees everything that leaves.
    const title = say('web.buscarEnLaWebQuery', { query: [query, ...search.also].join(' · ') })
    if (ctx.app.storeWeb && !args.commandSource) {
      return { tool: 'web_search', category: 'web', tier: 0, title,
        details: scope === 'private' ? {} : { Sitio: 'Mwmbl' }, searchScope: scope, searchBackup: 'mwmbl-links' }
    }
    const reddit = source !== 'youtube' && asksOf({ query, also: search.also, source }).some(ask => ask.channel === 'reddit')
    const primary = args.commandSource === 'searxng' ? searxngBaseUrl(ctx.app) : args.commandSource ? '' : scope === 'private' ? 'DuckDuckGo' :
      source === 'youtube' ? 'YouTube' : (source === 'reddit' ? 'Reddit' : reddit ? 'Web + Reddit' : 'Web') + ' · Exa / Jina' + (reddit ? ' / Arctic Shift' : '')
    const plan = args.commandSource ? undefined : backupPlan(ctx, search)
    const target = plan ? primary + ' · ' + plan.label : primary
    return { tool: 'web_search', category: 'web', tier: 0, title,
      details: target ? { Sitio: target } : {}, searchScope: scope, ...(plan && { searchBackup: plan.key }) }
  },
  async run(args, ctx) {
    const search = searchArgs(args, ctx)
    const { query } = search
    const scope = scopeOf(ctx)
    if (args.commandSource) {
      if (!currentSearchCommand(ctx, args.commandSource, query)) return { content: say('web.scopeChanged'), outcome: 'blocked', endTurn: true }
      if (args.commandSource !== 'searxng') return { content: say('web.retiredCommand'), endTurn: true }
      if (!ctx.commandInstanceUrl || ctx.commandInstanceUrl !== searxngBaseUrl(ctx.app)) return { content: say('web.scopeChanged'), outcome: 'blocked', endTurn: true }
    } else if (ctx.researchCall?.restoring || (ctx.action && ctx.action.searchScope !== scope)) return { content: say('web.scopeChanged'), outcome: 'blocked' }
    // Forgetting or deleting the owning call revokes this in-flight result before it can reach the model.
    const owner = ctx.researchCall
    if (owner && !ctx.incognito && !args.commandSource) {
      owner.checkpointOpened = saveResearchCheckpoint(ctx.app.db, ctx.conversationId, owner.messageSeq, owner.callId, {
        version: 1, requestKey: sha256(owner.callId), stage: 'discovery', resumed: false, hits: [], attempts: [], readings: [],
      }) || undefined
    }
    if (ctx.app.storeWeb && !args.commandSource) return searchLinks(search, ctx)
    if (search.source === 'youtube' && scope !== 'private' && !args.commandSource) return searchVideos(query, search.limit ?? 5, ctx)
    let result: ToolResult
    try { result = await searchWeb(search, ctx, args.commandSource ? 'searxng' : scope) }
    catch (error) {
      ctx.signal?.throwIfAborted()
      if (!(error instanceof ToolError)) throw error
      return { content: error.message, outcome: 'blocked', researchSources: [] }
    }
    if (!search.products || !result.searchUrls?.length || !productChat(ctx)) return result
    const { productResults } = await import('./visual-media.ts')
    return productResults(ctx, result)
  },
})

interface WebFetchArgs {
  url?: string
  urls?: string[]
  find?: string
  mode?: 'article' | 'full'
}

export const FETCH_CONCURRENCY = 5
/** What a reading returns to the model, for one page and for several together. */
const PAGE_ROOM = 14_000
const BATCH_ROOM = 20_000

function fetchTargetList(a: WebFetchArgs): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (u: unknown) => {
    if (typeof u !== 'string') return
    const s = u.trim()
    if (!s || seen.has(s)) return
    // A local provider may ignore maxItems. Never report a truncated batch as complete.
    if (out.length >= PAGE_BATCH_LIMIT) throw new ToolError(`Divide los enlaces en grupos de hasta ${PAGE_BATCH_LIMIT}. No se ha leído esta lista.`)
    seen.add(s)
    out.push(s)
  }
  push(a.url)
  if (Array.isArray(a.urls)) {
    for (const u of a.urls) push(u)
  }
  return out
}

/** Only URLs already returned by the hosted index can be sent to its reader. Personal or private links open directly. */
function indexedInChat(ctx: ToolContext, url: string) {
  return !!ctx.app.db.get(`SELECT 1 FROM messages m, json_each(m.meta, '$.searchUrls') s
    WHERE m.conversation_id = ? AND m.hidden = 0 AND m.role = 'tool' AND m.tool_name = 'web_search'
    AND json_extract(m.meta, '$.reachResult') = 1 AND s.value = ? LIMIT 1`, ctx.conversationId, url)
}

/** Who else may be asked for an address besides its own site: YouTube and Reddit have their readers, and a page of the index has one that stands in for it. */
function publicReading(url: string, ctx: ToolContext, mode: WebFetchArgs['mode']): Channel | undefined {
  if (ctx.app.storeWeb || mode === 'full' || scopeOf(ctx) === 'private') return
  const address = new URL(url)
  const host = address.hostname.toLowerCase()
  const youtube = host === 'youtu.be' ? address.pathname.slice(1)
    : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)
      ? address.pathname === '/watch' ? address.searchParams.get('v') : /^\/(?:shorts|embed|live)\/([\w-]+)\/?$/.exec(address.pathname)?.[1]
      : undefined
  if (youtube && /^[\w-]{11}$/.test(youtube)) return 'youtube'
  // A thread is asked for by its public number, wherever its link came from.
  if (threadKey(url)) return 'reddit'
  return ctx.researchIndexedUrl === url || indexedInChat(ctx, url) ? 'web' : undefined
}

const readersOf = (url: string, channel: Channel | undefined) =>
  channel === 'youtube' ? 'YouTube' : channel === 'reddit' ? 'Reddit / Arctic Shift' : new URL(url).hostname + (channel ? ' / Jina' : '')

/** The words of a video: its subtitles or, without them, its description. */
async function readVideo(url: string, ctx: ToolContext, signal: AbortSignal): Promise<PageReading> {
  const options = { dataDir: ctx.app.options.dataDir, signal }
  let result = await reach.run({ channel: 'youtube', action: 'subtitle', url, lang: language().lang }, options)
  if (result.status === 'empty') result = await reach.run({ channel: 'youtube', action: 'read', url }, options)
  const item = result.status === 'ok' ? result.items[0] : undefined
  if (!item) return { url, title: new URL(url).hostname, text: '', at: Date.now(), gap: result.status === 'blocked' ? 'refused' : result.status === 'timeout' ? 'late' : result.status === 'empty' ? 'empty' : 'failed', note: reasonOf(result.status) }
  const about = [item.kind === 'subtitle' ? 'Subtítulos' : item.kind === 'description' ? 'Descripción del vídeo' : '', item.author, dayOf(item.published)].filter(Boolean).join(' · ')
  return { url: item.url, title: item.title, text: item.text, at: Date.now(), ...(item.published ? { published: item.published } : {}), ...(about ? { about } : {}) }
}

/** What the model reads of a page: whole when it fits, and otherwise the part about what is being looked for. */
function pageText(page: PageReading, words: string | undefined, room: number): { text: string; comments: ThreadComment[] } {
  const minutes = Math.floor((Date.now() - page.at) / 60_000)
  const head = [`# ${page.title}`, page.arrived ?? page.url, page.about, minutes && `Copia de hace ${minutes} min. Con mode full se pide de nuevo.`].filter(Boolean).join('\n')
  const { text, comments } = page.thread ? threadPassage(page.thread, words ? [words] : [], { room, each: 1200 })
    : { text: page.text.length <= room ? page.text : words ? searchPassage(page.text, words, room) : truncate(page.text, room), comments: [] }
  return { text: [page.note, (text || !page.gap) && head + '\n\n' + text, page.partial && 'La página no llegó entera.'].filter(Boolean).join('\n\n'), comments }
}

const webFetch = defineTool<WebFetchArgs>({
  name: 'web_fetch', group: 'web',
  description: 'Lee páginas, hilos públicos o los subtítulos de un vídeo.',
  parameters: obj({
    url: str('URL de la fuente.'),
    urls: { type: 'array', items: { type: 'string' }, maxItems: PAGE_BATCH_LIMIT, description: 'Enlaces que quieres leer.' },
    find: str('Qué buscas en una página larga.'),
    mode: str('article para leer, full para el texto original.', { enum: ['article', 'full'] }),
  }),
  describe(a, ctx): Action {
    const targets = fetchTargetList(a)
    if (!targets.length) throw new ToolError('Indica la URL de la fuente.')
    for (const url of targets) checkOutboundUrl(ctx, url, 'web_fetch')
    const channels = targets.map(url => publicReading(url, ctx, a.mode))
    const hosted = channels.some(Boolean)
    const title = targets.length === 1 ? say('web.leerUrl', { url: targets[0]! }) : say('web.leerVariasUrls', { n: targets.length })
    return { tool: 'web_fetch', category: 'web', tier: 0, title,
      details: hosted ? { Sitio: [...new Set(targets.map((url, i) => readersOf(url, channels[i])))].join(', ') } : {},
      ...(hosted ? { searchScope: 'agent-reach' as const } : {}), ...(targets.length === 1 ? { domain: new URL(targets[0]!).hostname } : {}) }
  },
  async run(a, ctx) {
    const targets = fetchTargetList(a)
    const full = a.mode === 'full'
    const reads = ctx.researchReads ?? new ResearchReads()
    const hosted = ctx.action?.searchScope === 'agent-reach'
    const closed = (url: string) => ctx.app.storeWeb && directLinkOnly(url) ? say('web.linksOnly')
      : hosted && scopeOf(ctx) !== 'agent-reach' ? say('web.scopeChanged') : undefined
    const refusal = targets.length === 1 && closed(targets[0]!)
    if (refusal) return { content: refusal, outcome: 'blocked' }
    const read = async (url: string): Promise<PageReading> => {
      const missed = (note: string): PageReading => ({ url, title: '', text: '', at: Date.now(), gap: 'failed', note })
      try {
        const why = closed(url)
        if (why) return missed(why)
        checkOutboundUrl(ctx, url, 'web_fetch')
        const channel = hosted ? publicReading(url, ctx, a.mode) : undefined
        if (!channel || channel === 'web') rememberOpened(ctx, url, !ctx.tainted || urlOrigin(ctx, url) === 'person')
        return await reads.share(pageKey(url, full), ctx.signal, async signal => {
          if (channel === 'youtube') return readVideo(url, ctx, signal)
          if (threadKey(url)) return readThread(url, { signal, alone: channel !== 'reddit' })
          const page = await readPage(url, { signal, full, allow: target => !ctx.app.storeWeb || !directLinkOnly(target) })
          return channel && canFill(page) ? await readThroughJina(url, { signal }) ?? page : page
        }, worthKeeping, full)
      } catch (error) {
        ctx.signal.throwIfAborted()
        return missed(String(error instanceof Error ? error.message : error).slice(0, 250))
      }
    }
    // Return results in request order even if the last URL finishes first.
    const pages = new Array<PageReading>(targets.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(targets.length, FETCH_CONCURRENCY) }, async () => {
      while (next < targets.length) {
        ctx.signal.throwIfAborted()
        const index = next++
        pages[index] = await read(targets[index]!)
      }
    }))
    ctx.signal.throwIfAborted()
    const found = pages.filter(page => !page.gap)
    keepForReader(ctx, found)
    const room = pages.length === 1 ? PAGE_ROOM : roomEach(pages.map(page => page.text.length), BATCH_ROOM)
    const words = a.find?.trim() || (pages.length > 1 ? reads.asked : undefined)
    const moved = pages.length === 1 && found[0] && found[0].url !== targets[0] ? { pageRedirect: { from: targets[0]!, to: found[0].url } } : {}
    const shown = pages.map(page => ({ page, ...pageText(page, words, room) }))
    const comments = shown.flatMap(one => citedComments(one.page, one.comments))
    return { content: shown.map(one => one.text).join('\n\n---\n\n'), tainted: true, ...moved, ...(comments.length ? { redditComments: comments } : {}),
      searchUrls: [...found, ...comments].map(one => one.url), researchSources: found.map(({ url, title }) => ({ url, title })),
      ...(found.some(page => new URL(page.url).hostname === 'www.youtube.com') ? { reachResult: true } : {}),
      ...(found.length === pages.length ? { progressObserved: 'read-page' } : { outcome: 'unverified' }) }
  },
})

export function productSearch() {
  const parameters = webSearch.parameters
  const products = bool('Busca productos y muestra fichas con precios comprobados. Para una tienda incluye site:dominio en query.')
  return { ...webSearch, parameters: { ...parameters, properties: { ...parameters.properties as object, products } } }
}

export const webTools = [webSearch, webFetch]
