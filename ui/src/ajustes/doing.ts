import { useCallback, useRef, useState } from 'react'
import { sentence } from './logic.ts'

/*
 * What goes on behind something pressed: a thing done one at a time, and a choice that shows at once. Nothing here
 * knows the base, so what is drawn with it (parts.tsx) does not either.
 */

/**
 * One thing at a time: `busy` meanwhile and, if it cannot be done, its sentence in `failed` until it is tried again.
 * With `say` it is told there instead.
 */
export function useAct(say?: (why: string) => void) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const running = useRef(false)
  const tell = say ?? setFailed
  const run = useCallback(
    async (fn: () => unknown): Promise<boolean> => {
      if (running.current) return false
      running.current = true
      setBusy(true)
      tell('')
      try {
        await fn()
        return true
      } catch (e) {
        tell(sentence(e))
        return false
      } finally {
        running.current = false
        setBusy(false)
      }
    },
    [tell],
  )
  return { busy, failed, run, clear: useCallback(() => tell(''), [tell]) }
}

/**
 * What is chosen shows at once and is saved behind it. Of several in a row the last one stays (those in between are not
 * sent), and one that cannot be saved goes back to `value`, what the base has. `choose` ends when the last one did, and
 * says whether it was saved. Why it was not is said while the base still has what it had then.
 */
export function useChoice<T>(value: T, save: (value: T) => unknown, say?: (why: string) => void) {
  const { failed, run, clear } = useAct(say)
  const [chosen, setChosen] = useState<{ value: T }>()
  const [had, setHad] = useState(value)
  const last = useRef<{ value: T; save: (value: T) => unknown }>(undefined)
  const saving = useRef<Promise<boolean>>(undefined)
  const saveLast = async (): Promise<void> => {
    const now = last.current!
    try {
      await now.save(now.value)
    } catch (e) {
      if (last.current === now) throw e
    }
    if (last.current !== now) return saveLast()
  }
  const choose = (next: T): Promise<boolean> => {
    last.current = { value: next, save }
    setHad(value)
    setChosen({ value: next })
    return (saving.current ??= run(saveLast).finally(() => {
      saving.current = undefined
      setChosen(undefined)
    }))
  }
  return { value: chosen ? chosen.value : value, failed: Object.is(had, value) ? failed : '', choose, clear }
}
