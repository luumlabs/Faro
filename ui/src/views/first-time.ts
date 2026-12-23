import { useCallback, useEffect, useState } from 'react'
import { platform } from '../api/platform.ts'
import { useStore } from '../api/store.ts'

/**
 * Whether the welcome (views/Welcome.tsx) goes before the app, and what ends it. It is for whoever has not finished it
 * and has nothing to think with, or left it half-way; the iPhone never goes through it. Whoever got into the app stays
 * in it, whatever they disconnect later: the chat and Ajustes › Modelo de IA say what is missing.
 */
export function useFirstTime(ready: boolean): [boolean, () => void] {
  const isNew = useStore((s) => platform !== 'mobile' && s.settings?.onboarding !== 'done' && (s.settings?.onboarding === 'started' || !s.providers.some((p) => p.configured && p.enabled)))
  const [inside, setInside] = useState(false)
  useEffect(() => {
    if (ready && !isNew) setInside(true)
  }, [ready, isNew])
  return [isNew && !inside, useCallback(() => setInside(true), [])]
}
