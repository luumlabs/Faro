import { directLinkOnly } from '../../../shared/publisher-access.ts'
import { PAGE_BATCH_LIMIT } from '../../../shared/helpers.ts'
import type { Action } from '../gate/policy.ts'
import { bool, defineTool, num, obj, str, ToolError, type ToolContext, type ToolResult } from './types.ts'
import { currentSearchCommand, type SearchCommand } from './search-command.ts'
import { duckSearch, searxngBaseUrl, searxngSearch } from './private-index.ts'
import type { ToolSpec } from '../providers/types.ts'
import { runAgentReach, searchCoolingDown } from './agent-reach.ts'
import { matchesSiteQuery } from './search-domains.ts'
import { backupSearch, redditBackup } from './search-backup.ts'
import { isRedditUrl, rankCandidates, threadPlaces, type Candidate } from './search-rank.ts'
import { ordinarySearchChat, webSearchScope } from './search-profile.ts'
import { saveResearchCheckpoint } from '../services/research-checkpoints.ts'
import { sha256, truncate } from '../util.ts'
import { canFill, readPage, readThroughJina, type PageReading } from './page-reader.ts'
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

/** A query that names its own site asks for that site. Leaving another one out says nothing about Reddit. */
const namesSite = (query: string) => /(?:^|[\s(])(?:site:|-site:(?:\w+\.)?reddit\.com\b)/i.test(query)
// Rows asked of an index, whatever the number shown: the same request, with more to choose from.
const PAGE_ROWS = 25
const THREAD_ROWS = 15

function searchArgs(args: SearchArgs, ctx: ToolContext) {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query || query.length > 500) throw new ToolError(say('web.searchInput'))
  checkSearchQuery(ctx, query)
  if (detectStoredSecret(query)) throw new ToolError(say('web.privateTerms'))
  const products = args.products === true && !args.commandSource &&
    (!args.source || args.source === 'web' || args.source === 'web_only') && productChat(ctx)
  let source = args.source ?? 'web'
  if (!['web', 'web_only', 'youtube', 'reddit'].includes(source)) throw new ToolError(say('web.searchInput'))
  if (source === 'web' && /(?:^|[\s(])site:(?:\w+\.)?reddit\.com\b/i.test(query)) source = 'reddit'
  const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(10, Math.max(1, Math.floor(args.limit))) : 5
  const paired = !ctx.app.storeWeb && source === 'web' && !namesSite(query)
  return { query, products, source: source === 'web_only' ? 'web' as const : source, limit, paired, excludeReddit: source === 'web_only' }
}

const scopeOf = (ctx: ToolContext) => webSearchScope(ctx) === 'private' ? 'private' as const : 'agent-reach' as const
const endpoint = (channel: Channel) => channel === 'youtube' ? 'YouTube' : channel === 'reddit' ? 'Reddit · Exa / Jina' : 'Exa / Jina'

// A pause on Exa is not an outage of web search. Keep the tool available
// for the independent indexes; YouTube still has its own provider and clock.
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

type IndexResult = Omit<Reading, 'items'> & { items: (Reading['items'][number] & { also?: string[] })[]; detail?: string; searchUnavailable?: boolean }
const listings = (rows: Candidate[], count = rows.length) => rows.slice(0, count).map(row => ({ ...row, kind: 'listing' as const }))
/** The day an index or a page gives, when it is a date. */
const dayOf = (published?: string) => /^\d{4}-\d\d-\d\d/.exec(published ?? '')?.[0]

// A delayed or restored approval may only use the destinations originally
// described. Store a digest rather than a private instance address.
function backupPlan(ctx: ToolContext, source: Channel, paired: boolean, products: boolean) {
  if (ctx.app.storeWeb || source === 'youtube' || !ordinarySearchChat(ctx) || scopeOf(ctx) !== 'agent-reach') return
  const threads = paired || source === 'reddit'
  const instance = threads ? redditBackup(ctx.app) : undefined
  const shops = products && productChat(ctx)
  const label = [source !== 'reddit' && 'Mwmbl', (shops || threads && !instance) && 'DuckDuckGo', instance && 'SearXNG'].filter(Boolean).join(' / ')
  return { label, key: sha256(JSON.stringify([label, shops, instance?.url])), instance }
}

const reasonOf = (status: IndexResult['status']) => say(status === 'empty' ? 'web.reachEmpty' : status === 'blocked' ? 'web.reachBlocked' :
  status === 'rate-limited' ? 'web.reachLimited' : status === 'timeout' ? 'web.reachTimeout' : 'web.reachUnavailable')

function resultOf(result: IndexResult, hosted = true): ToolResult {
  if (result.status !== 'ok' || !result.items.length) {
    const status = result.status
    return { content: result.detail || reasonOf(status), tainted: true, researchSources: [], ...(result.searchUnavailable ? { searchUnavailable: true } : {}), ...(status === 'empty' ? {} : { outcome: 'unverified' }) }
  }
  const kind = { listing: 'Resultado del índice', page: 'Página', description: 'Descripción del vídeo', subtitle: 'Subtítulos' }
  const content = hosted
    ? result.items.map(item => ['# ' + item.title, item.url,
      [kind[item.kind], item.author, dayOf(item.published), item.also?.length && 'también en ' + item.also.join(', ')].filter(Boolean).join(' · '), item.text].filter(Boolean).join('\n')).join('\n\n')
    : result.items.map(item => '- ' + item.title + ' — ' + item.url + '\n  ' + [dayOf(item.published), item.text].filter(Boolean).join(' · ')).join('\n')
  return { content, tainted: true, searchUrls: result.items.map(item => item.url),
    researchSources: result.items.map(item => ({ url: item.url, title: item.title })),
    ...(hosted ? { reachResult: true } : {}), progressObserved: result.action === 'search' ? 'search-sources' : 'read-page' }
}

/** A general search always says what it got from Reddit: without the line, the model cannot know that it is missing. */
const withReddit = (result: ToolResult, redditNote: string): ToolResult =>
  ({ ...result, content: result.content + '\n\n' + redditNote, redditNote })

async function searchIndexes(args: ReturnType<typeof searchArgs>, ctx: ToolContext, index: 'agent-reach' | 'private' | 'searxng'): Promise<ToolResult> {
  const { query, source, limit, paired, products } = args
  // Use Mwmbl's documented API, never scrape a results page, fetch a transcript,
  // or send a private query to a substitute provider. Keep only destination links.
  if (ctx.app.storeWeb && index !== 'searxng') {
    const withoutReddit = (result: ToolResult) => source === 'youtube' ? result : withReddit(result, say('web.redditNotAsked', { why: say('web.redditStore') }))
    if (index !== 'agent-reach' || source !== 'web' || !ordinarySearchChat(ctx)) {
      return withoutReddit({ content: say('web.linksOnly'), outcome: 'blocked', researchSources: [] })
    }
    const check = () => {
      ctx.signal?.throwIfAborted()
      if (!ctx.app.storeWeb || scopeOf(ctx) !== index || !ordinarySearchChat(ctx) ||
          (ctx.action && ctx.action.searchBackup !== 'mwmbl-links')) throw new ToolError(say('web.scopeChanged'))
      checkSearchQuery(ctx, query)
    }
    try {
      check()
      const result = await backupSearch('web', query, 100, check, ctx.signal)
      check()
      const items = result.items.filter(row => !directLinkOnly(row.url)).slice(0, limit)
        .map(({ url }) => ({ url, title: new URL(url).hostname, text: '', kind: 'listing' as const }))
      return withoutReddit(resultOf({ ...result, items, status: result.status === 'ok' && !items.length ? 'empty' : result.status }, false))
    } catch {
      ctx.signal?.throwIfAborted()
      return withoutReddit({ content: say('web.reachUnavailable'), outcome: 'unverified', researchSources: [] })
    }
  }
  const hosted = index === 'agent-reach'
  // Only the attended public chat can use independent indexes. Recheck
  // before each queued dispatch, and after it, in case the scope changed.
  const plan = hosted ? backupPlan(ctx, source, paired, products) : undefined
  const backupAllowed = () => !!plan && ctx.action?.searchBackup === plan.key && backupPlan(ctx, source, paired, products)?.key === plan.key
  const check = () => {
    ctx.signal?.throwIfAborted()
    if (!backupAllowed()) throw new ToolError(say('web.scopeChanged'))
    checkSearchQuery(ctx, query)
  }
  const used = new Set<string>()
  const report = (result: ToolResult) => used.size
    ? { ...result, content: say('web.backup', { names: [...used].join(' · ') }) + '\n\n' + result.content }
    : result
  const search = async (channel: Channel, count: number): Promise<IndexResult> => {
    const base = { channel, action: 'search' as const, items: [] }
    try {
      if (hosted) {
        const primary = await reach.run({ channel, action: 'search', query, limit: count }, { dataDir: ctx.app.options.dataDir, signal: ctx.signal })
        if (primary.status === 'ok' && /(?:^|[\s(])-?site:/i.test(query)) {
          const items = primary.items.filter(item => matchesSiteQuery(item.url, query))
          return { ...primary, items, status: items.length ? 'ok' : 'empty' }
        }
        if (primary.status !== 'rate-limited' || channel === 'youtube' || !backupAllowed()) return primary
        check()
        const other = await backupSearch(channel, query, count, check, ctx.signal, plan?.instance, products)
        check()
        if (other.backend && other.status === 'ok') used.add(other.backend)
        return other
      }
      const domain = channel === 'reddit' ? 'site:reddit.com ' : channel === 'youtube' ? 'site:youtube.com ' : ''
      const terms = domain && !query.toLowerCase().split(/\s+/).includes(domain.trim()) ? domain + query : query
      let hits
      if (index === 'private') {
        const found = await duckSearch(terms, ctx.signal)
        if (found.limited) return { ...base, status: 'rate-limited', detail: found.content, searchUnavailable: true }
        hits = found.hits
      } else {
        if (!currentSearchCommand(ctx, 'searxng', query) || ctx.commandInstanceUrl !== searxngBaseUrl(ctx.app)) {
          return { ...base, status: 'unavailable', detail: say('web.scopeChanged') }
        }
        hits = await searxngSearch(ctx.app, { query: terms, lang: language().lang, signal: ctx.signal })
        if (!hits) return { ...base, status: 'unavailable' }
      }
      const items = hits.filter(h => (!ctx.app.storeWeb || !directLinkOnly(h.url)) &&
        (!domain || matchesSiteQuery(h.url, domain)) && matchesSiteQuery(h.url, query)).slice(0, count).map(h => ({ url: h.url, title: h.title, text: h.snippet, kind: 'listing' as const }))
      return { ...base, items, status: items.length ? 'ok' : 'empty' }
    } catch (err) {
      ctx.signal?.throwIfAborted()
      return { ...base, status: 'unavailable', ...(index === 'searxng' && err instanceof Error ? { detail: err.message } : {}) }
    }
  }
  const rows = { web: PAGE_ROWS, reddit: THREAD_ROWS, youtube: limit }
  if (!paired) {
    const result = await search(source, rows[source])
    const items = source === 'youtube' ? result.items : listings(rankCandidates([result.items], [query])[source === 'reddit' ? 'threads' : 'pages'], limit)
    const found = resultOf({ ...result, items, status: result.status === 'ok' && !items.length ? 'empty' : result.status }, hosted)
    if (source !== 'web') return report(found)
    return report(withReddit(found, say('web.redditNotAsked', { why: say(args.excludeReddit ? 'web.redditWebOnly' : 'web.redditOtherSite') })))
  }
  // DDG and SearXNG receive both terms at one endpoint. Respect its first refusal before issuing another request.
  let web: IndexResult
  let reddit: IndexResult
  if (hosted) {
    ;[web, reddit] = await Promise.all([search('web', rows.web), search('reddit', rows.reddit)])
  } else {
    web = await search('web', rows.web)
    if (web.status !== 'ok' && web.status !== 'empty') {
      return withReddit(resultOf(web, false), say('web.redditNotAsked', { why: say('web.redditStopped') }))
    }
    reddit = await search('reddit', rows.reddit)
  }
  ctx.signal?.throwIfAborted()
  const limited = web.searchUnavailable || reddit.searchUnavailable
  // An index may ignore site:. What is not Reddit in its answer about Reddit is not about anything asked.
  const ranked = rankCandidates([reddit.items.filter(item => isRedditUrl(item.url)), web.items], [query])
  const threads = ranked.threads.slice(0, threadPlaces(limit))
  const items = [...listings(ranked.pages, limit), ...listings(threads)]
  const failed = (result: IndexResult) => result.status !== 'ok' && result.status !== 'empty'
  const redditNote = threads.length ? say('web.redditThreads', { n: threads.length })
    : failed(reddit) ? say('web.redditSilent', { why: index === 'searxng' && reddit.detail || reasonOf(reddit.status) }) : say('web.redditNone')
  const webNote = web.status === 'ok' ? '' : 'Web — ' + resultOf(web, hosted).content
  if (!items.length) {
    return withReddit({ content: webNote || say('web.reachEmpty'), tainted: true, researchSources: [],
      ...(limited ? { searchUnavailable: true } : {}), ...(failed(web) || failed(reddit) ? { outcome: 'unverified' as const } : {}) }, redditNote)
  }
  const combined = resultOf({ ...web, status: 'ok', items }, hosted)
  return report(withReddit({ ...combined, content: [combined.content, webNote].filter(Boolean).join('\n\n'),
    ...(limited ? { searchUnavailable: true } : {}) }, redditNote))
}

const webSearch = defineTool<SearchArgs>({
  name: 'web_search', group: 'web',
  description: 'Una búsqueda general incluye la web y Reddit. Usa sólo resultados pertinentes. Comprueba pasajes y comentarios con web_fetch antes de atribuirlos.',
  parameters: obj({
    query: str('Tema público de búsqueda.'),
    source: str('web: búsqueda general. Para una sola fuente: reddit, youtube, o web_only si se excluye Reddit.', { enum: ['web', 'youtube', 'reddit', 'web_only'] }),
    limit: num('Número de páginas. Los hilos de Reddit van aparte.', { minimum: 1, maximum: 10 }),
  }, ['query']),
  describe(args, ctx): Action {
    const { query, source, paired, products } = searchArgs(args, ctx)
    if (args.commandSource && !currentSearchCommand(ctx, args.commandSource, query)) throw new ToolError(say('web.scopeChanged'))
    const scope = scopeOf(ctx)
    if (ctx.app.storeWeb && !args.commandSource) {
      return { tool: 'web_search', category: 'web', tier: 0, title: say('web.buscarEnLaWebQuery', { query }),
        details: scope === 'private' ? {} : { Sitio: 'Mwmbl' }, searchScope: scope, searchBackup: 'mwmbl-links' }
    }
    const primary = args.commandSource === 'searxng' ? searxngBaseUrl(ctx.app) : args.commandSource ? '' : scope === 'private' ? 'DuckDuckGo' : paired ? 'Web + Reddit · Exa / Jina' : endpoint(source)
    const plan = args.commandSource ? undefined : backupPlan(ctx, source, paired, products)
    const target = plan ? primary + ' · ' + plan.label : primary
    return { tool: 'web_search', category: 'web', tier: 0, title: say('web.buscarEnLaWebQuery', { query }),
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
      return searchIndexes(search, ctx, 'searxng')
    }
    if (ctx.researchCall?.restoring || (ctx.action && ctx.action.searchScope !== scope)) return { content: say('web.scopeChanged'), outcome: 'blocked' }
    // Forgetting or deleting the owning call revokes this in-flight result before it can reach the model.
    const owner = ctx.researchCall
    if (owner && !ctx.incognito) {
      owner.checkpointOpened = saveResearchCheckpoint(ctx.app.db, ctx.conversationId, owner.messageSeq, owner.callId, {
        version: 1, requestKey: sha256(owner.callId), stage: 'discovery', resumed: false, hits: [], attempts: [], readings: [],
      }) || undefined
    }
    const result = await searchIndexes(search, ctx, scope)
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
  if (ctx.researchIndexedUrl !== url && !indexedInChat(ctx, url)) return
  if (/^(?:www\.|old\.|new\.)?reddit\.com$/.test(host) && /\/comments\//.test(address.pathname)) return 'reddit'
  return 'web'
}

const readersOf = (url: string, channel: Channel | undefined) =>
  channel === 'youtube' ? 'YouTube' : channel === 'reddit' ? 'Reddit / Jina' : new URL(url).hostname + (channel ? ' / Jina' : '')

/** A video or a thread, through the reader that knows how. */
async function readChannel(url: string, channel: 'youtube' | 'reddit', ctx: ToolContext, signal: AbortSignal): Promise<PageReading> {
  const options = { dataDir: ctx.app.options.dataDir, signal }
  let result = channel === 'youtube'
    ? await reach.run({ channel, action: 'subtitle', url, lang: language().lang }, options)
    : await reach.run({ channel, action: 'read', url }, options)
  if (channel === 'youtube' && result.status === 'empty') result = await reach.run({ channel, action: 'read', url }, options)
  const item = result.status === 'ok' ? result.items[0] : undefined
  if (!item) return { url, title: new URL(url).hostname, text: '', at: Date.now(), gap: result.status === 'blocked' ? 'refused' : result.status === 'timeout' ? 'late' : result.status === 'empty' ? 'empty' : 'failed', note: reasonOf(result.status) }
  const about = [item.kind === 'subtitle' ? 'Subtítulos' : item.kind === 'description' ? 'Descripción del vídeo' : '', item.author, dayOf(item.published)].filter(Boolean).join(' · ')
  return { url: item.url, title: item.title, text: item.text, at: Date.now(), ...(item.published ? { published: item.published } : {}), ...(about ? { about } : {}) }
}

/** What the model reads of a page: whole when it fits, and otherwise the part about what is being looked for. */
function pageText(page: PageReading, words: string | undefined, room: number): string {
  const minutes = Math.floor((Date.now() - page.at) / 60_000)
  const head = [`# ${page.title}`, page.arrived ?? page.url, page.about, minutes && `Copia de hace ${minutes} min. Con mode full se pide de nuevo.`].filter(Boolean).join('\n')
  const text = page.text.length <= room ? page.text : words ? searchPassage(page.text, words, room) : truncate(page.text, room)
  return [page.note, (text || !page.gap) && head + '\n\n' + text, page.partial && 'La página no llegó entera.'].filter(Boolean).join('\n\n')
}

const webFetch = defineTool<WebFetchArgs>({
  name: 'web_fetch', group: 'web',
  description: 'Lee una página, un hilo público o los subtítulos de un vídeo encontrado con web_search. Puedes enviar una lista de enlaces.',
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
        return await reads.share(JSON.stringify([url, full]), ctx.signal, async signal => {
          if (channel === 'youtube' || channel === 'reddit') return readChannel(url, channel, ctx, signal)
          const page = await readPage(url, { signal, full, allow: target => !ctx.app.storeWeb || !directLinkOnly(target) })
          return channel && canFill(page) ? await readThroughJina(url, { signal }) ?? page : page
        }, page => !page.gap && !page.partial, full)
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
    const room = pages.length === 1 ? PAGE_ROOM : roomEach(pages.map(page => page.text.length), BATCH_ROOM)
    const words = a.find?.trim() || (pages.length > 1 ? reads.asked : undefined)
    const moved = pages.length === 1 && found[0] && found[0].url !== targets[0] ? { pageRedirect: { from: targets[0]!, to: found[0].url } } : {}
    return { content: pages.map(page => pageText(page, words, room)).join('\n\n---\n\n'), tainted: true, ...moved,
      searchUrls: found.map(page => page.url), researchSources: found.map(({ url, title }) => ({ url, title })),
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
