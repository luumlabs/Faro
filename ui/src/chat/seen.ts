import { useEffect, useMemo, useRef } from 'react'
import { listenSeen, unlistenSeen, unseen } from '../api/front.ts'
import { newestStored } from '../api/held.ts'
import { whenTouched } from '../api/notifications.ts'
import { api, useStore } from '../api/store.ts'

/** She has had it before her this long: a conversation she only goes through on her way to another one is not seen. */
const LOOK_MS = 400

/**
 * What Faro said in a conversation is news until she has it before her: the base is told then, once for each thing said
 * and when Faro has finished saying it, and its mark leaves her list on every device (chat/Sessions.tsx). `shown`: this
 * screen has its end, on a link that is confirmed. In a window left in front, once she touches it.
 */
export function useSeen(id: string | undefined, shown: boolean) {
  const said = useStore((s) => (id && shown && !(id in s.running) ? s.messages[id] : undefined))
  const newest = useMemo(() => newestStored(said), [said])
  const told = useRef('')
  useEffect(() => {
    if (!newest) return
    const what = `${id}:${newest}`
    let here = true
    let look: ReturnType<typeof setTimeout> | undefined
    const tell = () => {
      // The first touch may be on another place, or on another conversation a notice brought to the window.
      if (!here || unseen()) return
      told.current = what
      void api().post(`/api/conversations/${id}/seen`).catch(() => { told.current = '' })
    }
    const see = () => {
      clearTimeout(look)
      if (unseen() || told.current === what) return
      look = setTimeout(() => whenTouched('chat', tell), LOOK_MS)
    }
    see()
    listenSeen(see)
    return () => {
      here = false
      clearTimeout(look)
      unlistenSeen(see)
    }
  }, [id, newest])
}
