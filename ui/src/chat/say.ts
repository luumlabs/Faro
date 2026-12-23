import { createContext, useContext, useRef } from 'react'
import { loadAsks } from '../api/asks.ts'
import { isLocal } from '../api/messages-merge.ts'
import { dropLocal, getState, sendMessage } from '../api/store.ts'
import { t } from '../i18n/index.ts'

/*
 * What she says from a card of the thread instead of from the field below it: the line under «Te toca»
 * (chat/Handoff.tsx), the answer of a question slide (chat/Slides.tsx). It is her message like any other, except that
 * the card keeps her words until they go: one that did not leaves no bubble, which would offer to send them again.
 */

/**
 * Where private words went. `code`: into the page or the app that waited for it, and the control back with it if it
 * was in her hands. `private`: to the Cofre, or to a provider. `held`: nowhere yet, a private form has them now or the
 * line over the field says why.
 */
export type Aside = 'code' | 'private' | 'held'

/** The field's own way for what is private in what she writes (views/Faro.tsx): nothing, for ordinary words. */
export const AsideContext = createContext<(text: string) => Promise<Aside | undefined>>(async () => undefined)

/**
 * Says it in the conversation. `chosen`: an option Faro offered, with nothing private to look for. If it does not go it
 * throws, with a sentence when there is a reason to give.
 */
export function useSay() {
  const aside = useContext(AsideContext)
  // The same words tried again are the same message: should the first try have reached the Mac, it keeps one.
  const tried = useRef<{ text: string; requestId: string } | undefined>(undefined)
  return async (conversationId: string, text: string, chosen = false): Promise<'sent' | Aside> => {
    const took = chosen ? undefined : await aside(text)
    if (took) return took
    if (tried.current?.text !== text) tried.current = { text, requestId: crypto.randomUUID() }
    const { requestId } = tried.current
    const went = await sendMessage(conversationId, { text, images: [], requestId })
    const mine = getState().messages[conversationId]?.find((m) => m.requestId === requestId)
    if (went || (mine && !isLocal(mine))) {
      tried.current = undefined
      // Gone, and not in the conversation: the Mac took it for the code something waited for.
      return mine ? 'sent' : 'private'
    }
    if (mine) dropLocal(conversationId, mine.id)
    // A question here takes only its buttons, and this screen did not know yet.
    if (mine?.refused) void loadAsks()
    throw new Error(mine?.refused ? t('choiceCard.respuestaPrivada') : '')
  }
}
