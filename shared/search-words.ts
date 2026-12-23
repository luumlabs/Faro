/*
 * What she types to find a conversation, as words: without accents nor case, in any order, each by how it begins, so
 * «hote lisb» finds «el hotel de Lisboa». The base finds with them (server/src/agents/sheet.ts) and her screens mark
 * them in what was found (ui/src/chat/Sessions.tsx, ui/src/views/Faro.tsx).
 */

const MAX_WORDS = 8

/** Without accents nor case, and one letter where Greek writes two. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ')

/** The words of a search; none when it says too little to look for. */
export function searchWords(query: string): string[] {
  const words = [...new Set(fold(query.slice(0, 200)).match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, MAX_WORDS)
  return words.join('').length < 2 ? [] : words
}

export interface Mark {
  from: number
  to: number
  /** Which of the words it is. */
  word: number
}

/**
 * Where a text says them, in its own positions: a word that begins as one of them, up to where it was typed.
 * `inside`: wherever it is, for what was found in the middle of a word («boa» in «Lisboa»).
 */
export function wordMarks(text: string, words: readonly string[], inside = false): Mark[] {
  const marks: Mark[] = []
  if (!words.length) return marks
  // One folded letter may come from several (an accent apart), and one may fold to two: each remembers where it was.
  let folded = ''
  const from: number[] = []
  const to: number[] = []
  let at = 0
  for (const ch of text) {
    const f = fold(ch)
    if (!f && to.length) to[to.length - 1] = at + ch.length
    for (let i = 0; i < f.length; i++) {
      from.push(at)
      to.push(at + ch.length)
    }
    folded += f
    at += ch.length
  }
  const letter = /[\p{L}\p{N}]/u
  for (let i = 0; i < folded.length; i++) {
    if (!letter.test(folded[i]!) || (!inside && i > 0 && letter.test(folded[i - 1]!))) continue
    // The longest that fits: «ho» and «hotel» both begin «hotel».
    let word = -1
    words.forEach((w, n) => {
      if (folded.startsWith(w, i) && (word < 0 || w.length > words[word]!.length)) word = n
    })
    if (word < 0) continue
    marks.push({ from: from[i]!, to: to[i + words[word]!.length - 1]!, word })
    i += words[word]!.length - 1
  }
  return marks
}

/** Whether a text says every one of them. */
export function saysAll(text: string, words: readonly string[]): boolean {
  // Two of them may be the beginning of the same word («ho» and «hotel»): each on its own.
  return words.length > 0 && words.every((w) => wordMarks(text, [w]).length > 0)
}
