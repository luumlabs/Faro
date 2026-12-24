import { CONTEXT_BUDGET_TOKENS, type ChatMessage } from '../providers/types.ts'

/*
 * What a conversation no longer needs of what its tools read is left out of what the model is sent. What is stored
 * stays whole.
 *
 *  - A page the agent has left keeps its text and lets go of its outline: the list of links, buttons and fields is for
 *    acting on the page in front. What was read stays to be quoted, compared and answered from. Every reading of the
 *    page in front keeps its list (its references hold while the page lives, on whichever screen of it they were read).
 *  - A live Mac session reads hundreds of controls again for a one-field change. Of two readings in a row of the same
 *    window, the earlier one points at the later for the runs that are identical.
 *
 * It is done in batches: nothing goes until `batch` characters can go at once. Taking something out of the middle makes
 * whoever reads the conversation read again what comes after it, and an engine on her own computer may have to read it
 * all. In 41 real conversations (11,563 steps, Dec 2026) taking each page's list out as the next one opened changed
 * what had been read 1,357 times, some for a couple of hundred words, and she waited from twenty seconds to two minutes
 * each time; in batches of 100,000 characters it changes 74 times, and what a step carries grows by 1.6 %.
 *
 * What goes depends only on the messages before it, so what was taken out stays out and nothing else moves: the prefix
 * a provider keeps holds from one batch to the next.
 */

/** What may wait to be taken out, in characters: a sixth of what a conversation may send of itself to its model. */
export function batchOf(budgetTokens = CONTEXT_BUDGET_TOKENS): number {
  const sixth = Math.floor((budgetTokens * 4) / 6)
  // The budget of a smaller window moves a little with the tools at hand; the batches must not move with it.
  return budgetTokens >= CONTEXT_BUDGET_TOKENS ? sixth : 2 ** Math.floor(Math.log2(Math.max(1, sixth)))
}

/** What the message at `at` can say in fewer words, from the one at `since` on. */
interface Spare {
  at: number
  since: number
  content: string
}

export function lighter(messages: ChatMessage[], batch = 0): ChatMessage[] {
  const spares = [...leftPages(messages), ...repeatedRows(messages)].sort((a, b) => a.since - b.since || a.at - b.at)
  let out: ChatMessage[] | undefined
  let waiting: Spare[] = []
  let chars = 0
  for (const [i, spare] of spares.entries()) {
    waiting.push(spare)
    chars += messages[spare.at]!.content.length - spare.content.length
    // What one reading makes spare goes together.
    if (spares[i + 1]?.since === spare.since || chars < batch) continue
    out ??= messages.slice()
    for (const { at, content } of waiting) out[at] = { ...messages[at]!, content }
    waiting = []
    chars = 0
  }
  return out ?? messages
}

// ── Pages ──

/** Where a page reading of the browser lists what can be pressed on it, after its text (tools/browser.ts snapshotText). */
const OUTLINE = '\n\n## Elementos\n'
export const OLD_OUTLINE = `${OUTLINE}(Lista de una página que ya dejaste, quitada para aligerar: vuelve a leerla si necesitas actuar en ella.)`
/**
 * The page a reading is of: its address, without the fragment. Words may come before «Ahora en» on its line («No pude
 * confirmar el resultado de este paso. », tools/types.ts) and after the address « (todavía carga algo…)»,
 * tools/browser.ts); a title may hold a dash of its own.
 */
const pageOf = (content: string) => /Ahora en: [^\n]* — ([^\s#]+)/.exec(content)?.[1]

/** The readings of pages left behind, each from the reading of another page on. */
function* leftPages(messages: ChatMessage[]): Generator<Spare> {
  let front: { at: number; page: string | undefined }[] = []
  for (const [since, m] of messages.entries()) {
    if (m.role !== 'tool' || !m.toolName?.startsWith('browser_') || !m.content.includes(OUTLINE)) continue
    const page = pageOf(m.content)
    const stays = (r: (typeof front)[number]) => page !== undefined && r.page === page
    for (const { at } of front.filter((r) => !stays(r))) {
      const { content } = messages[at]!
      const text = content.slice(0, content.lastIndexOf(OUTLINE)) + OLD_OUTLINE
      if (text.length < content.length) yield { at, since, content: text }
    }
    front = [...front.filter(stays), { at: since, page }]
  }
}

// ── The Mac ──

/** Full, numbered AX trees only. A focused search, a diff or a failed read is a boundary. */
function macTree(m: ChatMessage) {
  if (m.meta?.outcome || m.meta?.next || (m.meta?.effect && m.meta.effect !== 'none')) return
  // stateText caps its output at 16k, followed by a short optional screenshot note.
  if (!m.content.startsWith('App: ') || m.content.length < 256 || m.content.length > 20_000 ||
      m.content.includes('\nCoincidencias') || m.content.includes('\n… (filas AX ')) return
  const lines = m.content.split('\n')
  const start = lines.indexOf('Interfaz:') + 1
  if (!start || lines.slice(1, start - 1).some(line => !/^(Ventanas|Menús|Foco): /.test(line))) return
  let end = start
  while (end < lines.length && /^ *\[\d+\] \S/.test(lines[end]!)) end++
  if (end > start) return { lines, start, count: end - start }
}

/**
 * The readings of a window that was read again right after. The later tree stays verbatim; in the earlier one, only
 * identical runs point at the same row numbers in it, which preserves order, depth, values, the old focus and warnings.
 * A changed or moved line always stays in its own read. The transcript, the tool call, a receipt of an action and its
 * effect are never rewritten.
 */
function* repeatedRows(messages: ChatMessage[]): Generator<Spare> {
  let earlier: { at: number; tree: ReturnType<typeof macTree> } | undefined
  for (const [since, m] of messages.entries()) {
    if (m.role !== 'tool' || m.toolName !== 'mac_ui') continue
    const later = macTree(m)
    const before = earlier
    earlier = { at: since, tree: later }
    if (!before?.tree || !later || before.tree.lines[0] !== later.lines[0]) continue
    const { lines, start, count } = before.tree
    const same = (row: number) => row < count && row < later.count && lines[start + row] === later.lines[later.start + row]
    const parts: string[] = []
    let kept = 0
    for (let row = 0; row < count;) {
      if (!same(row)) { row++; continue }
      const first = row
      let chars = 0
      while (same(row)) chars += lines[start + row++]!.length
      if (chars < 256) continue
      parts.push(...lines.slice(kept, start + first), `… (filas AX ${first + 1}–${row} idénticas en la siguiente lectura mac_ui)`)
      kept = start + row
    }
    if (kept) yield { at: before.at, since, content: [...parts, ...lines.slice(kept)].join('\n') }
  }
}
