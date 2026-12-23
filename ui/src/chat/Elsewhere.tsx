import { useEffect, useMemo, useState } from 'react'
import { haptic } from '../api/platform.ts'
import { useStore, type State } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { Icon } from '../ui/Icon.tsx'
import { plainTitle } from '../../../shared/plain-title.ts'
import { elsewhere, type Pulse } from './conversation-list.ts'
import { pulseIds, readSheet, sessionStatus, sheetShownLast, turnWhy, type Conversation } from './Sessions.tsx'

/*
 * Lo otro que trabaja, en una sola línea: another of her conversations with this agent at work, or waiting for her,
 * while she is in this one. «● DataAnnotation · en marcha   Ir ›»: a tap and she is there. What waits for her goes
 * first («te toca», or that what she wrote there did not go); with more than one, the line names the first and how many
 * more (the sheet has them all, on top). Only this one's turn is drawn below, and only this one is stopped from here. A
 * hold of hers the strip beside it already shows (chat/Handoff.tsx HeldControlBar) is not said twice.
 */

/** The other conversations that are not at rest, with how («id:turn id:running»), and those the strip of holds shows. */
function busyElsewhere(s: State, current: string | undefined): string {
  const held = new Set((s.handoffs ?? []).map((h) => h.conversationId))
  return [...pulseIds(s)]
    .filter((id) => id !== current && !held.has(id))
    .map((id) => `${id}:${sessionStatus(id, s)}`)
    .filter((pair) => !pair.endsWith(':idle'))
    .sort()
    .join(' ')
}

type Shown = { c: Conversation; pulse: Exclude<Pulse, 'idle'> }[]
const NONE: Shown = []

/**
 * The other conversations of hers with this agent at work or waiting for her, as the line names them (what waits for
 * her first). Faro.tsx reads them once for both lines: this one, and the one over the field, which does not repeat
 * what another conversation asks (chat/Needs.tsx).
 */
export function useElsewhere(agentId: string | undefined, current: string | undefined): Shown {
  const busy = useStore((s) => busyElsewhere(s, current))
  const version = useStore((s) => s.versions.conversation ?? 0)
  const [read, setRead] = useState<{ agentId: string; list: Conversation[] } | null>(null)
  // Her list says what each one is called: read (again) only while another one is at work or waits for her.
  useEffect(() => {
    if (!busy || !agentId) return
    let alive = true
    try {
      readSheet(agentId, version).then((r) => alive && setRead({ agentId, list: r.list }), () => undefined)
    } catch {
      // No client yet: the list is read once there is one.
    }
    return () => {
      alive = false
    }
  }, [agentId, version, busy])
  // Another agent's list never names this one's conversations: until this one's is read, the one read last for it.
  const list = read && read.agentId === agentId ? read.list : agentId ? (sheetShownLast(agentId)?.list ?? null) : null
  return useMemo(() => {
    if (!busy) return NONE
    const pulses = new Map(busy.split(' ').map((pair) => [pair.slice(0, pair.lastIndexOf(':')), pair.slice(pair.lastIndexOf(':') + 1) as Pulse]))
    return elsewhere(list, current, (id) => pulses.get(id) ?? 'idle')
  }, [busy, list, current])
}

export function Elsewhere({ shown, onGo }: { shown: Shown; onGo: (c: Conversation) => void }) {
  const first = shown[0]
  const unsent = useStore((s) => first?.pulse === 'turn' && turnWhy(first.c.id, s) === 'chat.tuMensajeNoSeEnvio')
  if (!first) return null
  const c = first.c
  const name = c.incognito ? t('chat.efimero') : c.title || plainTitle(c.lastMessage || '') || t('chat.sesionNueva')
  const state = t(unsent ? 'chat.tuMensajeNoSeEnvio' : first.pulse === 'turn' ? 'chat.otraTeToca' : 'chat.otraEnMarcha')
  const more = shown.length - 1
  return (
    <button
      type="button"
      className={`elsewhere ${first.pulse}`}
      aria-label={t('chat.irAOtra', { title: name, state })}
      onClick={() => {
        void haptic('selection')
        onGo(c)
      }}
    >
      <span className="elsewhere-dot" aria-hidden="true" />
      <span className="elsewhere-what">
        <b>{name}</b>
        {' · '}
        <span className="elsewhere-state">{state}</span>
        {more > 0 && ` · ${t('chat.yOtras', { n: more })}`}
      </span>
      <span className="elsewhere-go" aria-hidden="true">
        {t('chat.ir')}
        <Icon name="chevron" size={12} />
      </span>
    </button>
  )
}
