import { createContext, useContext } from 'react'

/*
 * What a chart knows about the place it is drawn in, without anyone passing it down: in the conversation, on a slide
 * of a deck (chat/sheet.ts says it), or seen large over the whole window (chat/plot/Large.tsx). A finger on a slide
 * belongs first to the deck (a sideways swipe goes to the next slide), and what is seen large has the whole window to
 * itself. Which message the visual came in is chat/context.ts.
 */

/** Where a chart is: in the conversation's column, on a slide (in the chat or seen large), or itself seen large. */
export type PlotPlace = 'chat' | 'deck' | 'large'

export interface PlotEnv {
  where: PlotPlace
  /** It has just arrived and draws itself in. False until something says what arrived moments ago. */
  fresh: boolean
  /** How much larger than in the conversation it is drawn: 1 until a view drawn larger says otherwise. */
  scale: number
  /** Its place has a height of its own (a wide sheet), and it draws itself to fill it and never past it. */
  fill?: boolean
}

/** In the conversation: the default, where nobody says otherwise. */
export const IN_CHAT: PlotEnv = { where: 'chat', fresh: false, scale: 1 }
/** On a slide, whether its deck is in the conversation or seen large. */
export const IN_DECK: PlotEnv = { where: 'deck', fresh: false, scale: 1 }
/** Seen large, over the whole window; the slides of a deck seen large are still slides. */
export const IN_LARGE: PlotEnv = { where: 'large', fresh: false, scale: 1 }

export const PlotContext = createContext<PlotEnv>(IN_CHAT)

export const usePlotEnv = (): PlotEnv => useContext(PlotContext)
