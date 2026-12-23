import type { ToolGroup } from '../agents/agents.ts'
import { say } from '../i18n/index.ts'
import type { ModelInfo } from '../providers/types.ts'
import { defineTool, obj, type Tool } from './types.ts'

/** What each group is for, as `more_tools` offers it. */
const FOR: Partial<Record<ToolGroup, string>> = {
  memory: 'memoria y habilidades', tasks: 'agenda, recordatorios y rutinas', notify: 'avisos y preguntas', web: 'buscar y leer en la web', browser: 'tu propio navegador',
  credentials: 'Cofre', payments: 'pagos', files: 'archivos', apps: 'calendario y recordatorios de Apple', mail: 'correo', contacts: 'contactos', notes: 'notas',
  shortcuts: 'atajos', messages: 'mensajes', images: 'crear imágenes', visuals: 'gráficas y presentaciones', plugins: 'extensiones', shell: 'terminal', mcp: 'conectores', mac: 'las apps de la Mac',
}

/** Beside her, over the window she has in front; looking at one thing by itself; in a chat, with only what is used every day; or nothing at all. */
export type Hand = 'beside' | 'look' | 'few' | 'none'

/** What brings a tool: its group, or its connector, each on its own (one of them may have more tools than all the rest). */
export const bringsIt = (t: Tool): string => t.connector?.name ?? t.group

/**
 * A few tools at hand and the rest a step away. Every tool travels whole with every request, so a turn whose work is
 * known from the start (over the window she has in front, or a look at one thing while nobody asks) would pay for a
 * hundred to use five, and read them all before its first word. It has what that work uses, and `more_tools` brings
 * the others, by groups. One it calls by its name without having asked is there too, like any of its own.
 */
export abstract class AtHand {
  /** How it is told of it (agents/prompt.ts): nothing when it has everything. */
  abstract readonly how: Hand | undefined
  /** What it has asked for (`bringsIt`). */
  protected readonly open: Set<string>
  private rest: Tool[] = []

  constructor(open = new Set<string>()) {
    this.open = open
  }

  /** What it has from the start. */
  protected abstract near(all: Tool[], vision: boolean): Tool[]
  /** What it may ask for. */
  protected abstract far(all: Tool[]): Tool[]

  /** Moves when what it can use does. */
  get reach(): string {
    return [...this.open].join()
  }

  /** What her words already ask for is there without another step to fetch it. */
  bring(group: ToolGroup) {
    this.open.add(group)
  }

  /** What a refusal says to use instead is there for the next step, without one more to fetch it. */
  instead(refusal: string) {
    const said = new Set(refusal.split('\n', 1)[0]!.match(/[a-z]+(?:_[a-z]+)+/g))
    for (const t of this.rest) if (said.has(t.name)) this.open.add(bringsIt(t))
  }

  tools(all: Tool[], vision: boolean): Tool[] {
    const near = this.near(all, vision)
    this.rest = this.far(all).filter((t) => !near.includes(t))
    const closed = [...new Set(this.rest.map(bringsIt))].filter((g) => !this.open.has(g))
    return [...near, ...this.rest.filter((t) => this.open.has(bringsIt(t))), ...(closed.length ? [moreTools(this.open, closed, this.rest)] : [])]
  }

  named(tools: Tool[], name: string): Tool[] {
    const tool = tools.some((t) => t.name === name) ? undefined : this.rest.find((t) => t.name === name)
    if (!tool) return tools
    this.open.add(bringsIt(tool))
    return [...tools, tool]
  }
}

/** What a turn has at hand with the model it thinks with, which may be one that uses no tools (`ModelInfo.tools`). */
export const atHand = (hand: AtHand, all: Tool[], info: ModelInfo | undefined): Tool[] => (info?.tools === false ? [] : hand.tools(all, info?.vision ?? false))
export const howAtHand = (hand: AtHand, info: ModelInfo | undefined): Hand | undefined => (info?.tools === false ? 'none' : hand.how)

/** What each brings; the few that are left of one whose others are at hand, by their names. */
function forWhat(group: string, rest: Tool[]): string {
  const brings = rest.filter((t) => bringsIt(t) === group)
  if (brings[0]?.connector) return 'conector'
  return brings.length < 4 ? brings.map((t) => t.name).join(', ') : FOR[group as ToolGroup] ?? group
}

const moreTools = (open: Set<string>, closed: string[], rest: Tool[]) => defineTool<{ groups: string[] }>({
  name: 'more_tools', group: 'memory',
  description: `Trae otras herramientas tuyas, cuando no te bastan las que tienes a mano: ${closed.map((g) => `${g} (${forWhat(g, rest)})`).join(', ')}.`,
  parameters: obj({ groups: { type: 'array', minItems: 1, items: { type: 'string', enum: closed } } }, ['groups']),
  describe: () => ({ tool: 'more_tools', category: 'memory', tier: 0, title: say('agentTools.traerMas'), details: {} }),
  async run({ groups }) {
    const wanted = closed.filter((g) => Array.isArray(groups) && groups.includes(g))
    for (const g of wanted) open.add(g)
    return { content: wanted.length ? 'Ya las tienes.' : `Elige entre: ${closed.join(', ')}.` }
  },
})
