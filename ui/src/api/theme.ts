import { useSyncExternalStore } from 'react'
import { t } from '../i18n/index.ts'

/*
 * Apariencia: follow the system, or keep Faro light or dark whatever the system says. The choice lives on this
 * device (a phone in dark mode can still show Faro by day). The theme in force, chosen or the system's, is
 * data-theme on <html>: the sheets and whatever draws read only that. The Mac's window (its paper behind the page,
 * the quick panel) follows the choice through nativeTheme.
 *
 * Follow the system until a device explicitly chooses a theme.
 */

export type ThemePref = 'system' | 'light' | 'dark'

const KEY = 'faro.theme'
const DEFAULT: ThemePref = 'system'
const listeners = new Set<() => void>()
const night = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' || v === 'system' ? v : DEFAULT
  } catch {
    return DEFAULT
  }
}

/**
 * Puts on <html> the theme in force. The page turns over whole, in one go: a surface and the word on it, each fading at
 * its own pace, would meet halfway in the same grey, and for a moment what is chosen could not be read.
 */
function show(pref: ThemePref) {
  const root = document.documentElement
  root.dataset.turning = '' // While it is there nothing fades (base.css).
  root.dataset.theme = pref === 'system' ? (night?.matches ? 'dark' : 'light') : pref
  void root.offsetWidth // The new colours are taken now.
  delete root.dataset.turning
}

/** The saved choice, on the page and on the Mac's windows. */
export function applyTheme(pref: ThemePref = themePref()) {
  show(pref)
  window.faroDesktop?.setTheme?.(pref)
}

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === DEFAULT) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, pref)
  } catch {}
  applyTheme(pref)
  for (const l of listeners) l()
}

export function useThemePref(): ThemePref {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    themePref,
    themePref,
  )
}

// On load, before anything is drawn: every window (the quick panel too, which never starts the shell) opens in its
// saved look, following the device when nothing is saved.
if (typeof document !== 'undefined') {
  applyTheme()
  night?.addEventListener('change', () => show(themePref()))
}

export const THEME_OPTIONS: { value: ThemePref; label: string }[] = [
  { value: 'system', label: t('theme.automatica') },
  { value: 'light', label: t('theme.clara') },
  { value: 'dark', label: t('theme.oscura') },
]
