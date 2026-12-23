import type { ToolGroup } from '../agents/agents.ts'
import { say } from '../i18n/index.ts'
import { defineTool, obj, type Tool } from './types.ts'

/** What each group is for, as `more_tools` offers it. */
const FOR: Partial<Record<ToolGroup, string>> = {
  memory: 'memoria y habilidades', tasks: 'agenda, recordatorios y rutinas', notify: 'avisos y preguntas', web: 'buscar y leer en la web', browser: 'tu propio navegador',
  credentials: 'Cofre', payments: 'pagos', files: 'archivos', apps: 'calendario y recordatorios de Apple', mail: 'correo', contacts: 'contactos', notes: 'notas',
  shortcuts: 'atajos', messages: 'mensajes', images: 'crear imágenes', visuals: 'gráficas y presentaciones', plugins: 'extensiones', shell: 'terminal', mcp: 'conectores', mac: 'las apps de la Mac',
}

/**
 * A few tools at hand and the rest a step away. Every tool travels whole with every request, so a turn whose work is
 * known from the start (over the window she has in front, or a look at one thing while nobody asks) would pay for a
 * hundred to use five, and read them all before its first word. It has what that work uses, and `more_tools` brings
 * the others, by groups. One it calls by its name without having asked is there too, like any of its own.
 */
export abstract class AtHand {
  /** The groups it has asked for. */
  protected readonly open: Set<ToolGroup>
  private rest: Tool[] = []

  constructor(open = new Set<ToolGroup>()) {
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

  tools(all: Tool[], vision: boolean): Tool[] {
    const near = this.near(all, vision)
    this.rest = this.far(all).filter((t) => !near.includes(t))
    const closed = [...new Set(this.rest.map((t) => t.group))].filter((g) => !this.open.has(g))
    return [...near, ...this.rest.filter((t) => this.open.has(t.group)), ...(closed.length ? [moreTools(this.open, closed, this.rest)] : [])]
  }

  named(tools: Tool[], name: string): Tool[] {
    const tool = tools.some((t) => t.name === name) ? undefined : this.rest.find((t) => t.name === name)
    if (!tool) return tools
    this.open.add(tool.group)
    return [...tools, tool]
  }
}

/** What a group is for; of the connectors, which ones there are. */
function forWhat(group: ToolGroup, rest: Tool[]): string {
  const names = group === 'mcp' ? [...new Set(rest.flatMap((t) => t.connector?.name ?? []))] : []
  return `${FOR[group] ?? group}${names.length ? `: ${names.slice(0, 12).join(', ')}` : ''}`
}

const moreTools = (open: Set<ToolGroup>, closed: ToolGroup[], rest: Tool[]) => defineTool<{ groups: ToolGroup[] }>({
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
