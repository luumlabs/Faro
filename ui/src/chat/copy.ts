import { useEffect, useState } from 'react'
import { copyText } from '../components/take.ts'

/** Copies, and says for a moment how it went: false when the device would not take it, null the rest of the time. */
export function useCopy(): [went: boolean | null, copy: (text: string) => void] {
  const [went, setWent] = useState<boolean | null>(null)
  useEffect(() => {
    if (went === null) return
    // The tick lasts a moment; that it could not, a little longer.
    const back = window.setTimeout(() => setWent(null), went ? 1600 : 4000)
    return () => clearTimeout(back)
  }, [went])
  return [went, (text) => void copyText(text).then(setWent)]
}
