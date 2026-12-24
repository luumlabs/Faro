import type { PanelEvent } from '../../../shared/companion-panel.ts'
import { asksHer } from '../../../shared/companion-words.ts'
import type { LineNow } from './chat/work.ts'
import type { QuickTurn } from './quick.ts'

/*
 * The panel over her screen (views/Companion.tsx), as rules with no screen in them (ui/test/companion.test.ts): what
 * the Mac app has told it so far, the one thing its glass shows of all that, and how long it stays when nothing else
 * happens. There is never a second thing under the first: what matters more takes the glass, and what it covers is
 * still in the chat.
 */

export interface Panel {
  open: boolean
  /** The chat it is on, once the base has said, and whether it works there. */
  chat: string
  running: boolean
  /** This Mac has not let Faro read its windows nor press in them. */
  needs: boolean
  /** She is speaking, though no word of it may be known yet. */
  hearing: boolean
  partial: string
  /** Her last words, as they were understood. */
  said?: { id: string; text: string; spoken: boolean }
  /** The base has them. */
  arrived?: string
  /** They did not get there, and are hers again; and why, in the base's words. */
  back?: string
  refused?: string
  away: boolean
  eyes?: 'open' | 'shut' | 'denied' | 'away'
  /** Who would see her screen: Faro asks before the first time. */
  asks?: string
  /** What has just happened. The next thing puts it away. */
  note?: { say: 'lost' | 'deaf' | 'idle' | 'stopped' | 'occupied'; why?: string }
}

export const CLOSED: Panel = { open: false, chat: '', running: false, needs: false, hearing: false, partial: '', away: false }

/** What it knows after being told something else. */
export function told(p: Panel, e: PanelEvent): Panel {
  if ('open' in e) return e.open ? { ...CLOSED, open: true } : { ...p, open: false, hearing: false, partial: '' }
  if ('chat' in e) return { ...p, chat: e.chat, running: e.running, needs: e.needs === 'accessibility' }
  if ('hearing' in e) return e.hearing ? { ...p, hearing: true, note: undefined } : { ...p, hearing: false, partial: '' }
  if ('partial' in e) return { ...p, hearing: true, partial: e.partial, note: undefined }
  if ('lost' in e) return { ...p, hearing: false, partial: '', note: { say: 'lost' } }
  if ('said' in e) return { ...p, hearing: false, partial: '', note: undefined, back: undefined, refused: undefined, said: { id: e.id, text: e.said, spoken: e.spoken } }
  if ('arrived' in e) return { ...p, arrived: e.arrived }
  if ('refused' in e) return { ...p, said: undefined, refused: e.refused, back: e.text }
  if ('away' in e) return e.text === undefined ? { ...p, away: e.away } : { ...p, away: e.away, said: undefined, back: e.text }
  if ('stopping' in e) return { ...p, hearing: false, partial: '' }
  if ('stopped' in e) return e.stopped ? { ...p, note: { say: 'stopped' } } : p
  if ('deaf' in e) return { ...p, hearing: false, partial: '', note: { say: e.deaf === 'idle' ? 'idle' : 'deaf', why: e.why } }
  if ('eyes' in e) return e.eyes === 'ask' ? { ...p, asks: e.to } : { ...p, eyes: e.eyes, asks: undefined }
  if ('occupied' in e) return { ...p, note: { say: 'occupied' } }
  return p
}

/** The microphone: open, about to be, closed because she wanted, or why it cannot be open. */
export type Mic = 'off' | 'opening' | 'on' | 'denied' | 'none' | 'lost'

/** The one thing the glass shows. `say`: a sentence of ours (i18n `companion`), or `text`, of the base's. */
export type Glass =
  | { kind: 'hers'; text: string; said?: true }
  | { kind: 'say'; say: Say; text?: string }
  | { kind: 'permission' | 'question' | 'handoff' }
  | { kind: 'eyes'; to: string }
  | { kind: 'work'; line: LineNow }
  | { kind: 'answer'; text: string; writing: boolean }
export type Say = NonNullable<Panel['note']>['say'] | 'refused' | 'failed' | 'away' | 'kept' | 'paused' | 'needs' | 'blind' | 'denied' | 'none' | 'micLost' | 'hint' | 'goodbye'

/** She reads what was understood of her, at least this long unless it is answered before. */
export const READ_MS = 1100
/** While Faro only thinks, her words say more than «Pensando». */
export const THINKS_MS = 3200
/** A note about the microphone is hers to read at least this long: that a correction of hers was not heard, above all. */
export const NOTE_MS = 4000

export function glassOf(p: Panel, a: {
  turn?: QuickTurn
  need?: 'permission' | 'question' | 'handoff'
  /** It asked leave for something before her last words, and they are answered. */
  waits: boolean
  mic: Mic
  /** She put Faro on hold, from anywhere: what she says waits until she lets it go on. */
  paused: boolean
  /** How long ago she said her last words. */
  since: number
  /** She has had time to read the note; and the answer it came over, which is not news. */
  noted: boolean
  covered?: string
  /** It has been open for a moment, and she has not said anything. */
  silent: boolean
}): Glass | undefined {
  const { turn, need } = a
  if (p.partial) return { kind: 'hers', text: p.partial }
  if (p.refused) return { kind: 'say', say: 'refused', text: p.refused }
  if (p.away) return { kind: 'say', say: p.back === undefined ? 'away' : 'kept' }
  const answer = turn?.answers.at(-1) ?? ''
  const under = !!need || !!turn?.failed || (turn?.working ? !!turn.line?.row : !!answer)
  if (p.said && a.since < (under ? READ_MS : THINKS_MS)) return { kind: 'hers', text: p.said.text, said: true }
  const note: Glass | undefined = p.note && { kind: 'say', say: p.note.say, text: p.note.why }
  // About the microphone, it then gives way to what Faro needs of her, does or answers. On hold, not hearing is no news.
  const passes = p.note?.say !== 'stopped' && p.note?.say !== 'occupied' && (a.noted || a.paused)
  if (note && !passes) return note
  if (a.paused) return { kind: 'say', say: 'paused' }
  if (need) return { kind: need }
  if (turn?.failed) return { kind: 'say', say: 'failed', text: turn.failed }
  if (turn?.working) return turn.line ? { kind: 'work', line: turn.line } : note
  if (a.waits) return { kind: 'permission' }
  if (answer && !(note && answer === a.covered)) return { kind: 'answer', text: answer, writing: turn!.writing }
  if (p.asks) return { kind: 'eyes', to: p.asks }
  if (note) return note
  if (p.needs) return { kind: 'say', say: 'needs' }
  if (a.mic === 'denied' || a.mic === 'none') return { kind: 'say', say: a.mic }
  if (a.mic === 'lost') return { kind: 'say', say: 'micLost' }
  if (p.eyes === 'denied') return { kind: 'say', say: 'blind' }
  return a.silent && a.mic === 'on' ? { kind: 'say', say: 'hint' } : undefined
}

/** How long an answer is left to be read before what waited for it comes back, in ms: with a question in it, to be answered too. */
export const readsFor = (answer: string) => asksHer(answer) ? 20_000 : 1200 + 35 * answer.length

/** What waits on her in a chat, of what Faro has asked for since then. */
export const askedSince = (chat: string, since: string) => (a: { conversationId: string | null; createdAt: string }) => a.conversationId === chat && a.createdAt >= since

/**
 * How long it stays, in ms, if nothing else happens: while the lantern is lit it hears the room, so it is not left on
 * for long. Not said while there is something to wait for.
 */
export function staysFor(glass: Glass | undefined, pointing: boolean): number | undefined {
  switch (glass?.kind) {
    case 'hers':
    case 'work': return undefined
    case 'permission':
    case 'question': return 120_000
    case 'answer':
      // Somebody who follows a guide looks at the page, and not at Faro.
      if (pointing) return 180_000
      return asksHer(glass.text) ? 60_000 : 20_000 + 50 * glass.text.length
    case 'say': return glass.say === 'stopped' ? 6000 : glass.say === 'hint' ? 20_000 : 40_000
    default: return pointing ? 180_000 : glass ? 60_000 : 20_000
  }
}
