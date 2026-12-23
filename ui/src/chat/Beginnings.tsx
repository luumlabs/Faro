import { useEffect, useState } from 'react'
import { useLink } from '../api/link.ts'
import { openTarget } from '../api/notifications.ts'
import { api, getState, useStore } from '../api/store.ts'
import type { Hand } from '../api/today.ts'
import { Lighthouse } from '../art/Lighthouse.tsx'
import { TURN_WORDS } from '../components/hands.ts'
import { t } from '../i18n/index.ts'

/** The most pressing few: the Bitácora has them all. */
const SHOWN = 3
/** What someone who has nothing in hand yet could begin with. */
const IDEAS = ['chat.idea1', 'chat.idea2', 'chat.idea3'] as const

/** As it was last read from this base, to be there at once. */
let last: { epoch: number; hands: Hand[] } | undefined

/**
 * A page nothing has been said on yet: the lighthouse, and what she and Faro have in hand, each leading to where it
 * was left (its own conversation, at that moment). An incognito page knows of none.
 */
export function Beginnings({ name, incognito, onIdea }: { name: string; incognito: boolean; onIdea: (words: string) => void }) {
  const live = useLink() === 'live'
  const version = useStore((s) => s.versions.matters ?? 0)
  const epoch = useStore((s) => s.clientEpoch)
  const [read, setRead] = useState(last?.epoch === epoch ? last.hands : undefined)
  useEffect(() => {
    if (!live || incognito) return
    let here = true
    api().get<Hand[]>('/api/matters').then((all) => {
      const hands = Array.isArray(all) ? all.filter((h) => !h.resting && h.agentId && h.conversationId) : []
      if (getState().clientEpoch === epoch) last = { epoch, hands }
      if (here) setRead(hands)
    }, () => undefined)
    return () => {
      here = false
    }
  }, [live, incognito, version, epoch])
  const hands = incognito ? [] : (read ?? []).slice(0, SHOWN)
  return (
    <div className="chat-empty rise-in">
      <Lighthouse size={104} />
      <h1>{name ? t('chat.enQueTeAyudoNombre', { name }) : t('chat.enQueTeAyudo')}</h1>
      {hands.length ? (
        <ul className="chat-ideas chat-hands rise-in" aria-label={t('ui.entreManos')}>
          {hands.map((h) => (
            <li key={h.id}>
              <button type="button" className="idea" onClick={() => openTarget({ kind: 'conversation', agentId: h.agentId!, conversationId: h.conversationId!, moment: h.at })}>
                {h.title}
                <small>{t(TURN_WORDS[h.turn])}{h.state && ` · ${h.state}`}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : (read || incognito) && (
        <div className="chat-ideas rise-in">
          {IDEAS.map((k) => (
            <button key={k} type="button" className="idea" onClick={() => onIdea(t(k))}>{t(k)}</button>
          ))}
        </div>
      )}
    </div>
  )
}
