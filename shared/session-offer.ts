/** The screen sees destinations and a count, never the material used to choose them. */
export interface SessionOffer {
  id: string
  title: string
  suggested: 'new' | 'existing' | 'main'
  existing?: { id: string; title: string }
  main?: string
  turns: number
}

export type SessionChoice = SessionOffer['suggested'] | 'stay'
export interface SessionDecision {
  handled: boolean
  destination?: string
}
