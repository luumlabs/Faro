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

/** What it weighs in a request, in tokens. */
export const weigh = (t: Tool): number => (t.name.length + t.description.length + JSON.stringify(t.parameters).length + 60) / 4

/** What has been asked for (`bringsIt`), the newest last, and which of each by its name. */
export type Asked = Map<string, Set<string>>

/** How many of what does not fit are said by their names. */
const NAMED = 30

/**
 * A few tools at hand and the rest a step away. Every tool travels whole with every request, so a turn whose work is
 * known from the start (over the window she has in front, or a look at one thing while nobody asks) would pay for a
 * hundred to use five, and read them all before its first word. It has what that work uses, and `more_tools` brings
 * the others, by groups. One it calls by its name without having asked is there too, like any of its own.
 *
 * What it asks for has the room that is left: the newest stays, and what was brought before it goes when both are too much.
 */
export abstract class AtHand {
  /** How it is told of it (agents/prompt.ts): nothing when it has everything. */
  abstract readonly how: Hand | undefined
  protected readonly asked: Asked
  private rest: Tool[] = []
  /** What is left for those it asks for, in tokens. */
  private room = Infinity

  constructor(asked: Asked = new Map()) {
    this.asked = asked
  }

  /** What it has from the start. */
  protected abstract near(all: Tool[], vision: boolean): Tool[]
  /** What it may ask for. */
  protected abstract far(all: Tool[]): Tool[]

  /** Moves when what it can use does. */
  get reach(): string {
    return [...this.brought()].map((t) => t.name).join()
  }

  protected ask(group: string, name?: string) {
    const names = this.asked.get(group) ?? new Set()
    if (name) names.add(name)
    this.asked.delete(group)
    this.asked.set(group, names)
  }

  /** Each whole, or not at all. Only the newest, when it is too much by itself, comes in part: what was called by its name, then what only reads. */
  private brought(): Set<Tool> {
    const brought = new Set<Tool>()
    let { room } = this
    for (const [group, names] of [...this.asked].reverse()) {
      const tools = this.rest.filter((t) => bringsIt(t) === group)
      const whole = tools.reduce((sum, t) => sum + weigh(t), 0) <= room
      if (!whole && brought.size) continue
      const rank = (t: Tool) => (names.has(t.name) ? 0 : t.connector?.reads ? 1 : 2)
      for (const t of whole ? tools : tools.toSorted((a, b) => rank(a) - rank(b))) {
        if (weigh(t) > room) continue
        brought.add(t)
        room -= weigh(t)
      }
    }
    return brought
  }

  /** What her words already ask for is there without another step to fetch it. */
  bring(group: ToolGroup) {
    this.ask(group)
  }

  /** What a refusal says to use instead is there for the next step, without one more to fetch it. */
  instead(refusal: string) {
    const said = new Set(refusal.split('\n', 1)[0]!.match(/[a-z]+(?:_[a-z]+)+/g))
    for (const t of this.rest) if (said.has(t.name)) this.ask(bringsIt(t), t.name)
  }

  /** `room`: what all of them may weigh. */
  tools(all: Tool[], vision: boolean, room = Infinity): Tool[] {
    const near = this.near(all, vision)
    this.rest = this.far(all).filter((t) => !near.includes(t))
    this.room = near.reduce((left, t) => left - weigh(t), room)
    const brought = this.brought()
    const here = new Set([...brought].map(bringsIt))
    const closed = [...new Set(this.rest.map(bringsIt))].filter((g) => !here.has(g))
    return [...near, ...this.rest.filter((t) => brought.has(t)), ...(closed.length ? [moreTools(closed, this.rest, (groups) => this.open(groups))] : [])]
  }

  /** Asks for these groups, and says which of their tools do not fit. */
  private open(groups: string[]): string[] {
    for (const group of groups) this.ask(group)
    const brought = this.brought()
    return this.rest.filter((t) => groups.includes(bringsIt(t)) && !brought.has(t)).map((t) => t.name)
  }

  named(tools: Tool[], name: string): Tool[] {
    const tool = this.rest.find((t) => t.name === name)
    if (!tool) return tools
    this.ask(bringsIt(tool), name)
    return tools.includes(tool) ? tools : [...tools, tool]
  }
}

/**
 * What a turn has at hand with the model it thinks with, which may be one that uses no tools (`ModelInfo.tools`). Half
 * of what it reads is for its instructions, the conversation and its answer.
 */
export const atHand = (hand: AtHand, all: Tool[], info: ModelInfo | undefined): Tool[] => (info?.tools === false ? [] : hand.tools(all, info?.vision ?? false, (info?.context ?? Infinity) / 2))
export const howAtHand = (hand: AtHand, info: ModelInfo | undefined): Hand | undefined => (info?.tools === false ? 'none' : hand.how)

/** What each brings; the few that are left of one whose others are at hand, by their names. */
function forWhat(group: string, rest: Tool[]): string {
  const brings = rest.filter((t) => bringsIt(t) === group)
  if (brings[0]?.connector) return 'conector'
  return brings.length < 4 ? brings.map((t) => t.name).join(', ') : FOR[group as ToolGroup] ?? group
}

const moreTools = (closed: string[], rest: Tool[], open: (groups: string[]) => string[]) => defineTool<{ groups: string[] }>({
  name: 'more_tools', group: 'memory',
  description: `Trae otras herramientas tuyas, cuando no te bastan las que tienes a mano: ${closed.map((g) => `${g} (${forWhat(g, rest)})`).join(', ')}.`,
  parameters: obj({ groups: { type: 'array', minItems: 1, items: { type: 'string', enum: closed } } }, ['groups']),
  describe: () => ({ tool: 'more_tools', category: 'memory', tier: 0, title: say('agentTools.traerMas'), details: {} }),
  async run({ groups }) {
    const wanted = Array.isArray(groups) ? groups.filter((g) => closed.includes(g)) : []
    if (!wanted.length) return { content: `Elige entre: ${closed.join(', ')}.` }
    const out = open(wanted)
    const more = out.length > NAMED ? ` y ${out.length - NAMED} más` : ''
    return { content: out.length ? `Tienes las que caben. Fuera quedan ${out.slice(0, NAMED).join(', ')}${more}: si necesitas una, llámala por su nombre.` : 'Ya las tienes.' }
  },
})
