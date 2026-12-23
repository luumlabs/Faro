import type { Check } from '../ajustes/concedido.ts'
import type { Hand } from './today.ts'

/*
 * What Faro does by itself, as the base says it (server/src/services/own-work.ts): what it is on now, what it looks
 * after, and the notebook of each thing with what it has found out.
 */

export type FolderKind = 'matter' | 'day' | 'inbox' | 'watch'

/** What it is on at this moment, and the step it is at. */
export interface OwnWork {
  conversationId: string
  kind: string
  /** The notebook it writes in, and what it is of. None when it goes over what has just come in. */
  folder?: string
  of?: FolderKind
  title?: string
  since: string
  step?: string
}

export interface Folder {
  id: string
  kind: FolderKind
  title: string
  /** For what it keeps an eye on by itself: why, said to her. */
  why: string
  /** She said to leave it, or it came to nothing: Faro does not go back to it by itself. */
  resting: boolean
  nextAt: string | null
  nextWhat: string
  lastAt: string | null
  /** The last it found out. `ready`: it left something done. `fresh`: she has not read it. */
  note?: { text: string; at: string; ready?: true; fresh?: true }
}

export interface Note {
  seq: number
  /** `asked`: something she asked about it, and whether Faro had it (`had`) or had to go and look. */
  kind: 'note' | 'asked'
  text: string
  at: string
  ready?: string
  sources?: { title: string; url: string }[]
  /** She was told of it with a notice. */
  told?: true
  had?: boolean
}

export interface Notebook {
  /** Faro goes round by itself, so what it says it will do it does. */
  on: boolean
  folder?: Folder
  /** How far she has read (a note's `seq`). */
  seen?: number
  /** `hersAlone`: it is delicate, and Faro does not look into it without her. */
  matter?: Hand & { hersAlone?: true }
  /** The newest first. */
  notes: Note[]
  planned: { id: string; at: string; what: string }[]
  /** She asked to have it looked at, and Faro is on something else. */
  waiting?: true
}

/** What `/api/today` says of it. */
export interface OwnDay {
  /** It goes round by itself. */
  on: boolean
  /** How many things it looks after. */
  things: number
  next?: { ref: string; kind: FolderKind; title: string; at: string }
  /** What it told her it would look at (an older base does not send it), and where it told her. */
  promised?: (Check & { title: string; conversationId?: string; agentId?: string })[]
  watched: Folder[]
}

export function readOwn(raw: any): OwnWork | null {
  if (!raw || typeof raw.conversationId !== 'string' || !raw.conversationId) return null
  const word = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const [folder, of, title, step] = [word(raw.folder), word(raw.of) as FolderKind | undefined, word(raw.title), word(raw.step)]
  return { conversationId: raw.conversationId, kind: word(raw.kind) ?? '', since: word(raw.since) ?? '', ...(folder && { folder }), ...(of && { of }), ...(title && { title }), ...(step && { step }) }
}
