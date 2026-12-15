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
