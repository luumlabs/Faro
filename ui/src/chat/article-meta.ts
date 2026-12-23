import { metaParts } from '../components/chat/articles.ts'
import type { LinkCard } from '../components/chat/visual/types.ts'
import { eachDay, eachMinute, useClock } from './clock.ts'

/** When it was published and changed, in words that move with the time. */
export function useArticleMeta(card: LinkCard) {
  const first = card.published ?? '', second = card.modified ?? ''
  useClock(first.length > 10 || second.length > 10 ? eachMinute : first || second ? eachDay : undefined)
  return metaParts(card)
}
