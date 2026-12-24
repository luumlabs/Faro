import type { Db } from '../db.ts'
import { localModelHost } from '../host-paths.ts'
import type { ProviderService } from '../providers/service.ts'

/*
 * Side providers: dictation, reading aloud and web search use whichever service the person connected (Venice, OpenAI,
 * Groq…), which is not always the one Faro thinks with. Her memory is searched by meaning only with the provider Faro
 * thinks with (memory/embeddings.ts), never another one she connected for something else. Her choice of provider is
 * respected:
 *
 * - With a model on her Mac ('local', or any provider pointed at this Mac) its text stays on the Mac, and no memory
 *   goes to a remote embedder.
 * - An incognito chat keeps its text on the Mac.
 * - Her memories are embedded by the provider Faro thinks with, by the Mac's own model if she turned it on, or by
 *   nothing (then Faro searches them by words).
 * - An embedder on the Mac (its own model, a model server on it) is not remote: nothing above holds it back.
 *
 * Where the Mac can do the work (Mac dictation and voices, search by words, DuckDuckGo instead of Venice's search),
 * it does; otherwise that feature is skipped for that text.
 */

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|::1|\[::1\])$/i

type Deps = { db: Db; providers: Pick<ProviderService, 'list'> }

/** A provider that runs on this Mac: nothing sent to it leaves the house. */
export function isOnDevice(deps: Pick<Deps, 'providers'>, providerId: string | null | undefined): boolean {
  if (!providerId) return false
  if (providerId === 'local') return true
  const p = deps.providers.list().find((x) => x.id === providerId)
  if (!p) return false
  try {
    return LOOPBACK.test(new URL(p.baseUrl).hostname)
  } catch {
    return false
  }
}

/** Whether a URL (a local speech server Ajustes points at) is on this Mac. */
export function isLoopbackUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    return LOOPBACK.test(new URL(url).hostname)
  } catch {
    return false
  }
}

/**
 * Whether a model server's URL is on the computer this base runs on: loopback, or, from the container image, the
 * computer running the container, by the one name the image gives it (host-paths.ts localModelHost).
 */
export function isOnThisComputer(url: string | undefined): boolean {
  if (isLoopbackUrl(url)) return true
  try {
    return new URL(url ?? '').hostname === localModelHost()
  } catch {
    return false
  }
}

export interface SideContext {
  agentId?: string | null
  conversationId?: string | null
}

/**
 * Why this text must stay on the Mac: 'incognito' (the chat is) or 'local' (its agent thinks on the Mac).
 * Undefined when a connected service may receive it.
 */
export function staysOnMac(deps: Deps, ctx: SideContext): 'incognito' | 'local' | undefined {
  let agentId = ctx.agentId ?? null
  if (ctx.conversationId) {
    const c = deps.db.get<{ agent_id: string; incognito: number }>('SELECT agent_id, incognito FROM conversations WHERE id = ?', ctx.conversationId)
    if (c?.incognito) return 'incognito'
    agentId ??= c?.agent_id ?? null
  }
  if (agentId) {
    const a = deps.db.get<{ provider: string }>('SELECT provider FROM agents WHERE id = ?', agentId)
    if (a && isOnDevice(deps, a.provider)) return 'local'
  }
  return undefined
}

/** The provider Faro thinks with: the only one memory/embeddings.ts may embed her memories with. */
export function mainProvider(db: Pick<Db, 'get'>): string | undefined {
  return db.get<{ provider: string }>("SELECT provider FROM agents WHERE role = 'main' AND archived = 0 ORDER BY created_at LIMIT 1")?.provider
}

/** What an embedder (memory/embeddings.ts) may receive of the memory, for memory.embedPending(). */
export interface EmbedPolicy {
  /** Nothing at all: Faro thinks on the Mac. */
  none: boolean
  /** Sensitive memories too: the embedder is the provider Faro thinks with. */
  sensitive: boolean
}

/**
 * What the embedder may be given. One on this Mac (`onDevice`: the Mac's own model, a model server on it) keeps it all
 * on the Mac, so the rules that keep text on the Mac allow it everything they guard; a remote one gets only what her
 * choice of provider lets it.
 */
export function embedPolicy(deps: Deps, embedderModel: string | undefined, onDevice = false): EmbedPolicy {
  if (onDevice) return { none: false, sensitive: true }
  const main = mainProvider(deps.db)
  if (main && isOnDevice(deps, main)) return { none: true, sensitive: false }
  return { none: false, sensitive: !!main && main === embedderModel?.split('/')[0] }
}
