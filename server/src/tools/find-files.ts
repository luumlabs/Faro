import { spawn } from 'node:child_process'
import type { Stats } from 'node:fs'
import { lstat, opendir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { defineTool, num, obj, RealSearchRefused, refuseRealSearch, str, ToolError, type ToolContext } from './types.ts'
import { agentWorkDir, protectedPathsAsync, within, workRoot, workRoots } from './seatbelt.ts'
import { fileExt } from '../services/attachments.ts'
import { convertedPicture, mediaByExt } from '../services/shared-media.ts'
import { photosLibrary, PHOTOS_PREFIX, PHOTOS_VIDEO, type PhotoItem } from './photos.ts'
import { say } from '../i18n/index.ts'
import { fileStamp, rememberSelection } from './request-scope.ts'

/*
 * The person's files, found by words, kind and how recent: to show one in the chat (show_chart, `files`) or hand it
 * on. Read only, over the home folder, and never what tools/browser.ts agentFile would refuse (Faro's data, keys,
 * mail, browsers, another agent's work), nor Library (but iCloud Drive), hidden folders or a project's downloaded
 * packages. On a Mac, Spotlight (mdfind) looks at names, titles and text. The Mac app also looks in the Photos
 * library (tools/photos.ts), where the iPhone's photos go and Spotlight does not reach; those come named «fotos:…»,
 * which show_chart takes as a path. Without Spotlight (Linux, Docker), the names under the home folder and the
 * agent's work folder are walked, within a count and a time, never into a network or FUSE mount.
 * Only a copy of Faro that may look through this computer's home searches it (App.realHome): never a development one,
 * nor a test run (refuseRealSearch).
 * A file's name can be chosen by someone else (a download): what this returns is outside content.
 */

export type FileKind = 'video' | 'photo' | 'audio' | 'document' | 'any'

/**
 * The content types of each kind, as Spotlight files them: the ones Faro can show or hand on, by name. Not the
 * broad families (public.movie, public.text): the Mac files TypeScript as a kind of movie and every script as text, so
 * a folder of code would drown the videos and documents (and make Spotlight take half a minute).
 */
const TYPES: Record<Exclude<FileKind, 'any'>, string[]> = {
  video: ['public.mpeg-4', 'com.apple.quicktime-movie', 'com.apple.m4v-video', 'org.webmproject.webm'],
  photo: ['public.jpeg', 'public.png', 'public.heic', 'public.heif', 'com.compuserve.gif', 'org.webmproject.webp', 'public.tiff', 'com.microsoft.bmp'],
  audio: ['public.mp3', 'public.mpeg-4-audio', 'com.apple.m4a-audio', 'com.microsoft.waveform-audio', 'public.aac-audio'],
  document: [
    'com.adobe.pdf',
    'org.openxmlformats.wordprocessingml.document',
    'org.openxmlformats.spreadsheetml.sheet',
    'org.openxmlformats.presentationml.presentation',
    'com.microsoft.word.doc',
    'com.microsoft.excel.xls',
    'com.apple.iwork.pages.sffpages',
    'com.apple.iwork.numbers.sffnumbers',
    'com.apple.iwork.keynote.sffkey',
    'org.oasis-open.opendocument.text',
    'public.rtf',
    'public.comma-separated-values-text',
  ],
}
/** Plain text is also what a project's license and notes are, without an extension: only what is named .txt. */
const TEXT = '(kMDItemContentType == "public.plain-text" && kMDItemFSName == "*.txt"c)'
const KIND_WORDS: Record<string, string> = { video: 'video', photo: 'foto', audio: 'audio', document: 'documento' }

/**
 * Words that say nothing of which file it is: little words of a sentence («el video de la playa») and the names of a
 * kind, which a video's name or text rarely holds (the kind is asked by its type). A kind named in them is the kind
 * looked for when none was given.
 */
const LITTLE = new Set(
  'el la los las lo un una unos unas de del al a en con por para y o e que mi mis tu tus su sus este esta estos estas ese esa aquel aquella archivo archivos the an of in on at to for with and or my your her his this that these those file files'.split(' '),
)
const KIND_NAMES: Record<string, Exclude<FileKind, 'any'>> = Object.fromEntries([
  ...'video videos vídeo vídeos película películas movie movies'.split(' ').map((w) => [w, 'video'] as const),
  ...'foto fotos fotografía fotografías imagen imágenes photo photos picture pictures image images'.split(' ').map((w) => [w, 'photo'] as const),
  ...'audio audios sonido sonidos grabación grabaciones canción canciones recording song'.split(' ').map((w) => [w, 'audio'] as const),
  ...'documento documentos document documents'.split(' ').map((w) => [w, 'document'] as const),
])

/** The words worth looking for in what the person asked, and the kind it names, if it names one. */
export function searchWords(query: string): { words: string[]; kind?: Exclude<FileKind, 'any'> } {
  const all = String(query ?? '').normalize('NFC').split(/\s+/).map(plain).filter(Boolean)
  const named = all.map((w) => KIND_NAMES[w.toLowerCase()]).find(Boolean)
  const words = all.filter((w) => !LITTLE.has(w.toLowerCase()) && !KIND_NAMES[w.toLowerCase()]).slice(0, 8)
  return { words, ...(named ? { kind: named } : {}) }
}

/**
 * Results shown at most, and paths read from Spotlight before the rest are let go. Spotlight does not sort, so all it
 * gives (up to READ_MAX: a few seconds, even for every photo of a home) is looked at to keep the newest.
 */
const SHOWN = 20
const READ_MAX = 50_000

/** One word as Spotlight takes it inside quotes: nothing that would end the string or turn it into a pattern. */
const plain = (w: string) => w.replace(/["\\*?]/g, '').trim()

/**
 * The Spotlight query for the words worth looking for (searchWords: each in the name, the title or the text; all of
 * them, or with `anyWord` any one), a kind and the last `days`. Without a kind, the kinds Faro can show (never a
 * folder of code, which the Mac files as movies and text). Undefined when it would ask for nothing.
 */
export function spotlightQuery(query: string, kind: FileKind, days?: number, anyWord = false): string | undefined {
  const parts: string[] = []
  const clauses = searchWords(query).words.map((w) => `(kMDItemFSName == "*${w}*"cd || kMDItemTitle == "*${w}*"cd || kMDItemKeywords == "*${w}*"cd || kMDItemTextContent == "${w}*"cdw)`)
  if (clauses.length) parts.push(anyWord && clauses.length > 1 ? `(${clauses.join(' || ')})` : clauses.join(' && '))
  if (days && days > 0) parts.push(`(kMDItemFSContentChangeDate >= $time.today(-${Math.ceil(days)}) || kMDItemContentCreationDate >= $time.today(-${Math.ceil(days)}))`)
  if (kind === 'any' && !parts.length) return undefined
  const types = kind === 'any' ? Object.values(TYPES).flat() : TYPES[kind]
  parts.push(`(${[...types.map((t) => `kMDItemContentType == "${t}"`), ...(kind === 'document' || kind === 'any' ? [TEXT] : [])].join(' || ')})`)
  return parts.join(' && ')
}

/** Runs mdfind over `home` and gives the paths it prints (NUL-separated), at most READ_MAX of them, or those it had when `late` came. */
function mdfind(home: string, query: string, signal: AbortSignal, late: AbortSignal): Promise<string[]> {
  return new Promise((resolve, reject) => {
    refuseRealSearch('Spotlight (spotlight.run)')
    const child = spawn('/usr/bin/mdfind', ['-0', '-onlyin', home, query], { env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'ignore'], signal })
    late.addEventListener('abort', () => child.kill(), { once: true })
    let text = ''
    let paths: string[] = []
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      text += chunk
      const done = text.split('\0')
      text = done.pop() ?? ''
      paths.push(...done.filter(Boolean))
      if (paths.length >= READ_MAX) {
        paths = paths.slice(0, READ_MAX)
        child.kill()
      }
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code && !paths.length && !child.killed) reject(new Error(`mdfind ${code}`))
      else resolve(paths)
    })
  })
}

/** The home folder searched: this computer's own, which a test run never reaches (refuseRealSearch). */
function homeFolder(): string {
  refuseRealSearch('The real home folder (fileSearch.home)')
  return homedir()
}

/** Tests substitute the index and filesystem roots so searches only see invented files. */
export const spotlight = { run: mdfind, maxMs: 20_000 }
export const fileSearch = { home: homeFolder, platform: process.platform, maxEntries: READ_MAX, maxMs: 5_000, mounts: '/proc/self/mountinfo' }

const DOCUMENT_EXTENSIONS = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'pages', 'numbers', 'key', 'odt', 'rtf', 'csv', 'txt'])

/** What a file is, by its extension: the kind a walk filters on and a result line names. */
function kindByExtension(ext: string): Exclude<FileKind, 'any'> | undefined {
  const media = mediaByExt(ext)
  if (media) return media.kind
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext) || convertedPicture(ext)) return 'photo'
  // Off a Mac a .key is a private key (TLS, or a copy of a server's own server.key), not a Keynote: never offered.
  if (ext === 'key' && fileSearch.platform !== 'darwin') return undefined
  return DOCUMENT_EXTENSIONS.has(ext) ? 'document' : undefined
}

/**
 * When a file came here, as «the last days» and the order count it: unzipped, fetched (wget) or copied with its dates
 * (cp -p), it keeps an older modification time, and its birth says when it arrived; where the file system keeps no
 * birth (0), its last change does. Spotlight's «last days» counts the creation too. Its line still gives the date of
 * its content (fileLines).
 */
export const fileDate = (st: Pick<Stats, 'mtimeMs' | 'birthtimeMs' | 'ctimeMs'>) => Math.max(st.mtimeMs, st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs)

export const sizeWords = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`)

/** One line of what was found, and when it is from (to put the newest first). */
interface Found {
  name?: string
  stamp?: string
  line: string
  at: number
}

interface FileMatch {
  stats: Stats
  path: string
  /** When it came here (fileDate): what the order goes by. */
  at: number
}

/** Keep only the newest twenty, even when a whole home matches. */
function keepNewest(matches: FileMatch[], path: string, st: Stats) {
  const at = fileDate(st)
  if (matches.length === SHOWN && at <= matches[SHOWN - 1]!.at) return
  const index = matches.findIndex((f) => f.at < at)
  matches.splice(index < 0 ? matches.length : index, 0, { path, stats: st, at })
  if (matches.length > SHOWN) matches.pop()
}

const WRITTEN: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' }

/** A name on one line: a line break or another control character in it is written out, so it cannot add a result. */
const oneLine = (s: string) => s.replace(/[\p{Cc}\u2028\u2029]/gu, (c) => WRITTEN[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

function fileLines(matches: FileMatch[], home: string): Found[] {
  return matches.map(({ path, stats, at }) => {
    const { size, mtimeMs: modified } = stats
    const ext = fileExt(path)
    const kind = kindByExtension(ext)
    const label = kind && kind !== 'document' ? KIND_WORDS[kind] : ext ? `documento ${ext.toUpperCase()}` : 'archivo'
    const name = within(path, home) ? `~/${relative(home, path)}` : path
    // The date of its content, and the day it came when that is later (unzipped, copied with its dates): an old file
    // never reads as new, and the model still sees why «the last days» found it.
    const came = day(at) > day(modified) ? ` (llegó el ${day(at)})` : ''
    return { name: basename(path), stamp: fileStamp(path, stats), line: oneLine(`${name} · ${label} · ${sizeWords(size)} · ${day(modified)}${came}`), at }
  })
}

const skipName = (name: string) => name.startsWith('.') || name === 'node_modules'

/**
 * Hidden folders, Library (but iCloud Drive, which Spotlight indexes inside it, next to private app data) and the
 * packages a project downloads (node_modules): not the person's to look through.
 */
function aside(inside: string): boolean {
  const parts = inside.split(sep)
  return isAbsolute(inside) || parts.some(skipName) || (parts[0] === 'Library' && parts[1] !== 'Mobile Documents')
}

/** The files Spotlight finds, newest first, without the folders an agent never hands on; at most READ_MAX looked at. */
async function inSpotlight(ctx: ToolContext, query: string, kind: FileKind, days?: number) {
  const given = fileSearch.home()
  const home = await realpath(given).catch(() => {
    throw new ToolError(`No encuentro su carpeta personal (${given}): no hay dónde buscar.`)
  })
  const own = await realpath(agentWorkDir(ctx.agent.id)).catch(() => undefined)
  // Every base's agents' work is closed but this agent's own folder, which lies inside one of those roots.
  const closed = [...await protectedPathsAsync(ctx.app.options.dataDir, home, workRoots(home), true)]
  let unfinished = false
  const ask = async (anyWord: boolean) => {
    const q = spotlightQuery(query, kind, days, anyWord)
    if (!q) return []
    const late = AbortSignal.timeout(spotlight.maxMs)
    const paths = await spotlight.run(home, q, ctx.signal, late)
    unfinished = late.aborted
    return paths
  }
  let paths: string[]
  try {
    paths = await ask(false)
    // Nothing has every word: any of them, the newest first all the same.
    if (!paths.length && !unfinished && searchWords(query).words.length > 1) paths = await ask(true)
  } catch (e) {
    if (ctx.signal.aborted || e instanceof RealSearchRefused) throw e
    throw new ToolError('Spotlight no respondió. Prueba otra vez en un momento.')
  }
  const matches: FileMatch[] = []
  for (const raw of paths) {
    ctx.signal.throwIfAborted()
    // Left out first by the path Spotlight gave, before anything is asked of the disk…
    const base = [home, given].find((h) => raw.startsWith(h + sep))
    if (!base || aside(relative(base, raw))) continue
    // …and then by where it really is, as agentFile would judge it.
    const path = await realpath(raw).catch(() => undefined)
    if (!path || !within(path, home) || aside(relative(home, path))) continue
    if (!(own && within(path, own)) && closed.some((c) => within(path, c))) continue
    const st = await stat(path).catch(() => undefined)
    if (st?.isFile()) keepNewest(matches, path, st)
  }
  const note = unfinished ? '(Spotlight no terminó a tiempo: puede haber archivos que no salen aquí.)'
    : matches.length && paths.length >= READ_MAX ? `(Hay muchos más: estos son los más nuevos de los ${READ_MAX} primeros. Afina con palabras o con days.)` : undefined
  return { found: fileLines(matches, home), note }
}

const folded = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Network, cluster and user-space (FUSE) file systems, and automounts: the walk does not go into them, as desktop
 * search does not (updatedb's PRUNEFS). A mount whose server went away holds a filesystem call, and the thread it runs
 * on, for good. A local disk in user space (fuseblk: NTFS, exFAT) is walked; one that hangs is left alone (stalled).
 */
const REMOTE_FS = new Set([
  'nfs', 'nfs4', 'cifs', 'smb3', 'smbfs', 'fusesmb', '9p', 'afs', 'coda', 'ncpfs', 'sfs', 'shfs', 'ftpfs', 'curlftpfs', 'davfs',
  'ceph', 'glusterfs', 'lustre', 'lustre_lite', 'gfs', 'gfs2', 'gpfs', 'ocfs', 'ocfs2', 'mfs', 'exofs', 'fuse', 'autofs',
])

/** Each mount point and the type of its file system, as this process sees them (none where there is no /proc). */
async function mountTypes(): Promise<Map<string, string>> {
  const mounts = new Map<string, string>()
  for (const line of (await readFile(fileSearch.mounts, 'utf8').catch(() => '')).split('\n')) {
    // «id parent dev root point options [tags] - type source options». The point writes a space, a tab, a line break
    // or a backslash in octal; a later mount on the same point hides the earlier one.
    const fields = line.split(' ')
    const dash = fields.indexOf('-', 6)
    if (dash > 0 && fields[dash + 1]) mounts.set(fields[4]!.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))), fields[dash + 1]!)
  }
  return mounts
}

/** The mount point a folder is on: the nearest one at or above it (none where there is no /proc). */
function mountOf(mounts: Map<string, string>, folder: string): string | undefined {
  for (let path = folder; ; path = dirname(path)) {
    if (mounts.has(path)) return path
    if (path === dirname(path)) return undefined
  }
}

/** Whether a folder is on a network, cluster or FUSE file system: the one of the nearest mount point at or above it. */
function onRemote(mounts: Map<string, string>, folder: string): boolean {
  const type = mounts.get(mountOf(mounts, folder) ?? '')
  return !!type && (REMOTE_FS.has(type) || type.startsWith('fuse.'))
}

/**
 * The mounts a search's filesystem call was still waiting on when it ended, each with how many such calls (the folder
 * itself where no mounts are known). A disk that stopped answering keeps its call, and a thread of the four Node has
 * for files, until it answers: later searches leave everything on it alone until then, whichever of its folders they
 * would reach first, and they walk one at a time (walking), so a stuck disk holds one thread, not one more per search.
 */
const stalled = new Map<string, number>()
const stalledAt = (path: string) => [...stalled.keys()].find((at) => within(path, at))

/** A search's filesystem calls, made one folder at a time, so the folder they still wait on is known when it ends. */
function folderCalls(signal: AbortSignal) {
  let current: { folder: string; mark?: string } | undefined
  return {
    async on<T>(folder: string, calls: () => Promise<T>): Promise<T> {
      signal.throwIfAborted()
      const scope: { folder: string; mark?: string } = { folder }
      current = scope
      try {
        return await calls()
      } finally {
        current = undefined
        if (scope.mark) {
          const waiting = stalled.get(scope.mark)! - 1
          if (waiting) stalled.set(scope.mark, waiting)
          else stalled.delete(scope.mark)
        }
      }
    },
    /** The search is over: the mount a call still waits on (of `mounts`, as it read them) is left alone until it answers. */
    end(mounts = new Map<string, string>()) {
      if (!current) return
      current.mark = mountOf(mounts, current.folder) ?? current.folder
      stalled.set(current.mark, (stalled.get(current.mark) ?? 0) + 1)
    },
  }
}
type FolderCalls = ReturnType<typeof folderCalls>

/** Whether a path may be asked of the disk: not on one a search still waits on, nor on a network, cluster or FUSE mount. */
const asks = (mounts: Map<string, string>, path: string) => !stalledAt(path) && !onRemote(mounts, path)

/**
 * The person's own folders as ~/.config/user-dirs.dirs names them (XDG_DOCUMENTS_DIR="$HOME/Documentos"…): only those
 * inside the home folder (`$HOME` is the one given, the walk goes by its real path) and never the home folder itself,
 * which some name as their desktop.
 */
function userDirs(text: string, given: string, home: string): string[] {
  const dirs: string[] = []
  for (const [, value] of text.matchAll(/^\s*XDG_\w+_DIR\s*=\s*"((?:[^"\\]|\\.)*)"/gm)) {
    // "$HOME/yyy" with yyy escaped as the shell would, or an absolute path.
    const named = value!.replace(/^\$HOME(?=\/|$)/, given).replace(/\\(.)/g, '$1')
    if (!isAbsolute(named)) continue
    const path = resolve(named)
    const base = [home, given].find((h) => within(path, h))
    if (base && path !== base) dirs.push(join(home, relative(base, path)))
  }
  return dirs
}

/** What a walk did not go into and why, said to the model so that it can tell the person. */
interface Unwalked {
  remote: Set<string>
  stalled: Set<string>
}

/**
 * Walks the names breadth-first, so a big tree taken first (a toolkit, a module cache, years of pictures) does not
 * spend the count before the rest: the agent's own work folder, then the person's own folders, then the rest of the
 * home folder, each folder once. True when the count ran out.
 */
async function walkNames(ctx: ToolContext, given: string, home: string, mounts: Map<string, string>, signal: AbortSignal, calls: FolderCalls, unwalked: Unwalked, visit: (path: string, name: string) => Promise<void>): Promise<boolean> {
  const real = (path: string) => (asks(mounts, path) ? calls.on(path, () => realpath(path).catch(() => undefined)) : Promise.resolve(undefined))
  const config = join(home, '.config')
  const named = asks(mounts, config) ? await calls.on(config, () => readFile(join(config, 'user-dirs.dirs'), 'utf8').catch(() => '')) : ''
  // Every base's agents' work is closed. The agent's own folder, inside one of those roots, is walked by itself, under
  // the real path of its root: a home reached through a link still has it.
  const closed = await protectedPathsAsync(ctx.app.options.dataDir, home, [join(home, 'Library'), ...workRoots(home)], true, real)
  const work = join((await real(workRoot())) ?? workRoot(), relative(workRoot(), agentWorkDir(ctx.agent.id)))
  // A folder user-dirs.dirs names is walked first only when each folder on its way from home is a real one the walk may
  // ask about: past a link, asking would go where it leads (lstat follows every name but the last), which may not
  // answer. Otherwise the walk of home judges it as any other folder, so nothing is lost: a link is not followed there
  // either, what it leads to inside home is walked with the rest, and outside home is not this search's.
  const direct = async (folder: string) => {
    let path = home
    for (const name of relative(home, dirname(folder)).split(sep).filter(Boolean)) {
      path = join(path, name)
      if (!asks(mounts, path) || !(await calls.on(path, () => lstat(path).catch(() => undefined)))?.isDirectory()) return false
    }
    return true
  }
  const queue: string[] = []
  const seen = new Set<string>()
  for (const root of [work, ...userDirs(named, given, home), home]) {
    if (seen.has(root)) continue
    seen.add(root)
    if (within(root, home) && relative(home, root).split(sep).some(skipName)) continue
    if (root !== work && [...closed].some((p) => within(root, p))) continue
    if (root !== work && root !== home && !(await direct(root))) continue
    queue.push(root)
  }
  const roots = queue.length
  let visited = 0
  for (let head = 0; head < queue.length; head++) {
    const folder = queue[head]!
    const waiting = stalledAt(folder)
    if (waiting) {
      unwalked.stalled.add(waiting)
      continue
    }
    if (onRemote(mounts, folder)) {
      unwalked.remote.add(folder)
      continue
    }
    const full = await calls.on(folder, async () => {
      // A root may be a link, which is not followed (where it leads may not answer); a queued folder could have become
      // one, or be reached through one now.
      if (head < roots && !(await lstat(folder).catch(() => undefined))?.isDirectory()) return false
      signal.throwIfAborted()
      if (await realpath(folder).catch(() => undefined) !== folder) return false
      signal.throwIfAborted()
      const dir = await opendir(folder).catch(() => undefined)
      if (!dir) return false
      try {
        for await (const entry of dir) {
          signal.throwIfAborted()
          if (++visited > fileSearch.maxEntries) return true
          if (entry.isSymbolicLink() || skipName(entry.name)) continue
          const path = join(folder, entry.name)
          if (closed.has(path) || seen.has(path)) continue
          if (entry.isDirectory()) {
            seen.add(path)
            queue.push(path)
          } else if (entry.isFile()) await visit(path, entry.name)
        }
      } catch (e) {
        signal.throwIfAborted()
        // A directory can disappear or lose read permission between entries.
        if (!(e as NodeJS.ErrnoException).code) throw e
      }
      return false
    })
    if (full) return true
  }
  return false
}

/** The folders a note names, as the result lines name them: a few, and how many more. */
function folderNames(folders: Set<string>, home: string): string {
  const names = [...folders].map((f) => oneLine(f === home ? '~' : within(f, home) ? `~/${relative(home, f)}` : f))
  return names.length > 5 ? `${names.slice(0, 5).join(', ')} y ${names.length - 5} más` : names.join(', ')
}

/**
 * The searches' walks, one after another: a search that comes while another waits on a disk starts, deadline and all,
 * once that one has ended, and so sees the disk left alone (stalled) instead of waiting on it too. It also waits, a
 * second at most (SETTLE_MS), for the call that search was in when it ended: one that only ran out of time leaves no
 * disk aside for the next.
 */
let walking: Promise<void> = Promise.resolve()
const SETTLE_MS = 1_000

/** Once `before` has ended; a cancelled turn stops waiting with its own abort reason. */
function after(before: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((done, fail) => {
    if (signal.aborted) return fail(signal.reason)
    const cancel = () => fail(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    void before.then(() => {
      signal.removeEventListener('abort', cancel)
      done()
    })
  })
}

/** Once a walk has ended, however it ended, or SETTLE_MS from now. */
function settled(walk: Promise<unknown> | undefined): Promise<void> {
  return new Promise((done) => {
    if (!walk) return done()
    const timer = setTimeout(done, SETTLE_MS)
    const end = () => {
      clearTimeout(timer)
      done()
    }
    walk.then(end, end)
  })
}

async function inNames(ctx: ToolContext, words: string[], kind: FileKind, days?: number) {
  const given = resolve(fileSearch.home())
  let release!: () => void
  const turn = new Promise<void>((done) => (release = done))
  const before = walking
  walking = before.then(() => turn)
  let walk: Promise<boolean> | undefined
  try {
    await after(before, ctx.signal)
    let home = given
    const terms = words.map(folded)
    // Spotlight counts days back from local midnight.
    const since = days ? new Date().setHours(-24 * Math.ceil(days), 0, 0, 0) : -Infinity
    const all: FileMatch[] = []
    const some: FileMatch[] = []
    // A mounted folder can stall in a filesystem call. Return the matches in hand at the deadline, counted from when
    // this walk starts, and stop the walk as soon as that call settles. A cancelled turn still gets its own abort reason.
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(fileSearch.maxMs)])
    signal.throwIfAborted()
    const calls = folderCalls(signal)
    const visit = async (path: string, name: string) => {
      const type = kindByExtension(fileExt(name))
      if (!type || (kind !== 'any' && kind !== type)) return
      const normalized = folded(name)
      const exact = terms.every((w) => normalized.includes(w))
      if (!exact && (all.length || !terms.some((w) => normalized.includes(w)))) return
      const st = await lstat(path).catch(() => undefined)
      if (!st?.isFile() || fileDate(st) < since) return
      signal.throwIfAborted()
      // The entry came from an open directory. If a parent has since become a link, discard its result.
      if (await realpath(path).catch(() => undefined) === path) keepNewest(exact ? all : some, path, st)
    }
    const unwalked: Unwalked = { remote: new Set(), stalled: new Set() }
    let stop = () => {}
    const stopped = new Promise<true>((done) => (stop = () => done(true)))
    signal.addEventListener('abort', stop, { once: true })
    let mounts: Map<string, string> | undefined
    walk = (async () => {
      mounts = await mountTypes()
      // By its real path: on some systems /home is itself a link, and the walk opens only real folders.
      if (asks(mounts, given)) home = await calls.on(given, () => realpath(given).catch(() => given))
      return walkNames(ctx, given, home, mounts, signal, calls, unwalked, visit)
    })()
    try {
      const partial = await Promise.race([walk, stopped])
      ctx.signal.throwIfAborted()
      const notes = [
        ...(partial ? ['(La búsqueda llegó a su límite. Estos resultados cubren solo una parte de las carpetas.)'] : []),
        ...(unwalked.remote.size ? [`(No entré en carpetas montadas por red o FUSE, que pueden no responder: ${folderNames(unwalked.remote, home)}.)`] : []),
        ...(unwalked.stalled.size ? [`(No entré en carpetas que no respondieron a una búsqueda anterior: ${folderNames(unwalked.stalled, home)}.)`] : []),
      ]
      return { found: fileLines(all.length ? all : some, home), note: notes.join('\n') || undefined }
    } finally {
      calls.end(mounts)
      signal.removeEventListener('abort', stop)
    }
  } finally {
    void settled(walk).then(release)
  }
}

/** Keep a Photos title on one line, inside its quotes. */
const titleWords = (s: string) => s.replace(/[«»\p{Cc}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)

/** Photos library items use the same references the chat can show. */
async function inPhotos(ctx: ToolContext, query: string, kind: 'video' | 'photo' | 'any', days: number | undefined): Promise<{ found: Found[]; note?: string }> {
  let items: PhotoItem[]
  try {
    items = await photosLibrary.search(searchWords(query).words.join(' '), { kind, days }, ctx.signal)
  } catch (e) {
    if (ctx.signal.aborted || e instanceof RealSearchRefused) throw e
    return { found: [], note: `(Fotos: ${e instanceof ToolError ? e.message : 'no respondió.'})` }
  }
  const found = items.flatMap((p): Found[] => {
    const video = PHOTOS_VIDEO.test(p.filename)
    const at = Date.parse(p.date)
    if ((kind === 'video' && !video) || (kind === 'photo' && video) || !Number.isFinite(at)) return []
    const title = titleWords(String(p.title ?? ''))
    const line = [`${PHOTOS_PREFIX}${p.id}`, KIND_WORDS[video ? 'video' : 'photo'], ...(p.size > 0 ? [sizeWords(p.size)] : []), day(at), ...(title ? [`«${title}»`] : [])].join(' · ')
    return [{ line, at }]
  })
  return { found }
}

export async function findFiles(ctx: ToolContext, a: { query?: string; kind?: string; days?: number }): Promise<{ lines: string[]; notes: string[] }> {
  // Offered only where this copy may look through the computer's home (tools/registry.ts); nothing searches it otherwise.
  if (!ctx.app.realHome) throw new ToolError('Esta copia de Faro no busca en los archivos de este equipo.')
  const query = String(a.query ?? '')
  const { words, kind: named } = searchWords(query)
  const kind: FileKind = (['video', 'photo', 'audio', 'document'] as const).find((k) => k === a.kind) ?? named ?? 'any'
  const days = Number(a.days) > 0 ? Math.min(Number(a.days), 3650) : undefined
  if (!words.length && kind === 'any' && !days) throw new ToolError('Dime qué buscar: unas palabras, un tipo (video, photo, audio, document) o unos días.')
  const mac = fileSearch.platform === 'darwin'
  const photos = mac && ctx.app.realMac && ctx.app.host === 'app' && (kind === 'video' || kind === 'photo' || kind === 'any') && (words.length || kind !== 'any')
    ? inPhotos(ctx, query, kind, days ?? (words.length ? undefined : 30)) : undefined
  const [files, library] = await Promise.all([mac ? inSpotlight(ctx, query, kind, days) : inNames(ctx, words, kind, days), photos])
  const shown = [...files.found, ...(library?.found ?? [])]
    .sort((x, y) => y.at - x.at)
    .slice(0, SHOWN)
  // Only the results actually returned by the local search. Never parse paths out of model or page text.
  const selected = rememberSelection(ctx, shown)
  const lines = shown.map(f => f.line)
  const notes: string[] = []
  if (selected === 'ambiguous') notes.push('Hay varios resultados. Para adjuntar uno, afina la búsqueda hasta identificar el archivo del encargo.')
  if (!mac) notes.push('(Busqué solo en los nombres de los archivos, en su carpeta personal y en la de trabajo.)')
  else if (ctx.app.host === 'server') notes.push('(Busqué solo en su carpeta personal con Spotlight: esta base es Faro Server, y la fototeca de Fotos solo se busca desde su app de Mac.)')
  if (files.note) notes.push(files.note)
  if (library?.note) notes.push(library.note)
  return { lines, notes }
}

export const findFilesTool = defineTool<{ query?: string; kind?: string; days?: number }>({
  name: 'find_files',
  group: 'files',
  description: 'Busca archivos suyos por palabras, tipo y días; los más nuevos primero. En la app de Mac incluye su fototeca de Fotos.',
  parameters: obj({
    query: str('Palabras'),
    kind: str('Tipo', { enum: ['video', 'photo', 'audio', 'document', 'any'] }),
    days: num('Últimos N días'),
  }),
  // Keep the policy category so existing rules for the whole group still apply to file searches. The step names the
  // Mac only where Spotlight searches one.
  describe: (a) => {
    const mac = fileSearch.platform === 'darwin'
    const title = a.query
      ? say(mac ? 'macTools.buscarArchivosQuery' : 'macTools.buscarTusArchivosQuery', { query: String(a.query).slice(0, 80) })
      : say(mac ? 'macTools.buscarArchivos' : 'macTools.buscarTusArchivos')
    return { tool: 'find_files', category: 'mac', tier: 0, title, details: {} }
  },
  async run(a, ctx) {
    const { lines, notes } = await findFiles(ctx, a)
    if (!lines.length) return { content: [fileSearch.platform === 'darwin' ? 'No encontré archivos así (Spotlight solo ve lo que tiene indexado).' : 'No encontré archivos así.', ...notes].join('\n'), tainted: true }
    const show = ctx.agent.tools.includes('visuals') ? '\nPara enseñarle uno en el chat (los videos y audios se reproducen ahí): show_chart con {"type":"files","items":[{"path":"…"}]}.' : ''
    return { content: `${[...lines, ...notes].join('\n')}${show}`, tainted: true }
  },
})
