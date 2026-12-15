import { releaseCards, releaseKey, requestedRelease, validReleaseKey } from './software-release.ts'
import { newsAgencies, newsAttribution, type NewsAgency } from './news-attribution.ts'
import { newsCardsForMonths, revisionCoverage } from './news-revisions.ts'
import { newsCardsForDay } from './news-editions.ts'
import { isIP } from 'node:net'
import { isPrivateAddress } from './netguard.ts'
import { extractRedditPostId, redditCommentKey } from '../../../shared/reddit-comment.ts'

/** Legacy on-disk shape of an indexed source. */
export interface SearchHit {
  /** Included in some checkpoints written by earlier releases. */
  wikipediaId?: number
  title: string
  url: string
  snippet: string
  source: string
  published?: string
  meta?: string
  weight?: number
  redditEvidence?: 'archive' | 'index'
  evidenceProvider?: string
}

export const recoverySources = ['publisher-archive', 'google-news', 'duckduckgo', 'openalex', 'stackoverflow', 'hackernews', 'wikipedia', 'crossref'] as const
export type RecoverySource = (typeof recoverySources)[number]

export interface ResearchSnapshot {
  version: 1
  requestKey: string
  stage: 'discovery' | 'reading'
  resumed: boolean
  previewInProgress?: true
  questionCount?: number
  newsDay?: string
  newsMonths?: string[]
  requestedAgencies?: NewsAgency[]
  completed?: { source: RecoverySource; question: number }[]
  elapsedMs?: number
  withdrawnReddit?: string[] | 'all'
  redditStatus?: 'matched' | 'empty' | 'unavailable' | 'excluded'
  hits: { hit: SearchHit; questions: number[]; preview?: true }[]
  attempts: { url: string; status: 'started' | 'missed'; detail?: string }[]
  readings: { requestedUrl: string; url: string; title: string; excerpt: string; question: number; verifiedRelease?: string; verifiedForDay?: string; newsAgency?: NewsAgency }[]
}
export const MAX_RESEARCH_SNAPSHOT_BYTES = 192 * 1024
// Three community scans of up to 170 records plus a batch hydration fit individually.
const maxWithdrawals = 600
const maxHits = 60
const maxQuestions = 6
const maxReads = 5
const maxAttempts = maxReads + 2
const secret =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:authorization|proxy-authorization)\s*:\s*(?:basic|bearer)\s+\S+|\b(?:cookie|set-cookie)\s*:\s*[^\s;=]+=[^\s;]+|\b(?:Bearer\s+[A-Za-z0-9._~-]{12,}|(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[bprs]-)[A-Za-z0-9_-]{12,})/i

function safeText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !secret.test(value)
}

function safeUrl(value: unknown): value is string {
  if (!safeText(value, 8192)) return false
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return false
  }
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (
    !/^https?:$/.test(u.protocol) ||
    u.username ||
    u.password ||
    /(^|\.)(localhost|local|internal|home\.arpa|ts\.net)$/i.test(host)
  )
    return false
  if (isIP(host) ? isPrivateAddress(host) : !host.includes('.')) return false
  const sensitiveKey =
    /(?:^|[-_])(?:token|sig|signature|apikey|api[-_]?key|awsaccesskeyid|googleaccessid|password|passwd|secret|credential|authorization|code)(?:$|[-_])/i
  return ![...u.searchParams.keys(), ...new URLSearchParams(u.hash.slice(1)).keys()].some((k) => sensitiveKey.test(k))
}

function object(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((k) => keys.includes(k))
}
function question(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < maxQuestions
}

const hitKeys = ['title', 'url', 'snippet', 'source', 'published', 'meta', 'weight', 'redditEvidence', 'evidenceProvider']
function validHit(value: unknown): value is SearchHit {
  return (
    object(value, hitKeys) &&
    safeText(value.title, 400) &&
    safeUrl(value.url) &&
    safeText(value.snippet, 700) &&
    safeText(value.source, 80) &&
    /^[a-z0-9][a-z0-9:_-]*$/i.test(value.source) &&
    (value.meta === undefined || safeText(value.meta, 320)) &&
    (value.evidenceProvider === undefined || safeText(value.evidenceProvider, 100)) &&
    (value.published === undefined || safeText(value.published, 80)) &&
    (value.weight === undefined ||
      (typeof value.weight === 'number' && Number.isFinite(value.weight) && value.weight >= 0 && value.weight <= 10)) &&
    (value.redditEvidence === undefined || value.redditEvidence === 'archive' || value.redditEvidence === 'index')
  )
}

export function withdrawnRedditUrl(withdrawn: ResearchSnapshot['withdrawnReddit'] | ReadonlySet<string>, url: string): boolean {
  if (!withdrawn) return false
  const postId = extractRedditPostId(url)
  if (!postId) return false
  if (withdrawn === 'all') return true
  const contains = (key: string) => Array.isArray(withdrawn) ? withdrawn.includes(key) : withdrawn.has(key)
  if (contains(postId)) return true
  try {
    const comment = redditCommentKey(new URL(url))
    return !!comment && contains(comment)
  } catch {
    return false
  }
}

export function parseResearchSnapshot(input: unknown): ResearchSnapshot | undefined {
  if (
    !object(input, [
      'version',
      'requestKey',
      'stage',
      'resumed',
      'previewInProgress',
      'questionCount',
      'newsDay',
      'newsMonths',
      'requestedAgencies',
      'completed',
      'elapsedMs',
      'redditStatus',
      'withdrawnReddit',
      'hits',
      'attempts',
      'readings',
    ]) ||
    input.version !== 1 ||
    (input.requestedAgencies !== undefined && (!Array.isArray(input.requestedAgencies) || input.requestedAgencies.length > newsAgencies.length ||
      !input.requestedAgencies.every(a => newsAgencies.some(agency => a === agency)) || new Set(input.requestedAgencies).size !== input.requestedAgencies.length)) ||
    (input.newsMonths !== undefined && (input.newsDay !== undefined || input.questionCount !== 1 || !Array.isArray(input.newsMonths) ||
      input.newsMonths.length !== 2 || !input.newsMonths.every(m => typeof m === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(m)) ||
      input.newsMonths[0] >= input.newsMonths[1])) ||
    (input.newsDay !== undefined && (typeof input.newsDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.newsDay) || input.questionCount !== 1)) ||
    !safeText(input.requestKey, 64) ||
    !/^[a-f0-9]{64}$/.test(input.requestKey) ||
    (input.stage !== 'discovery' && input.stage !== 'reading') ||
    typeof input.resumed !== 'boolean' ||
    (input.previewInProgress !== undefined && (input.previewInProgress !== true || input.stage !== 'reading')) ||
    (input.elapsedMs !== undefined &&
      !(
        typeof input.elapsedMs === 'number' &&
        Number.isInteger(input.elapsedMs) &&
        input.elapsedMs >= 0 &&
        input.elapsedMs <= 30_000
      )) ||
    (input.withdrawnReddit !== undefined && input.withdrawnReddit !== 'all' &&
      (!Array.isArray(input.withdrawnReddit) || input.withdrawnReddit.length > maxWithdrawals ||
        !input.withdrawnReddit.every(id => typeof id === 'string' && /^[a-z0-9]{5,10}(?:\/[a-z0-9]{1,32})?$/.test(id)) ||
        new Set(input.withdrawnReddit).size !== input.withdrawnReddit.length)) ||
    (input.redditStatus !== undefined &&
      (typeof input.redditStatus !== 'string' ||
        !['matched', 'empty', 'unavailable', 'excluded'].includes(input.redditStatus))) ||
    (input.questionCount !== undefined && (typeof input.questionCount !== 'number' || !question(input.questionCount - 1))) ||
    !Array.isArray(input.hits) ||
    input.hits.length > maxHits ||
    !Array.isArray(input.attempts) ||
    input.attempts.length > maxAttempts ||
    !Array.isArray(input.readings) ||
    input.readings.length > maxReads
  )
    return
  const inRange = (n: unknown) => question(n) && n < Number(input.questionCount ?? maxQuestions)
  if (
    input.completed !== undefined &&
    (!Array.isArray(input.completed) ||
      input.completed.length > maxQuestions * recoverySources.length ||
      !input.completed.every(
        (row) => object(row, ['source', 'question']) && recoverySources.some((s) => row.source === s) && inRange(row.question),
      ))
  )
    return
  if (
    !input.hits.every(
      (row) =>
        object(row, ['hit', 'questions', 'preview']) &&
        (row.preview === undefined || (row.preview === true && input.stage === 'reading')) &&
        validHit(row.hit) &&
        Array.isArray(row.questions) &&
        row.questions.length <= maxQuestions &&
        row.questions.every(inRange),
    )
  )
    return
  if (
    !input.attempts.every(
      (row) =>
        object(row, ['url', 'status', 'detail']) &&
        safeUrl(row.url) &&
        (row.status === 'started' || row.status === 'missed') &&
        (row.detail === undefined || (safeText(row.detail, 80) && /^lectura sin pasaje(?: · (?:(?:ruta abreviada del editor · )?HTTP [1-5]\d\d|acceso limitado por el editor|artículo sin confirmar|edición del archivo sin confirmar|edición de software sin confirmar|no se pudo confirmar la fecha solicitada))?$/.test(row.detail))),
    )
  )
    return
  if (
    !input.readings.every(
      (row) =>
        object(row, ['requestedUrl', 'url', 'title', 'excerpt', 'question', 'verifiedForDay', 'newsAgency', 'verifiedRelease']) &&
        (row.verifiedRelease === undefined || validReleaseKey(row.verifiedRelease)) &&
        (row.newsAgency === undefined || newsAgencies.some(agency => agency === row.newsAgency)) &&
        (row.verifiedForDay === undefined || (typeof row.verifiedForDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.verifiedForDay))) &&
        safeUrl(row.requestedUrl) &&
        safeUrl(row.url) &&
        safeText(row.title, 240) &&
        safeText(row.excerpt, 2_800) &&
        !!row.excerpt &&
        inRange(row.question),
    )
  )
    return
  if (input.stage === 'discovery' && input.attempts.length) {
    // Only curated documentation can be read while the other discovery sources are still running.
    const docs = new Set(input.hits.filter(row => (row.hit as SearchHit).source.startsWith('official-docs:')).map(row => (row.hit as SearchHit).url))
    if (input.attempts.some(row => !docs.has(row.url))) return
  }
  const urls = new Set(input.hits.map((row) => (row.hit as SearchHit).url))
  const attempted = new Set(input.attempts.map((row) => row.url))
  if (input.attempts.some((row) => !urls.has(row.url)) || input.readings.some((row) => !attempted.has(row.requestedUrl))) return
  const withdrawn = input.withdrawnReddit as ResearchSnapshot['withdrawnReddit']
  if (withdrawn && ([...urls].some(url => withdrawnRedditUrl(withdrawn, url)) ||
    input.readings.some(row => withdrawnRedditUrl(withdrawn, String(row.url))))) return
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_RESEARCH_SNAPSHOT_BYTES) return
  return input as unknown as ResearchSnapshot
}

/** A previous Faro may have recorded a different release as a deep reading. Revalidate before resuming or showing an interrupted search. */
export function snapshotForSoftwareRelease(snapshot: ResearchSnapshot, topics: string[]): ResearchSnapshot {
  const releases = topics.map(requestedRelease)
  if (!releases.some(Boolean)) return snapshot
  const readings = snapshot.readings.filter(r => !releases[r.question] || r.verifiedRelease === releaseKey(releases[r.question]!))
  const missed = new Map(snapshot.attempts.flatMap(a => a.detail ? [[a.url, a.detail] as const] : []))
  const hits = snapshot.hits.flatMap(row => {
    const indices = row.questions.length ? row.questions : topics.map((_, i) => i)
    const choices = indices.flatMap(i => releases[i] ? releaseCards([row.hit], readings.filter(r => r.question === i), releases[i]!, missed, topics[i]!) : [row.hit])
    return choices.length ? [{ ...row, hit: { ...choices[0]!, url: row.hit.url } }] : []
  })
  const kept = new Set(hits.map(r => r.hit.url))
  const stale = new Set(snapshot.readings.filter(r => !readings.includes(r)).map(r => r.requestedUrl))
  return { ...snapshot, hits, readings, attempts: snapshot.attempts.filter(a => kept.has(a.url) && !stale.has(a.url)) }
}

/** Old entries have no record of an edition check. Keep their cards available and read again when time allows. */
export function snapshotForNewsEditions(snapshot: ResearchSnapshot, day = snapshot.newsDay, months = snapshot.newsMonths): ResearchSnapshot {
  if ((!day && !months) || (snapshot.questionCount ?? 1) !== 1) return snapshot
  const readings = snapshot.readings.filter(r => r.verifiedForDay && (day ? r.verifiedForDay === day : months?.includes(r.verifiedForDay.slice(0, 7))))
  const selected = newsCardsForMonths(newsCardsForDay(snapshot.hits.map(row => row.hit), readings, day), readings, months)
  const key = (hit: SearchHit) => hit.source + '\n' + hit.url
  const cards = new Map(selected.map(hit => [key(hit), hit]))
  const urls = new Set(selected.map(hit => hit.url))
  const hits = snapshot.hits.flatMap(row => {
    const hit = cards.get(key(row.hit))
    return hit ? [{...row, hit}] : []
  })
  return {...snapshot, ...(day ? {newsDay: day} : {newsMonths: months}), hits, readings, attempts: snapshot.attempts.filter(attempt => urls.has(attempt.url))}
}

/** A stopped/uncertain tool can close its original message with what it actually observed. */
function renderPartial(snapshot: ResearchSnapshot): { content: string; urls: string[] } {
  const limit = 12_000
  const headings = ['Investigación parcial recuperada.']
  const parsed = parseResearchSnapshot(snapshot)
  const verified = parsed && snapshotForNewsEditions(parsed)
  if (!verified) return { content: headings[0]! + ' Sin evidencia recuperable.', urls: [] }
  if (verified.previewInProgress) headings.push('La lectura preliminar se interrumpió. Se conservan los pasajes confirmados de la selección.')
  const urls = new Set<string>()
  const total = verified.questionCount ?? Math.max(1, ...verified.hits.flatMap((row) => row.questions.map((i) => i + 1)))
  const blocks: string[] = []
  const cited = new Set<number>()
  const known = new Set<string>()
  const displayed: ResearchSnapshot['readings'] = []
  const creditRoom = newsAttribution(verified.readings, verified.hits.map(row => row.hit), verified.requestedAgencies).reduce((n,line) => n + line.length + 2, 0)
  let left = limit - creditRoom - headings[0]!.length - total * 100 - (verified.newsMonths ? 240 : 0) - 10
  for (const r of verified.readings) {
    const prefix = 'Pasaje · consulta ' + (r.question + 1) + ' · ' + r.url + '\n' + (r.title ? r.title + '\n' : '')
    const room = verified.newsMonths || verified.newsDay ? Math.floor(left / Math.max(1, verified.readings.length - displayed.length)) : 1100
    const excerpt = r.excerpt.slice(0, Math.max(0, Math.min(room, left - prefix.length - 2)))
    if (!excerpt) continue
    const block = prefix + excerpt
    blocks.push(block)
    left -= block.length + 2
    displayed.push({...r, excerpt})
    cited.add(r.question)
    known.add(r.requestedUrl)
    known.add(r.url)
    urls.add(r.url)
  }
  headings.push(...newsAttribution(displayed, verified.hits.map(row => row.hit), verified.requestedAgencies))
  if (verified.newsMonths) headings.push(...revisionCoverage(verified.newsMonths, verified.hits.map(row => row.hit), displayed))
  for (let i = 0; i < total; i++) if (!cited.has(i)) {
    const sampled = verified.hits.some(row => row.preview && row.questions.includes(i))
    headings.push('Consulta ' + (i + 1) + (sampled ? ' con pasaje preliminar.' : ' pendiente de pasaje.'))
  }
  // A historical result list can be much larger than the subset Faro actually read.
  for (const { hit, preview } of verified.hits) {
    const archived = hit.source === 'reddit' && hit.redditEvidence === 'archive' && hit.evidenceProvider === 'Arctic Shift'
    if ((!preview && !archived) || !hit.snippet || known.has(hit.url)) continue
    const status = verified.attempts.find((row) => row.url === hit.url && row.status === 'missed')?.detail
    const labels = [hit.title, hit.published, hit.meta, status].filter(Boolean)
    const header = 'Ficha de ' + (hit.evidenceProvider ?? hit.source) + ' · ' + labels.join(' · ') + ' — ' + hit.url
    if (header.length + 2 > left) continue
    const snippet = hit.snippet.slice(0, Math.max(0, Math.min(420, left - header.length - 3)))
    const line = snippet ? header + '\n' + snippet : header
    blocks.push(line)
    left -= line.length + 2
    urls.add(hit.url)
  }
  return { content: [...headings, ...blocks].join('\n\n'), urls: [...urls] }
}

export const partialResearchContent = (snapshot: ResearchSnapshot): string => renderPartial(snapshot).content
export const partialResearchUrls = (snapshot: ResearchSnapshot): string[] => renderPartial(snapshot).urls
