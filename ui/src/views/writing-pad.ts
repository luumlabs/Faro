/** A scratchpad belongs only to the current view. Never silently truncate text
 * sent to the system model, including multi-byte characters. */
export function writingRequest(draft: string, request: string): string | undefined {
  const prompt = request.trim()
  if (!prompt) return
  const text = draft.trim() ? JSON.stringify({ draft, request: prompt }) : prompt
  if (new TextEncoder().encode(text).length <= 6000) return text
}

export function listItems(text: string) {
  return text.split(/\r?\n/).map(line => {
    const entry = line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '')
    const checked = /^\[x\]\s+/i.test(entry)
    return { text: entry.replace(/^\[[ x]\]\s+/i, '').trim(), checked }
  }).filter(item => item.text)
}

export function checklist(text: string, toggle?: number): string {
  return listItems(text).map((item, index) =>
    (item.checked !== (index === toggle) ? '[x] ' : '[ ] ') + item.text
  ).join('\n')
}

export type LocalTurn = { question: string; answer: string; mode: 'search' | 'model' }
export function localThread(id: number) {
  return { id, draft: '', list: false, previous: undefined as string | undefined,
    request: '', turns: [] as LocalTurn[] }
}
export type LocalThread = ReturnType<typeof localThread>

/** Explicitly refuse an oversized current document. The model sees only complete
 * pairs from the current thread. A search result is not an instruction. */
export function chatRequest(draft: string, request: string, turns: readonly LocalTurn[]) {
  const base = writingRequest(draft, request)
  if (!base) return
  const history: { question: string; answer: string }[] = []
  const encoder = new TextEncoder()
  let text = base
  for (let i = turns.length - 1; i >= 0; i--) {
    const { question, answer, mode } = turns[i]!
    if (mode !== 'model') continue
    history.unshift({ question, answer })
    const candidate = JSON.stringify({ draft, history, request: request.trim() })
    if (encoder.encode(candidate).length > 6000) break
    text = candidate
  }
  return text
}

const tokens = (s: string) => new Set(s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu))

/** Offline retrieval. Rank original passages instead of generating a reply on
 * a device that has no local model. Never search a different session. */
export function findPassages(text: string, query: string): string[] {
  const words = tokens(query)
  if (!words.size) return []
  const rows = text.split(/\n+|(?<=[.!?])\s+/u).map(x => x.trim()).filter(Boolean)
  const corpus = rows.map(row => tokens(row))
  const counts = new Map<string, number>()
  for (const line of corpus) for (const word of line)
    if (words.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1)
  return rows.map((row, index) => {
    let score = 0
    for (const w of corpus[index]!) {
      const n = counts.get(w)
      if (n) score += Math.log(1 + rows.length / n) * Math.min(w.length, 5)
    }
    return { row, score }
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score)
    .slice(0, 3).map(x => x.row)
}

export function localAgenda(threads: readonly LocalThread[]) {
  return threads.flatMap(thread => thread.list
    ? listItems(thread.draft).map((item, index) => ({ ...item, index, id: thread.id }))
    : [])
}
