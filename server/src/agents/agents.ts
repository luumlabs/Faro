import type { Db } from '../db.ts'
import { bus } from '../bus.ts'
import { id, now, parseJson, UserError } from '../util.ts'
import { say, sayIn } from '../i18n/index.ts'

const publishAgent = (agent: Agent) => bus.publish({ type: 'agent.updated', agent })

export type Reasoning = 'auto' | import('../../../shared/model-policy.ts').ModelEffort

export const TOOL_GROUPS = [
  'memory',
  'tasks',
  'notify',
  'web',
  'browser',
  'credentials',
  'payments',
  'mac',
  'files',
  'apps',
  'mail',
  'contacts',
  'notes',
  'shortcuts',
  'messages',
  'images',
  'visuals',
  'plugins',
  'shell',
  'mcp',
] as const
export type ToolGroup = (typeof TOOL_GROUPS)[number]

export interface Agent {
  id: string
  name: string
  role: 'main'
  glyph: string
  color: string
  tagline: string
  persona: string
  provider: string
  model: string
  reasoning: Reasoning
  tools: ToolGroup[]
  notes: string
  createdAt: string
  updatedAt: string
}

/** What Faro is made with. Its name and its line are in her language the moment it is made: from then on they are hers. */
const FARO = {
  glyph: 'lighthouse',
  color: '#D97757',
  persona:
    'Eres Faro, el asistente personal único de tu persona. Conoces su vida, proyectos, gustos y rutinas, recuerdas lo importante sin perder el hilo y te adelantas a lo que necesita. Hablas con calidez y vas al grano.',
  tools: ['memory', 'tasks', 'notify', 'web', 'browser', 'credentials', 'payments', 'mac', 'files', 'apps', 'mail', 'contacts', 'notes', 'shortcuts', 'messages', 'images', 'visuals', 'plugins', 'shell', 'mcp'] as ToolGroup[],
}

/** Her own words stay; Faro's untouched line, kept as it was written in Spanish, follows the language. */
const taglineFor = (tagline: string) => (tagline === sayIn('es', 'agents.tpl_main_tagline') ? say('agents.tpl_main_tagline') : tagline)

function toAgent(r: any): Agent {
  return {
    id: r.id,
    name: r.name,
    role: 'main',
    glyph: r.glyph,
    color: r.color,
    tagline: taglineFor(r.tagline),
    persona: r.persona,
    provider: r.provider,
    model: r.model,
    reasoning: r.reasoning,
    tools: parseJson(r.tools, []),
    notes: r.notes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export class AgentService {
  private db: Db

  constructor(db: Db) {
    this.db = db
  }

  list(): Agent[] {
    return this.db.all('SELECT * FROM agents WHERE archived = 0 ORDER BY created_at').map(toAgent)
  }

  get(agentId: string): Agent {
    const r = this.db.get('SELECT * FROM agents WHERE id = ? AND archived = 0', agentId)
    if (!r) throw new UserError(say('agents.agenteNoEncontrado'), 404)
    return toAgent(r)
  }

  main(): Agent | undefined {
    const r = this.db.get("SELECT * FROM agents WHERE role = 'main' AND archived = 0 ORDER BY created_at LIMIT 1")
    return r ? toAgent(r) : undefined
  }

  /** Faro, thinking with the model given. */
  create(input: Partial<Agent> & { template?: 'main'; provider: string; model: string }): Agent {
    const ts = now()
    const agent: Agent = {
      id: id('agt'),
      name: input.name?.trim() || say('agents.tpl_main_name'),
      role: 'main',
      glyph: input.glyph ?? FARO.glyph,
      color: input.color ?? FARO.color,
      tagline: input.tagline ?? say('agents.tpl_main_tagline'),
      persona: input.persona ?? FARO.persona,
      provider: input.provider,
      model: input.model,
      reasoning: input.reasoning ?? 'auto',
      tools: input.tools ?? FARO.tools,
      notes: '',
      createdAt: ts,
      updatedAt: ts,
    }
    this.db.insert('agents', {
      id: agent.id,
      name: agent.name,
      role: agent.role,
      glyph: agent.glyph,
      color: agent.color,
      tagline: agent.tagline,
      persona: agent.persona,
      provider: agent.provider,
      model: agent.model,
      reasoning: agent.reasoning,
      tools: JSON.stringify(agent.tools),
      notes: agent.notes,
      created_at: ts,
      updated_at: ts,
    })
    bus.publish({ type: 'agent.updated', agent })
    return agent
  }

  update(agentId: string, patch: Partial<Agent>, changed = publishAgent): Agent {
    this.get(agentId)
    // Calls from older or faulty clients still arrive as untyped JSON. Check before any field is saved.
    const textFields = ['name', 'glyph', 'color', 'tagline', 'persona', 'provider', 'model', 'reasoning', 'notes'] as const
    if (textFields.some((key) => patch[key] !== undefined && typeof patch[key] !== 'string') ||
      (patch.tools !== undefined && (!Array.isArray(patch.tools) || patch.tools.some((tool) => typeof tool !== 'string')))) throw new UserError(say('http.peticionNoValida'))
    const tools = patch.tools?.filter((t) => (TOOL_GROUPS as readonly string[]).includes(t))
    this.db.update('agents', agentId, {
      // It goes into the prompt: a name, not a paragraph.
      name: typeof patch.name === 'string' ? patch.name.trim().replace(/\s+/g, ' ').slice(0, 60) || undefined : undefined,
      glyph: patch.glyph,
      color: patch.color,
      tagline: patch.tagline,
      persona: patch.persona,
      provider: patch.provider,
      model: patch.model,
      reasoning: patch.reasoning,
      tools: tools ? JSON.stringify(tools) : undefined,
      notes: patch.notes,
      updated_at: now(),
    })
    const agent = this.get(agentId)
    changed(agent)
    return agent
  }
}
