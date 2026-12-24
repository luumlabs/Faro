import type { App } from '../app.ts'
import { bus } from '../bus.ts'
import { language } from '../i18n/index.ts'
import { ERASE } from '../services/erase.ts'
import type { ToolContext } from '../tools/types.ts'
import { ADDRESS, addressOf, urlOrigin } from '../tools/provenance.ts'
import { clip, id, now, parseJson, UserError } from '../util.ts'
import { withoutAuthenticationAnswers } from './authentication.ts'
import type { Matter } from './matters.ts'
import { detectStoredSecret } from './memory.ts'
import { quote } from './told.ts'
import { agoWords } from './when.ts'

/*
 * What Faro finds out by itself. Whoever looks after somebody's things keeps a folder for each: what they learned the
 * last time, where they read it, what they left ready, when it is worth looking again. Without it every look starts
 * from nothing and what it learned goes with it.
 *
 * There is a folder for each thing in hand (memory/matters.ts), one for tomorrow, one for what comes in, and one for
 * each thing Faro keeps an eye on by itself. The round (services/round.ts) works on them one at a time; whoever talks
 * with her reads them (memory_open), and she sees them where she sees what is in hand.
 */

export type FolderKind = 'matter' | 'day' | 'inbox' | 'watch'
/** `rest`: she said to leave it. `no`: she does not want it followed, and it is not proposed again. */
export type FolderStatus = 'on' | 'rest' | 'no'

export interface Folder {
  id: string
  agentId: string
  kind: FolderKind
  matterId: string | null
  title: string
  /** Of what is watched: why it matters to her, and what of hers it comes from. */
  why: string
  ref: string | null
  status: FolderStatus
  /** When it is worth looking again, and at what, as the last look left it. */
  nextAt: string | null
  nextWhat: string
  /** Minutes between looks, for what is watched. */
  every: number | null
  lastAt: string | null
  looks: number
  /** How many looks in a row found nothing, and how many could not look. */
  empty: number
  failures: number
  /** The last of its notes she has read. */
  seen: number
  bank: number
  createdAt: string
}

/** Where something was read: a page, or a mail (no address). `sought`: what it asked the web, so that the next look does not begin by asking the same. */
export interface NoteSource {
  title: string
  url?: string
  sought?: true
}

export interface FolderNote {
  seq: number
  folderId: string
  /** `asked`: something she asked about it in a chat, with whether Faro had it (`had`). */
  kind: 'note' | 'asked'
  text: string
  /** What is left ready for her, whole. */
  ready: string
  sources: NoteSource[]
  /** The notice or the question it was told with. */
  told: string | null
  had: boolean | null
  tainted: boolean
  bank: number
  createdAt: string
}

/** What was found, with what it is of and the reference it opens with. */
export interface FoundSince {
  kind: FolderKind
  title: string
  ref: string
  note: FolderNote
}

export interface NewNote {
  text: string
  ready?: string
  sources?: NoteSource[]
  told?: string
  /** The run that writes it. After reading something from outside, only the addresses that came from there are kept. */
  from?: Pick<ToolContext, 'app' | 'agent' | 'conversationId' | 'tainted'>
  tainted?: boolean
  bank?: number
  at?: Date
}

const TEXT = 700
const READY = 8000
const SOURCES = 8
/** Notes a folder keeps; those of a day, or of what came in, no longer than this. */
const KEPT = 30
const DAYS_KEPT = 14
const DAY = 86_400_000

const flat = (v: string, max: number) => clip(withoutAuthenticationAnswers(v), max)
const whole = (v: string, max: number) => {
  const t = withoutAuthenticationAnswers(v).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\n[^\n]*$/, '')}\n…`
}

/**
 * A text without the addresses the agent put together after reading something from outside: the note is read later as
 * something read, and an address in it would open then as if it had come from there (tools/provenance.ts).
 */
function onlyRead(text: string, from: NonNullable<NewNote['from']>): string {
  if (!from.tainted) return text
  return text.replace(ADDRESS, (found) => {
    const address = addressOf(found)
    const url = /^https?:\/\//i.test(address) ? address : `https://${address}`
    return urlOrigin(from as ToolContext, url) === 'agent' ? found.slice(address.length) : found
  })
}

const toFolder = (r: any): Folder => ({
  id: r.id,
  agentId: r.agent_id,
  kind: r.kind,
  matterId: r.matter_id,
  title: r.title,
  why: r.why,
  ref: r.ref,
  status: r.status,
  nextAt: r.next_at,
  nextWhat: r.next_what,
  every: r.every === null ? null : Number(r.every),
  lastAt: r.last_at,
  looks: Number(r.looks),
  empty: Number(r.empty),
  failures: Number(r.failures),
  seen: Number(r.seen_seq),
  bank: Number(r.bank),
  createdAt: r.created_at,
})

const toNote = (r: any): FolderNote => ({
  seq: Number(r.seq),
  folderId: r.folder_id,
  kind: r.kind,
  text: r.text,
  ready: r.ready,
  sources: parseJson<NoteSource[]>(r.sources, []),
  told: r.told,
  had: r.had === null ? null : !!r.had,
  tainted: !!r.tainted,
  bank: Number(r.bank),
  createdAt: r.created_at,
})

export class Folders {
  private app: App

  constructor(app: App) {
    this.app = app
  }

  find(folderId: string): Folder | undefined {
    const r = this.app.db.get('SELECT * FROM folders WHERE id = ?', folderId)
    return r && toFolder(r)
  }

  get(folderId: string): Folder {
    const f = this.find(folderId)
    if (!f) throw new UserError('Eso ya no está', 404)
    return f
  }

  all(agentId: string, kind?: FolderKind): Folder[] {
    return this.app.db.all(`SELECT * FROM folders WHERE agent_id = ?${kind ? ' AND kind = ?' : ''} ORDER BY created_at, id`, ...(kind ? [agentId, kind] : [agentId])).map(toFolder)
  }

  /** The one of something in hand, when Faro has begun one. */
  of(matterId: string): Folder | undefined {
    const r = this.app.db.get('SELECT * FROM folders WHERE matter_id = ?', matterId)
    return r && toFolder(r)
  }

  /** The one of something in hand, begun if there was none. */
  begin(m: Pick<Matter, 'id' | 'agentId'>): Folder {
    return this.of(m.id) ?? this.make({ agent_id: m.agentId, kind: 'matter', matter_id: m.id })
  }

  /** The one of tomorrow, or of what comes in: there is one of each. */
  standing(agentId: string, kind: 'day' | 'inbox'): Folder {
    const r = this.app.db.get('SELECT * FROM folders WHERE agent_id = ? AND kind = ?', agentId, kind)
    return r ? toFolder(r) : this.make({ agent_id: agentId, kind })
  }

  /** Something Faro will keep an eye on by itself. `every`: minutes between looks; none for what one look is enough for. */
  watch(agentId: string, w: { title: string; why: string; ref: string; every?: number; nextAt: string; bank?: number }): Folder {
    const f = this.make({ agent_id: agentId, kind: 'watch', title: flat(w.title, 120), why: flat(w.why, 200), ref: w.ref, every: w.every, next_at: w.nextAt, bank: w.bank ?? 0 })
    this.changed()
    return f
  }

  private make(values: Record<string, string | number | undefined>): Folder {
    const folderId = id('fol')
    const at = now()
    this.app.db.insert('folders', { id: folderId, created_at: at, updated_at: at, ...values })
    return this.get(folderId)
  }

  /** Its last notes, in the order they were written. */
  notes(folderId: string, last = 6): FolderNote[] {
    return this.app.db.all('SELECT * FROM (SELECT * FROM folder_notes WHERE folder_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq', folderId, last).map(toNote)
  }

  /** The last thing found of each of these folders. */
  latest(folderIds: readonly string[]): Map<string, FolderNote> {
    const rows = this.app.db.all(`SELECT * FROM folder_notes WHERE seq IN (SELECT MAX(seq) FROM folder_notes WHERE kind = 'note' AND folder_id IN (SELECT value FROM json_each(?)) GROUP BY folder_id)`, JSON.stringify(folderIds))
    return new Map(rows.map((r: any) => [r.folder_id, toNote(r)]))
  }

  /**
   * What Faro found out by itself, as it is told beside what it is of. A run that has read nothing from outside is only
   * told where to read what was written after reading something from there. Its moment, not how long ago it was: told
   * once in a conversation, it is told again when there is something newer.
   */
  beside(folder: Folder | undefined, o: { outside: boolean; bank?: number }): string {
    const last = folder && this.latest([folder.id]).get(folder.id)
    if (!last || last.bank > (o.bank ?? 0)) return ''
    const when = new Date(last.createdAt).toLocaleString(language().locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    return last.tainted && !o.outside
      ? `Lo has mirado por tu cuenta (${when})${last.ready ? ' y le dejaste algo listo' : ''}: léelo con memory_open antes de buscar de nuevo.`
      : `Tu último apunte (${when}): ${quote(clip(last.text, 260))}.${last.ready ? ' Le dejaste algo listo: memory_open.' : ''}`
  }

  /** What was found since then in each folder but what came in: the last of each, the newest first. */
  since(agentId: string, from: Date): FoundSince[] {
    const rows = this.app.db.all(
      `SELECT n.*, f.kind AS of, COALESCE(m.title, f.title) AS title, COALESCE(m.id, f.id) AS ref FROM folder_notes n
       JOIN folders f ON f.id = n.folder_id LEFT JOIN matters m ON m.id = f.matter_id
       WHERE n.seq IN (SELECT MAX(seq) FROM folder_notes WHERE kind = 'note' AND created_at >= ? GROUP BY folder_id) AND f.agent_id = ? AND f.kind != 'inbox' ORDER BY n.seq DESC`,
      from.toISOString(), agentId)
    return rows.map((r: any) => ({ kind: r.of, title: r.title, ref: r.ref, note: toNote(r) }))
  }

  /** Keeps what was found. Nothing when there is nothing left to keep of it (it held a password or a code), or she does not want it followed. */
  file(folderId: string, n: NewNote): FolderNote | undefined {
    const folder = this.get(folderId)
    const clean = (t: string) => (n.from ? onlyRead(t, n.from) : t)
    const text = flat(clean(n.text), TEXT)
    let ready = whole(clean(n.ready ?? ''), READY)
    if (!text || folder.status === 'no' || detectStoredSecret(text)) return undefined
    if (ready && detectStoredSecret(ready)) ready = ''
    const at = n.at ?? new Date()
    const bank = Math.max(n.bank ?? 0, 0)
    const sources = (n.sources ?? []).filter((s) => !detectStoredSecret(s.title))
    this.app.db.tx(() => {
      this.app.db.insert('folder_notes', {
        folder_id: folderId, text, ready, told: n.told, bank,
        sources: JSON.stringify([false, true].flatMap((sought) => sources.filter((s) => !!s.sought === sought).slice(0, SOURCES))),
        tainted: Number(!!n.tainted || !!n.from?.tainted),
        created_at: at.toISOString(),
      })
      this.trim(folder, at)
    })
    this.changed()
    return this.notes(folderId, 1)[0]
  }

  /** Something she asked in a chat about what this folder is of, and whether Faro had it. */
  asked(folderId: string, words: string, had: boolean, conversationId: string, at = new Date()): void {
    const folder = this.get(folderId)
    const text = flat(words, 200)
    if (!text || detectStoredSecret(text)) return
    this.app.db.tx(() => {
      this.app.db.insert('folder_notes', { folder_id: folderId, kind: 'asked', text, had: Number(had), conversation_id: conversationId, created_at: at.toISOString() })
      this.trim(folder, at)
    })
  }

  /** What she asked since then and Faro did not have, the last first. */
  missed(agentId: string, since: Date): FolderNote[] {
    return this.app.db
      .all("SELECT n.* FROM folder_notes n JOIN folders f ON f.id = n.folder_id WHERE f.agent_id = ? AND n.kind = 'asked' AND n.had = 0 AND n.bank = 0 AND n.created_at >= ? ORDER BY n.seq DESC LIMIT 20", agentId, since.toISOString())
      .map(toNote)
  }

  private trim(folder: Folder, at: Date): void {
    const { db } = this.app
    db.run('DELETE FROM folder_notes WHERE folder_id = ? AND seq NOT IN (SELECT seq FROM folder_notes WHERE folder_id = ? ORDER BY seq DESC LIMIT ?)', folder.id, folder.id, KEPT)
    if (folder.kind === 'day' || folder.kind === 'inbox') db.run('DELETE FROM folder_notes WHERE folder_id = ? AND created_at < ?', folder.id, new Date(at.getTime() - DAYS_KEPT * DAY).toISOString())
  }

  /** A look ended: whether it found anything, and when it is worth another. One that could not look only says when to try again. */
  looked(folderId: string, o: { at: Date; nextAt?: Date | null; nextWhat?: string; found?: boolean; failed?: boolean; bank?: number }): Folder {
    const f = this.get(folderId)
    const next = flat(o.nextWhat ?? '', 300)
    this.app.db.update('folders', folderId, {
      last_at: o.failed ? f.lastAt : o.at.toISOString(),
      next_at: o.nextAt ? o.nextAt.toISOString() : null,
      next_what: o.failed ? f.nextWhat : detectStoredSecret(next) ? '' : next,
      looks: f.looks + (o.failed ? 0 : 1),
      empty: o.failed ? f.empty : o.found ? 0 : f.empty + 1,
      failures: o.failed ? f.failures + 1 : 0,
      bank: Math.max(f.bank, o.bank ?? 0),
      updated_at: now(),
    })
    this.changed()
    return this.get(folderId)
  }

  /** Whether Faro goes on with it: hers to say, where she sees it. What she does not want followed keeps only its name. */
  set(folderId: string, status: FolderStatus): Folder {
    const f = this.get(folderId)
    if (!['on', 'rest', 'no'].includes(status) || (status === 'no' && f.kind !== 'watch')) throw new UserError('Eso no se puede hacer con este asunto')
    // What it keeps an eye on has an hour, or it would never go back to it; the rest waits for its turn without one.
    const again = f.kind === 'watch' ? { next_at: f.nextAt ?? now() } : {}
    this.app.db.update('folders', folderId, { status, updated_at: now(), ...(status === 'on' ? { empty: 0, failures: 0, ...again } : { next_at: null, next_what: '' }) })
    if (status === 'no') this.app.db.run('DELETE FROM folder_notes WHERE folder_id = ?', folderId)
    this.changed()
    return this.get(folderId)
  }

  /** She has read its notes up to this one. */
  read(folderId: string, seq: number): void {
    if (Number(this.app.db.run('UPDATE folders SET seen_seq = ? WHERE id = ? AND seen_seq < ?', seq, folderId, seq).changes)) this.changed()
  }

  drop(folderId: string): boolean {
    const gone = Number(ERASE.folders(this.app.db, folderId).changes) > 0
    if (gone) {
      this.app.backups.erased('folders', folderId)
      this.changed()
    }
    return gone
  }

  changed() {
    bus.publish({ type: 'folders.updated' })
  }
}

// ── How it is told ──

/**
 * A note as Faro reads it: what it says, and whether there is more. `back`, for who comes back to it: also where it was
 * read and what was looked for; `whole`: and what was left ready.
 */
export function noteLine(n: FolderNote, open: '' | 'back' | 'whole' = ''): string {
  if (n.kind === 'asked') return `- ${agoWords(n.createdAt)} te preguntó: ${quote(n.text)}${n.had ? '' : ' (no lo tenías)'}`
  const read = n.sources.filter((s) => !s.sought).map((s) => (s.url ? `${s.title} — ${s.url}` : s.title)).join('; ')
  const sought = n.sources.filter((s) => s.sought).map((s) => quote(s.title)).join(', ')
  const whole = open === 'whole' && !!n.ready
  const more = [n.told ? 'ya se lo contaste' : '', n.ready && !whole ? 'dejaste algo listo' : ''].filter(Boolean).join('; ')
  return [
    `- ${agoWords(n.createdAt)}${more ? ` (${more})` : ''}: ${n.text}`,
    ...(whole ? [`  Listo:\n${n.ready}`] : []),
    ...(open && read ? [`  Leído en: ${read}`] : []),
    ...(open && sought ? [`  Buscaste: ${sought}`] : []),
  ].join('\n')
}

/** What a list of the app shows of a folder: the last thing found, in a few words, and whether she has read it. */
export const folderView = (f: Folder, latest?: FolderNote) => ({
  id: f.id,
  kind: f.kind,
  title: f.title,
  why: f.why,
  resting: f.status !== 'on',
  nextAt: f.nextAt,
  nextWhat: f.nextWhat,
  lastAt: f.lastAt,
  ...(latest ? { note: { text: clip(latest.text, 280), at: latest.createdAt, ...(latest.ready ? { ready: true } : {}), ...(latest.seq > f.seen ? { fresh: true } : {}) } } : {}),
})

/** A note as its sheet shows it, whole. `had`: of something she asked, whether Faro had it. */
export const noteView = (n: FolderNote) => ({
  seq: n.seq,
  kind: n.kind,
  text: n.text,
  at: n.createdAt,
  ...(n.ready ? { ready: n.ready } : {}),
  ...(n.sources.some((s) => !s.sought) ? { sources: n.sources.filter((s) => !s.sought) } : {}),
  ...(n.told ? { told: true } : {}),
  ...(n.had !== null ? { had: n.had } : {}),
})
