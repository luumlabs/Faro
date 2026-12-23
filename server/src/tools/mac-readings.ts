/*
 * What each conversation has heard of the apps of the Mac. The helper always answers with the window as it is; here is
 * kept what each conversation was told of it: to tell it next only what changed, and to send each step with the mark of
 * the control the model chose (native/macctl ControlMark), so that it reaches that one or none. Two conversations in the
 * same app each have their own. In memory only.
 */

/** A row of an outline as the helper writes it (native/macctl StateText.line): `  [12] Button "Guardar" (Press)`. */
interface Row { id: number; depth: number; text: string }

/** What the helper answers of a window, as far as this needs it. */
interface Window {
  app?: { name?: string; bundleId?: string | null; pid?: number }
  text?: string
  marks?: Record<string, string>
  /** Which helper process numbered its elements (MacEngine.numbering). */
  numbering?: number
}

interface Heard {
  /** Every name the app has gone by here: its own, its bundle id, its process and those it was asked for by. */
  names: Set<string>
  pid?: number
  numbering?: number
  rows: Row[]
  marks: Map<number, string>
}

/** By conversation, the app it heard of last first. */
const heard = new Map<string, Heard[]>()
const APPS = 12
const CONVERSATIONS = 300
const MARKS = 4000

const key = (name: unknown) => String(name ?? '').trim().toLowerCase()

/** The rows of an outline, or none when some line is not a row (then it is told whole). */
function rowsOf(outline: string): Row[] {
  const rows: Row[] = []
  for (const line of outline.split('\n')) {
    const row = /^( *)(\[(\d+)\] .*)$/.exec(line)
    if (!row) return []
    rows.push({ id: Number(row[3]), depth: row[1]!.length, text: row[2]! })
  }
  return rows
}

/**
 * What changed in a window: rows that appeared, changed or went away, by their numbers; empty when nothing did.
 * Undefined when that says it badly (a row that moved, a number twice) or is not clearly shorter than the window.
 */
export function changes(before: Row[], now: Row[]): string | undefined {
  if (before.length === now.length && now.every((row, i) => row.text === before[i]!.text && row.depth === before[i]!.depth)) return ''
  const inPlace = (rows: Row[]) => {
    const above: Row[] = []
    const places = new Map<number, { row: Row; at: number; in?: number }>()
    for (const [at, row] of rows.entries()) {
      while (above.length && above.at(-1)!.depth >= row.depth) above.pop()
      places.set(row.id, { row, at, in: above.at(-1)?.id })
      above.push(row)
    }
    return places
  }
  const was = inPlace(before), is = inPlace(now)
  if (was.size < before.length || is.size < now.length) return undefined
  const lines: string[][] = [[], [], []]
  let last = -1
  for (const [id, { row, in: parent }] of is) {
    const old = was.get(id)
    if (!old) lines[0]!.push(`+ ${row.text}`)
    else {
      if (old.at < last || old.in !== parent || old.row.depth !== row.depth) return undefined
      last = old.at
      if (old.row.text !== row.text) lines[1]!.push(`~ ${row.text}`)
    }
  }
  for (const row of before) if (!is.has(row.id)) lines[2]!.push(`- ${row.text}`)
  const all = lines.flat()
  return all.length * 2 < now.length ? all.join('\n') : undefined
}

/** The same, between two outlines as they were told; undefined too when they are of two windows. */
export function changed(before: string, now: string): string | undefined {
  const was = rowsOf(before), is = rowsOf(now)
  return was.length && was[0]!.id === is[0]?.id ? changes(was, is) : undefined
}

/** What a conversation has heard of an app, by any of its names. */
export function heardOf(conversationId: string, app: string | undefined): Heard | undefined {
  return heard.get(conversationId)?.find((h) => h.names.has(key(app)))
}

/** The app a call named answered by its own names: from now on it goes by both. */
export function alsoCalled(conversationId: string, asked: unknown, app: Window['app']) {
  if (!key(asked)) return
  heard.get(conversationId)?.find((h) => [app?.bundleId, app?.name].some((n) => key(n) && h.names.has(key(n))))?.names.add(key(asked))
}

function entry(conversationId: string, st: Window, asked: unknown): Heard {
  const mine = heard.get(conversationId) ?? []
  const names = [st.app?.bundleId, st.app?.name].map(key).filter(Boolean)
  if (!names.length) names.push(key(asked))
  let h = mine.find((h) => names.some((n) => h.names.has(n)))
  if (h) mine.splice(mine.indexOf(h), 1)
  // The app started again, or the helper did: its numbers are of other elements now.
  if (!h || h.pid !== st.app?.pid || h.numbering !== st.numbering) h = { names: h?.names ?? new Set(), pid: st.app?.pid, numbering: st.numbering, rows: [], marks: new Map() }
  for (const name of [...names, key(asked), key(st.app?.pid)]) if (name) h.names.add(name)
  mine.unshift(h)
  mine.length = Math.min(mine.length, APPS)
  heard.delete(conversationId)
  heard.set(conversationId, mine)
  if (heard.size > CONVERSATIONS) heard.delete(heard.keys().next().value!)
  return h
}

function keepMarks(h: Heard, st: Window, rows: Row[]) {
  for (const { id } of rows) {
    h.marks.delete(id)
    const mark = st.marks?.[id]
    if (mark) h.marks.set(id, mark)
  }
  for (const id of h.marks.keys()) {
    if (h.marks.size <= MARKS) break
    h.marks.delete(id)
  }
}

/**
 * A window as a conversation is to hear it, and from now on has heard it: what changed since the last time, when that
 * is clearly shorter, or all of it (`whole`: always). `outline`: its rows as they will be told.
 */
export function hear(conversationId: string, st: Window, asked: unknown, outline: string, whole = false): { text: string } | { diff: string } | { unchanged: true } {
  const h = entry(conversationId, st, asked)
  const rows = rowsOf(outline)
  // Another window has another root.
  const news = whole || !rows.length || h.rows[0]?.id !== rows[0]!.id ? undefined : changes(h.rows, rows)
  h.rows = rows
  keepMarks(h, st, rows)
  return news === undefined ? { text: outline } : news ? { diff: news } : { unchanged: true }
}

/** Some rows of a window that a conversation hears of by themselves (a search): the next reading still tells what changed since the last one. */
export function hearRows(conversationId: string, st: Window, asked: unknown, outline: string) {
  keepMarks(entry(conversationId, st, asked), st, rowsOf(outline))
}

/** The control said something else than what was read, and the conversation is told what: what it does there next is on what it was told. */
export function toldChanged(conversationId: string, app: string | undefined, element: number) {
  heardOf(conversationId, app)?.marks.delete(element)
}
