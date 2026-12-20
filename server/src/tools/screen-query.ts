import { num, str, ToolError } from './types.ts'

export interface ScreenQuery {
  find?: string[]
  wait_ms?: number
}

export const screenQueryParams = {
  find: {
    type: 'array', minItems: 1, maxItems: 8, items: str('Texto o nombre visible, sin contraseñas ni códigos'),
    description: 'Localiza hasta ocho textos de una vez. Devuelve controles numerados, etiquetas vecinas y coincidencias repetidas en contexto.',
  },
  wait_ms: num('Con find, espera localmente hasta que aparezca cada texto (0–5000 ms). Sin captura.'),
}

const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim()

export function screenQuery(args: ScreenQuery) {
  const wait = args.wait_ms ?? 0
  if (!Number.isInteger(wait) || wait < 0 || wait > 5000 || (wait && !args.find))
    throw new ToolError('Usa wait_ms de 0 a 5000 junto con find.')
  if (args.find === undefined) return
  const names = typeof args.find === 'string' ? [args.find] : args.find
  if (!Array.isArray(names) || names.length < 1 || names.length > 8 ||
      !names.every(s => typeof s === 'string' && s.length <= 100 && normalize(s) && !/[\p{Cc}\p{Cf}]/u.test(s)))
    throw new ToolError('find necesita entre uno y ocho textos visibles de hasta 100 caracteres.')
  return { terms: [...new Set(names.map(normalize))], wait }
}

type Row = { line: string; depth: number; parent?: number; value: string; title: string; label: string; id: number }

/** Operate on the already masked AX output. The indexes in the answer always
 * come from the helper. A number or an instruction inside a label is just text. */
export function findOnScreen(text: string, terms: string[]) {
  const rows: Row[] = []
  const ancestors: number[] = []
  const ids = new Set<number>()
  let ambiguous = false
  for (const line of text.split('\n')) {
    const head = /^( *)\[(\d+)\] ([^\s]+)(.*)$/.exec(line)
    if (!head) continue
    const id = Number(head[2])
    if (!Number.isSafeInteger(id) || ids.has(id)) { ambiguous = true; continue }
    ids.add(id)
    const depth = head[1]!.length
    while (ancestors.length && rows[ancestors.at(-1)!]!.depth >= depth) ancestors.pop()
    const raw = head[4]!
    const parts = Array.from(raw.matchAll(/ (?:([a-z]+)=)?"((?:\\.|[^"\\])*)"/gu))
    const field = (name?: string) => normalize((parts.find(p => p[1] === name)?.[2] ?? '').replace(/\\(["\\])/g, '$1'))
    const title = field(), label = field('desc')
    rows.push({ id, depth, line, parent: ancestors.at(-1), title, label,
      value: [title, label, field('placeholder'), field('value')].filter(Boolean).join('\n') })
    ancestors.push(rows.length - 1)
  }

  // Share the budget fairly. Fifty identical labels must not bury a second requested field.
  const hits = terms.map(term => {
    const exact: number[] = [], prefix: number[] = [], other: number[] = []
    for (const [i, row] of rows.entries()) {
      if (row.title === term || row.label === term) exact.push(i)
      else if (row.title.startsWith(term) || row.label.startsWith(term)) prefix.push(i)
      else if (row.value.includes(term)) other.push(i)
    }
    return { exact, all: [...exact, ...prefix, ...other] }
  })
  const chosen = new Set<number>()
  let space = 5600
  const use = (i: number | undefined) => {
    if (i === undefined || chosen.has(i)) return
    const row = rows[i]
    if (!row || row.line.length + 1 > space) return
    space -= row.line.length + 1
    chosen.add(i)
  }
  for (let round = 0; round < 5; round++) for (const hit of hits) use(hit.all[round])
  const primary = [...chosen]
  for (const i of primary) {
    const row = rows[i]!
    use(row.parent)
    // Include the label next to a value, and the value or action next to a label.
    for (const j of [i - 1, i + 1]) if (rows[j]?.parent === row.parent || rows[j]?.parent === i) use(j)
  }
  const selected = [...chosen].sort((a, b) => a - b).map(i => rows[i]!)
  const line = hits.map((h, n) => (n + 1) + ' → ' + h.all.length).join(', ')
  const unique = !ambiguous && hits.length === 1 && hits[0]!.exact.length === 1 && hits[0]!.all.length === 1
    ? rows[hits[0]!.exact[0]!] : undefined
  return {
    text: selected.map(r => r.line).join('\n'),
    summary: 'Coincidencias por búsqueda: ' + line + '. ' + selected.length + ' de ' + rows.length + ' elementos visibles en este extracto.',
    found: hits.every(h => h.all.length > 0),
    unique: unique && selected.includes(unique) ? unique.id : undefined,
    ambiguous,
  }
}
