import { useCallback, useEffect, useRef } from 'react'
import { listenSeen, unlistenSeen, unseen } from '../api/front.ts'
import { api } from '../api/store.ts'

/** While she writes the base hears of it this often: sooner than an engine stops being kept for her chat (server/src/providers/local-turns.ts). */
const EVERY_MS = 8_000

/**
 * A model on her own computer reads the chat again before it answers, if Faro has worked in between. The base is told
 * that she has it before her, and that she is writing in it, so that it is read by the time her message comes
 * (server/src/services/read-ahead.ts). Nothing of what she writes is said. Returns what to call as she writes.
 */
export function useWriting(id: string | undefined, shown: boolean): () => void {
  const told = useRef<{ chat: string; writing: boolean; at: number } | undefined>(undefined)
  const tell = useCallback((writing: boolean) => {
    if (!id || !shown) return
    const now = Date.now()
    const { current: last } = told
    if (last?.chat === id && now - last.at < EVERY_MS && (last.writing || !writing)) return
    if (api().send({ type: 'ahead', conversationId: id, ...(writing ? { writing } : {}) })) told.current = { chat: id, writing, at: now }
  }, [id, shown])
  useEffect(() => {
    const look = () => void (unseen() || tell(false))
    look()
    listenSeen(look)
    return () => unlistenSeen(look)
  }, [tell])
  return useCallback(() => tell(true), [tell])
}
