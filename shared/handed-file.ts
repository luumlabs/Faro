/*
 * A file that a page of the agents' browser hands over (what a button «Descargar» or a link to a PDF gives). The
 * desktop writes it in a folder of its own and names it in a reading (desktop/src/agent-downloads.ts); the server
 * takes it to the agent's work folder (server/src/tools/downloads.ts).
 */

/** Where the desktop keeps them meanwhile, inside Faro's data folder: closed to every box (server/src/tools/seatbelt.ts). */
export const HANDED_FOLDER = 'descargas'

export interface HandedFile {
  /** As the site calls it. */
  name: string
  state: 'whole' | 'going' | 'failed'
  bytes: number
  /** 0 when the site does not say it. */
  total: number
  /** Where it is, once whole. */
  path?: string
  /** Why it was not kept, or was left half-way. */
  why?: string
}
