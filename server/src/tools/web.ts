import { directLinkOnly } from '../../../shared/publisher-access.ts'
import { PAGE_BATCH_LIMIT } from '../../../shared/helpers.ts'
import type { Action } from '../gate/policy.ts'
import { bool, defineTool, num, obj, str, ToolError, type ToolContext, type ToolResult } from './types.ts'
import { currentSearchCommand, type SearchCommand } from './search-command.ts'
import { searxngBaseUrl } from './private-index.ts'
import { runAgentReach } from './agent-reach.ts'
import { asksOf, onReddit, openOnce, research, researchText, type Question } from './research.ts'
import { backupSearch, redditBackup } from './search-backup.ts'
import { askDuck, askInOrder, askOnline, askSearxng, type Ask } from './search-index.ts'
import { keptToOne, ordinarySearchChat, readsReddit, webSearchScope } from './search-profile.ts'
import { sha256, truncate } from '../util.ts'
import { canFill, readDrawn, readPage, readThroughJina, type PageReading } from './page-reader.ts'
import { dayOf, type Channel, type SourceStatus } from './public-rows.ts'
import { redditReader, SIGN_IN, signedInToReddit } from './reddit-session.ts'
import { readThread, threadKey, threadPassage, type ThreadComment } from './reddit-thread.ts'
import { checkOutboundUrl, checkSearchQuery, rememberOpened, urlOrigin } from './provenance.ts'
import { ResearchReads } from './research-reads.ts'
import { roomEach, searchPassage } from './search-passage.ts'
import { detectStoredSecret } from '../memory/memory.ts'
import { askForOthers, askForReddit } from '../services/setting-asks.ts'
import { say } from '../i18n/index.ts'

export const reach = { run: runAgentReach }
/** Of a search that nobody answered, or of pages that did not open: nothing came, and nothing was left half done. */
const UNREAD = { outcome: 'unverified', effect: 'none' } as const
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

/** Reddit, with her account, for whoever may read it so. */
const redditFor = (ctx: ToolContext) => readsReddit(ctx) ? redditReader(ctx.app, ctx.app.profiles.jar(ctx.agent.id), {
  byItself: !ordinarySearchChat(ctx), check: () => { if (!readsReddit(ctx)) throw new ToolError(say('web.scopeChanged')) },
}) : undefined

/** Replaceable in tests: when the agent was last told how she signs in to Reddit. */
export const invited = { at: 0 }

/**
 * Reddit was wanted and none of it could be read. She is asked, once, whether Faro reads it with her account: when it
 * looks into something in depth (`sought`), or when its browser already has her session; checking one fact does not
 * bring the question. With her yes, once a day the agent hears how she signs in, if she has not. What the model is told.
 */
async function offerReddit(ctx: ToolContext, sought: boolean): Promise<string | undefined> {
  const { app } = ctx
  const agreed = app.db.setting<boolean | null>('web.redditSession', null)
  if (agreed === false || !app.bridge.connected || app.storeWeb || scopeOf(ctx) === 'private' || !ordinarySearchChat(ctx)) return
  const signedIn = await signedInToReddit(app, app.profiles.jar(ctx.agent.id), ctx.signal)
  if (!agreed) return sought || signedIn ? askForReddit(app, ctx) : undefined
  if (signedIn !== false || invited.at > Date.now() - 24 * 60 * 60_000) return
  invited.at = Date.now()
  return `Si quiere entrar, ${SIGN_IN}: desde entonces la búsqueda lee también sus hilos.`
}

/** A page that needs a browser: Faro's own has only its site know of it. Without one, Jina's, if the search may ask others. */
const drawnBy = (ctx: ToolContext, others: boolean) => ctx.app.bridge.connected ? (url: string, signal: AbortSignal) => readDrawn(ctx.app, url, signal)
  : others ? (url: string, signal: AbortSignal) => readThroughJina(url, { signal }) : undefined

/** Everybody that a search may ask. A delayed or restored approval may only use what it described, kept as a digest and not as a private address. */
function searchPlan(ctx: ToolContext, { source, also, query, products }: ReturnType<typeof searchArgs>) {
  if (ctx.app.storeWeb || source === 'youtube') return
  const channels = new Set(asksOf({ query, also, source }).map(ask => ask.channel))
  const reddit = channels.has('reddit') && readsReddit(ctx)
  const itself = reddit ? say('web.redditHers') : 'Reddit'
  if (scopeOf(ctx) !== 'agent-reach') return { site: ['DuckDuckGo', reddit && itself].filter(Boolean).join(' · '), key: sha256(JSON.stringify(['private', reddit])), reddit }
  const instance = channels.has('reddit') ? redditBackup(ctx.app) : undefined
  const first = ['Exa', !ctx.app.bridge.connected && 'Jina', channels.has('reddit') && 'Arctic Shift'].filter(Boolean).join(' / ')
  const others = [channels.has('web') && 'Mwmbl', (products || channels.has('reddit') && !instance) && 'DuckDuckGo', instance && 'SearXNG'].filter(Boolean).join(' / ')
  const site = [source === 'reddit' ? itself : channels.has('reddit') ? 'Web + ' + itself : 'Web', first, others].join(' · ')
  return { site, key: sha256(JSON.stringify([site, products, instance?.url])), instance, reddit }
}

const reasonOf = (status: SourceStatus) => say(status === 'empty' ? 'web.reachEmpty' : status === 'blocked' ? 'web.reachBlocked' :
  status === 'rate-limited' ? 'web.reachLimited' : status === 'timeout' ? 'web.reachTimeout' : 'web.reachUnavailable')

async function searchVideos(query: string, limit: number, ctx: ToolContext): Promise<ToolResult> {
  const { status, items } = await reach.run({ action: 'search', query, limit }, { dataDir: ctx.app.options.dataDir, signal: ctx.signal })
  if (status !== 'ok' || !items.length) return { content: reasonOf(status), tainted: true, researchSources: [], ...(status === 'empty' ? {} : UNREAD) }
  return {
    content: items.map(item => ['# ' + item.title, item.url, ['Vídeo', item.author, dayOf(item.published)].filter(Boolean).join(' · '), item.text].filter(Boolean).join('\n')).join('\n\n'),
    tainted: true, reachResult: true,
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
      researchSources: urls.map(url => ({ url, title: new URL(url).hostname, listing: true })) }
  } catch {
    ctx.signal?.throwIfAborted()
    return { content: say('web.reachUnavailable') + why, ...UNREAD, researchSources: [] }
  }
}

/** The search itself (research.ts), with the indexes that this chat may ask and the rules of its person. */
async function searchWeb(args: ReturnType<typeof searchArgs>, ctx: ToolContext, index: 'agent-reach' | 'private' | 'searxng'): Promise<ToolResult> {
  const { query, also, limit, products } = args
  const source = args.source as Question['source']
  const hosted = index === 'agent-reach'
  const plan = index === 'searxng' ? undefined : searchPlan(ctx, args)
  const agreed = plan && (!ctx.action || ctx.action.searchBackup === plan.key)
  // Whoever is asking may turn to a private search, or the approval may be from before: look again before anything leaves.
  const allowed = () => {
    if (index === 'searxng' ? !currentSearchCommand(ctx, 'searxng', query) || ctx.commandInstanceUrl !== searxngBaseUrl(ctx.app)
      : ctx.app.storeWeb || scopeOf(ctx) !== index) throw new ToolError(say('web.scopeChanged'))
    for (const words of [query, ...also]) checkSearchQuery(ctx, words)
  }
  const reads = ctx.researchReads ?? new ResearchReads()
  // Two who look for the same thing at once, a chat and its helpers, are one search. With her yes to Reddit it is another.
  const found = await reads.share(JSON.stringify([index, args, plan?.reddit]), ctx.signal, signal => {
    const check = () => {
      signal.throwIfAborted()
      allowed()
    }
    const ask = (asks: Ask[]) => index === 'private' ? askInOrder(asks, { signal, check, ask: one => askDuck(one, check, signal) })
      : index === 'searxng' ? askInOrder(asks, { signal, check, ask: one => askSearxng(ctx.app, one, signal) })
      : askOnline(asks, { signal, check, others: agreed ? async (one, turn) => {
        if (searchPlan(ctx, args)?.key !== plan.key) throw new ToolError(say('web.scopeChanged'))
        return backupSearch(one, { check, signal: turn, instance: plan.instance, products })
      } : undefined })
    return research({ query, also, source, limit }, {
      signal, check, ask, alone: !hosted, reads, draw: drawnBy(ctx, hosted), reddit: agreed && plan.reddit ? redditFor(ctx) : undefined,
      allow: url => ctx.app.policy.evaluate(ctx.agent.id, { tool: 'web_fetch', category: 'web', tier: 0, title: say('web.leerUrl', { url }), details: {}, domain: new URL(url).hostname }, true).effect === 'allow',
    })
  }, result => !result.incomplete)
  allowed()
  reads.asked = query
  const sources = [...found.pages, ...found.threads, ...found.forums]
  const comments = found.threads.flatMap(one => citedComments(one.page, one.comments))
  handOver(ctx, reads, sources.flatMap(one => one.page ?? []))
  const missed = asksOf({ query, also, source }).some(one => one.channel === 'reddit') && !found.threads.some(one => one.page)
  const redditNote = [found.redditNote, missed && await offerReddit(ctx, source === 'reddit' || also.length > 0 || /\breddit\b/i.test(query))].filter(Boolean).join(' ')
  return {
    content: researchText({ ...found, redditNote }), tainted: true, redditNote, ...(comments.length ? { redditComments: comments } : {}),
    searchUrls: [...sources, ...comments].map(one => one.url), researchSources: sources.map(({ url, title, page }) => ({ url, title, ...(page ? {} : { listing: true as const }) })),
    ...(hosted ? { reachResult: true } : {}), ...(found.turnedAway ? { searchUnavailable: true } : {}),
    ...(!sources.length && found.incomplete ? UNREAD : {}),
  }
}

/** The comments that a result shows, to be kept with it. */
const citedComments = (page: PageReading | undefined, shown: readonly ThreadComment[] = []) => shown.map(one => ({ ...one, via: page!.thread!.via }))

/** What was read can be quoted, and opens at once from the answer unless its chat leaves no trace. */
function handOver(ctx: ToolContext, reads: ResearchReads, pages: readonly PageReading[]) {
  const kept = scopeOf(ctx) !== 'private'
  for (const page of pages) {
    reads.give(page)
    if (kept && page.article && !page.partial) ctx.app.previews.keepRead(page.url, page.article, page.arrived)
  }
}

async function search(args: SearchArgs, ctx: ToolContext): Promise<ToolResult> {
  const asked = searchArgs(args, ctx)
  const { query } = asked
  const scope = scopeOf(ctx)
  if (args.commandSource) {
    if (!currentSearchCommand(ctx, args.commandSource, query)) return { content: say('web.scopeChanged'), outcome: 'blocked', endTurn: true }
    if (args.commandSource !== 'searxng') return { content: say('web.retiredCommand'), endTurn: true }
    if (!ctx.commandInstanceUrl || ctx.commandInstanceUrl !== searxngBaseUrl(ctx.app)) return { content: say('web.scopeChanged'), outcome: 'blocked', endTurn: true }
  } else if (ctx.action && ctx.action.searchScope !== scope) return { content: say('web.scopeChanged'), outcome: 'blocked' }
  if (ctx.app.storeWeb && !args.commandSource) return searchLinks(asked, ctx)
  if (asked.source === 'youtube' && scope !== 'private' && !args.commandSource) return searchVideos(query, asked.limit ?? 5, ctx)
  let result: ToolResult
  try { result = await searchWeb(asked, ctx, args.commandSource ? 'searxng' : scope) }
  catch (error) {
    ctx.signal?.throwIfAborted()
    if (!(error instanceof ToolError)) throw error
    return { content: error.message, outcome: 'blocked', researchSources: [] }
  }
  const told = (result.searchUnavailable || result.outcome === UNREAD.outcome) && keptToOne(ctx) && askForOthers(ctx.app, ctx)
  if (told) return { ...result, content: result.content + '\n\n' + told }
  if (!asked.products || !result.searchUrls?.length || !productChat(ctx)) return result
  const { productResults } = await import('./visual-media.ts')
  return productResults(ctx, result)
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
    const { query } = search
    if (args.commandSource && !currentSearchCommand(ctx, args.commandSource, query)) throw new ToolError(say('web.scopeChanged'))
    const scope = scopeOf(ctx)
    // Whoever approves it sees everything that leaves.
    const title = say('web.buscarEnLaWebQuery', { query: [query, ...search.also].join(' · ') })
    if (ctx.app.storeWeb && !args.commandSource) {
      return { tool: 'web_search', category: 'web', tier: 0, title,
        details: scope === 'private' ? {} : { Sitio: 'Mwmbl' }, searchScope: scope, searchBackup: 'mwmbl-links' }
    }
    const plan = args.commandSource ? undefined : searchPlan(ctx, search)
    const target = plan?.site ?? (args.commandSource === 'searxng' ? searxngBaseUrl(ctx.app) : args.commandSource ? '' : scope === 'private' ? 'DuckDuckGo' : 'YouTube')
    return { tool: 'web_search', category: 'web', tier: 0, title,
      details: target ? { Sitio: target } : {}, searchScope: scope, ...(plan && { searchBackup: plan.key }) }
  },
  async run(args, ctx) {
    const began = new Date().toISOString()
    const found = await search(args, ctx)
    // What is forgotten while a chat searches does not come back to it with what the search brings.
    const forgotten = ctx.researchCall && ctx.app.db.get('SELECT 1 FROM memory_tombstones WHERE created_at >= ?', began)
    return forgotten ? { content: 'Mientras buscaba se pidió olvidar algo y lo encontrado no se guardó. Repite la búsqueda si hace falta.' } : found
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
  return indexedInChat(ctx, url) ? 'web' : undefined
}

const readersOf = (url: string, channel: Channel | undefined, ctx: ToolContext) =>
  channel === 'youtube' ? 'YouTube' : threadKey(url) ? [readsReddit(ctx) ? say('web.redditHers') : 'Reddit', channel && 'Arctic Shift'].filter(Boolean).join(' / ')
    : new URL(url).hostname + (channel && !ctx.app.bridge.connected ? ' / Jina' : '')

/** The words of a video: its subtitles or, without them, its description. */
async function readVideo(url: string, ctx: ToolContext, signal: AbortSignal): Promise<PageReading> {
  const options = { dataDir: ctx.app.options.dataDir, signal }
  let result = await reach.run({ action: 'subtitle', url }, options)
  if (result.status === 'empty') result = await reach.run({ action: 'read', url }, options)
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
      details: hosted || targets.some(url => threadKey(url)) && readsReddit(ctx) ? { Sitio: [...new Set(targets.map((url, i) => readersOf(url, channels[i], ctx)))].join(', ') } : {},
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
        return await openOnce(reads, url, ctx.signal, async signal => {
          if (channel === 'youtube') return readVideo(url, ctx, signal)
          if (threadKey(url)) return readThread(url, { signal, alone: channel !== 'reddit', session: redditFor(ctx) })
          const page = await readPage(url, { signal, full, allow: target => !ctx.app.storeWeb || !directLinkOnly(target) })
          return channel && canFill(page) ? await drawnBy(ctx, true)?.(url, signal) ?? page : page
        }, full)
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
    handOver(ctx, reads, found)
    const room = pages.length === 1 ? PAGE_ROOM : roomEach(pages.map(page => page.text.length), BATCH_ROOM)
    const words = a.find?.trim() || (pages.length > 1 ? reads.asked : undefined)
    const moved = pages.length === 1 && found[0] && found[0].url !== targets[0] ? { pageRedirect: { from: targets[0]!, to: found[0].url } } : {}
    // One of its threads that did not open is Reddit wanted, whoever gave the address.
    const offer = pages.some(page => page.gap === 'refused' && threadKey(page.url)) ? await offerReddit(ctx, true) : undefined
    const shown = pages.map(page => ({ page, ...pageText(page, words, room) }))
    const comments = shown.flatMap(one => citedComments(one.page, one.comments))
    return { content: [shown.map(one => one.text).join('\n\n---\n\n'), offer].filter(Boolean).join('\n\n'), tainted: true, ...moved, ...(comments.length ? { redditComments: comments } : {}),
      searchUrls: [...found, ...comments].map(one => one.url), researchSources: found.map(({ url, title }) => ({ url, title })),
      ...(found.some(page => new URL(page.url).hostname === 'www.youtube.com') ? { reachResult: true } : {}),
      ...(found.length ? {} : UNREAD) }
  },
})

export function productSearch() {
  const parameters = webSearch.parameters
  const products = bool('Busca productos y muestra fichas con precios comprobados. Para una tienda incluye site:dominio en query.')
  return { ...webSearch, parameters: { ...parameters, properties: { ...parameters.properties as object, products } } }
}

export const webTools = [webSearch, webFetch]
