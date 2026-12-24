/**
 * What the panel over her screen (⌃Space) and its page say to each other: desktop/src/companion-window.ts and
 * companion-talk.ts on one side, ui/src/views/Companion.tsx on the other.
 */

/** A place on the page, or on the whole desk, in points. */
export interface Spot { x: number; y: number; w: number; h: number }

/** `ask`: may what is on her screen go to `to`? `shut`: she closed them. `denied`: this Mac does not let Faro see it. */
export type EyesEvent = { eyes: 'open' | 'shut' | 'denied' | 'away' } | { eyes: 'ask'; to: string }

export type TalkEvent = EyesEvent
  /** The chat it is on, and whether Faro works in it. `needs`: what this Mac has not given it yet. */
  | { chat: string; running: boolean; needs?: 'accessibility' }
  /** She has begun to speak, or it was nothing. Her words as they grow. Part of what she said could not be read. */
  | { hearing: boolean } | { partial: string } | { lost: true }
  /** Her words, whole, on their way. Then `arrived`, or `refused` in the base's words (hers come back, to be changed). */
  | { said: string; id: string; spoken: boolean } | { arrived: string } | { refused: string; text?: string }
  /** The base does not answer, or does again. With her words, it was for too long: they come back. */
  | { away: boolean; text?: string }
  /** She stops everything, and then whether there was anything to stop. */
  | { stopping: true } | { stopped: boolean }
  /** The recogniser gave up, or nobody has spoken for long: the microphone is closed. */
  | { deaf: 'failed' | 'idle'; why?: string }

export type PanelEvent = TalkEvent
  /** On screen, or on its way out. `write`: with the keyboard, for her to write. */
  | { open: boolean; write?: boolean } | { write: true }
  /** Her app has the keyboard again. What she was writing stays written. */
  | { fold: true }
  /** Her pointer is on something of it, or no longer. */
  | { over: boolean }
  /** The shortcut she chose belongs to another app. */
  | { occupied: true }

/** `words`: how the glass asks it and what its button says, which she may say back. */
export type Asked = 'eyes' | { approval: string; words: string[] }

/** What the page asks for: what it sends, and what comes back. */
export interface PanelCommands {
  /** It has just been drawn, for the first time or again. */
  ready: [undefined, { open: boolean; write: boolean }]
  /** The microphone is hers, under this key; its sound (`false`: nobody listens to it any more); it is closed. */
  listen: [string, void]
  pcm: [{ key: string; samples: Uint8Array }, boolean]
  mute: [undefined, void]
  /** She is writing, or no longer. */
  typing: [boolean, void]
  /** Faro is saying something out loud that asks her nothing: an «ajá» is no answer to it. */
  telling: [boolean, void]
  /** What the glass asks her, and a yes or a no out loud answers: whether it may see her screen, or leave for a step. */
  asks: [Asked | undefined, void]
  say: [string, void]
  /** The keyboard, for her to write; and back to her app. */
  write: [undefined, void]
  fold: [undefined, void]
  /** Some of what Faro says is selected: the keyboard stays, for her to copy it. */
  choosing: [boolean, void]
  look: [boolean, void]
  stop: [undefined, void]
  /** `true`: she closes it herself. Otherwise it goes because nothing has happened on it for long. */
  close: [boolean, void]
  /** It has finished drawing itself away. */
  gone: [undefined, void]
  settings: ['microphone' | 'accessibility' | 'screen', void]
  /** She has it by the hand, and lets go of it. */
  grab: [undefined, void]
  drop: [undefined, void]
  /** What the light is on, on the desk; nothing, it went out. */
  light: [Spot | undefined, void]
  /** What is drawn on the page: the rest of it lets the pointer through. */
  shapes: [Spot[], void]
}
