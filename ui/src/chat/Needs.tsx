import { useContext, useEffect, useState, type RefObject } from 'react'
import { pendingNow } from '../api/asks.ts'
import { goToCard } from '../api/notifications.ts'
import type { Tap } from '../api/notices/rules.ts'
import { haptic } from '../api/platform.ts'
import { forgetWantedCard, getState, requestConversation, useStore, wantedCard } from '../api/store.ts'
import { stillNow } from '../components/explore/motion.ts'
import { t } from '../i18n/index.ts'
import { Icon } from '../ui/Icon.tsx'
import { notNamedAbove } from './conversation-list.ts'
import { FollowContext } from './follow.ts'
import { useLasting } from './hooks.ts'

/*
 * «Te toca»: what waits for her in this conversation (a permission, a question), said over the field whenever its card
 * is not in sight. A long conversation can leave the one thing only she can decide far above the last words; this line
 * is never more than one: what it is, how many more there are, and a touch that brings its card into view. What
 * another of her conversations asks is said by the line at the top (chat/Elsewhere.tsx), not here; what belongs to no
 * conversation she can see (the Bitácora's, a routine's own) is, and its touch takes her where its card is
 * (api/notifications.ts goToCard), never back to the conversation she is in. Once the card is on screen the line goes:
 * the card says it better. The card a tap came for (a notification, the line at the top) is brought into view here
 * too, once its conversation is read: it opens at its end, and that card may be above the last one.
 */
interface Owed {
  /** How its card is marked in the thread (`data-needs`, chat/Thread.tsx) and in the Bitácora. */
  key: string
  title: string
  /** Where its card is, as its notification would say it. */
  tap: Tap
}

/** How long a card has to be out of sight before the line says so. */
const OUT_MS = 160

const whereAsked = (agentId: string, conversationId: string | null | undefined): Tap['target'] =>
  conversationId ? { kind: 'conversation', agentId, conversationId } : { kind: 'today' }

/** `namedAbove`: the other conversations the line at the top names (chat/Elsewhere.tsx useElsewhere). */
export function Needs({ scroller, namedAbove }: { scroller: RefObject<HTMLElement | null>; namedAbove: ReadonlySet<string> }) {
  const approvals = useStore((s) => s.approvals)
  const asks = useStore((s) => s.asks)
  const owed: Owed[] = [
    ...notNamedAbove(approvals, namedAbove).map((a) => ({ key: `apr:${a.id}`, title: a.title, tap: { approvalId: a.id, target: whereAsked(a.agentId, a.conversationId) } })),
    ...notNamedAbove(asks.filter(pendingNow), namedAbove).map((a) => ({ key: `ask:${a.id}`, title: a.question, tap: { askId: a.id, target: whereAsked(a.agentId, a.conversationId) } })),
  ]
  const keys = owed.map((o) => o.key).join(' ')
  const follow = useContext(FollowContext)
  const show = (card: HTMLElement, smooth: boolean) => {
    // The thread stops following its end first: else the line going away (the card is in sight) would make room,
    // and the thread would settle back at the bottom with the card out of sight again.
    follow?.letGo()
    card.scrollIntoView({ block: 'center', behavior: smooth && !stillNow() ? 'smooth' : 'auto' })
    // The card itself takes the focus, never its first button: a second Enter must not answer or approve anything.
    card.focus({ preventScroll: true })
  }
  // Which of their cards are on screen now (one in sight is enough to say nothing here), and which are in this thread.
  const [seen, setSeen] = useState(false)
  const [here, setHere] = useState('')
  useEffect(() => {
    const root = scroller.current
    if (!root || !keys || typeof IntersectionObserver === 'undefined') {
      setHere('')
      return setSeen(false)
    }
    const inSight = new Set<Element>()
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const e of entries) e.isIntersecting ? inSight.add(e.target) : inSight.delete(e.target)
        setSeen(inSight.size > 0)
      },
      { root, threshold: 0.25 },
    )
    // Cards come and go with the thread's rows: looked for again whenever it changes. Only those of what is still
    // owed count: a question already answered, left on screen in its slide, must not hide the line.
    const owing = new Set(keys.split(' '))
    const watch = () => {
      watcher.disconnect()
      inSight.clear()
      const cards = [...root.querySelectorAll<HTMLElement>('[data-needs]')].filter((el) => owing.has(el.dataset.needs ?? ''))
      for (const el of cards) watcher.observe(el)
      setHere(cards.map((el) => el.dataset.needs).join(' '))
      if (!cards.length) setSeen(false)
      // The card a tap came for (api/store.ts wantedCard), once its conversation is read: the thread has gone to its
      // end by then, which would leave a card above the last one out of sight.
      const wanted = wantedCard()
      const card = wanted && wanted.conversationId in getState().messages ? cards.find((el) => el.dataset.needs === wanted.card) : undefined
      if (card) {
        forgetWantedCard()
        show(card, false)
      }
    }
    watch()
    const rows = new MutationObserver(watch)
    rows.observe(root, { childList: true, subtree: true })
    return () => {
      rows.disconnect()
      watcher.disconnect()
    }
  }, [scroller, keys])

  const inThread = new Set(here.split(' ').filter(Boolean))
  const first = owed.find((o) => inThread.has(o.key)) ?? owed[0]
  // Whether its card is in sight is known a moment after it came: said before, the line came and went with a jump.
  const out = useLasting(!!first && !seen, OUT_MS)
  if (!first || !out) return null
  const go = () => {
    void haptic('soft')
    const card = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-needs]') ?? [])].find((el) => el.dataset.needs === first.key)
    const at = first.tap.target
    if (card) show(card, true)
    // Far back in this same conversation (api/moment.ts): its cards are at its end.
    else if (at.kind === 'conversation' && at.conversationId && at.conversationId === getState().moment?.conversationId) requestConversation(at.agentId, at.conversationId, first.key)
    else goToCard(first.tap, first.key)
  }
  return (
    <button type="button" className="needs" onClick={go}>
      <span className="needs-ring" aria-hidden="true" />
      <span className="needs-words">
        <b>{t('chat.teToca')}</b>
        <span className="needs-what">{first.title}</span>
        {owed.length > 1 && <span className="needs-more">{t('ui.yNMas', { n: owed.length - 1 })}</span>}
      </span>
      <Icon name="chevron" size={13} className="chev" />
    </button>
  )
}
