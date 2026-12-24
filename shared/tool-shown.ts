/**
 * What the chat reads of a step's result: how it begins (how the step ended, the page it opened, why it did not come
 * out) and, of a few tools, some lines further down, word for word as ui/src/components/chat/steps.ts looks for them.
 * The rest is for the model. A page read is thousands of characters, and a phone asks for the chat's last messages at
 * every return, so only this much of a result leaves the base.
 */

/** How much of the start is sent, to the end of the word it falls in: an address is never cut. */
const HEAD = 600
/** No address is longer than this: a text without a space in so many characters is data. */
const WORD = 4000

const FURTHER: [tool: RegExp, lines: RegExp][] = [
  [/^/, /^Le pedí permiso a tu persona para «.+?»[;.]/g], // what it asked
  [/^mac_/, /^App: .+? \(/gm], // the app it was in
  [/^browser_/, /(?:^|\s)Ahora en: .*? — https?:\/\/\S+/gm], // the page it ended on
  [/^(?:web_fetch$|browser_)/, /página de verificación humana/g], // a page that was not read
  [/^(?:web_(?:fetch|reddit)$|browser_)/, /^# .*\nhttps?:\/\/\S+/gm], // each page read
  [/^web_(?:search|reddit|youtube)$/, /^- .+? — https?:\/\/\S+\s*$/gm], // each page found
  [/^web_(?:search|reddit|youtube)$/, /\nFuentes:\n[^]*/g], // the pages found, as older searches listed them
]

export function shownOfResult(tool: string | undefined, text: string): string {
  if (text.length <= HEAD) return text
  const word = text.slice(HEAD, HEAD + WORD).search(/\s|$/)
  const found: [from: number, to: number][] = [[0, word < WORD ? HEAD + word : HEAD]]
  for (const [name, lines] of FURTHER) {
    if (tool && !name.test(tool)) continue
    for (const m of text.matchAll(lines)) found.push([m.index, m.index + m[0].length])
  }
  const kept: [from: number, to: number][] = []
  for (const [from, to] of found.sort((a, b) => a[0] - b[0])) {
    const last = kept.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else kept.push([from, to])
  }
  // «…» where a line was cut, so that it never reads as a whole one.
  return kept.map(([from, to]) => text.slice(from, to) + (to === text.length || text[to] === '\n' ? '' : ' …')).join('\n')
}
