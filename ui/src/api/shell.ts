import { useEffect } from 'react'
import type { Place } from '../App.tsx'
import type { Level } from '../views/Ajustes.tsx'
import { device, followServerLanguage } from '../i18n/index.ts'
import { startBack } from './back.ts'
import { startKeyboard } from './keyboard.ts'
import { openTap } from './notifications.ts'
import { hapticIfQuiet, mobileLayout, openExternal, platform, warmHaptics } from './platform.ts'
import { startPresence } from './presence.ts'
import { startRepaintOnReturn } from './repaint.ts'
import { startStatusTap } from './status-tap.ts'
import { refreshSettings, requestConversation, useStore } from './store.ts'
import { followTextSize } from './text-size.ts'
import { applyTheme } from './theme.ts'
import { H24 } from '../fmt.ts'

/*
 * Where the page meets what it runs in: the Mac app (its menu, its commands, what it wants to know to stay quiet),
 * the iPhone (its keyboard, its status bar, its links) and a browser tab while developing. Nothing here draws.
 */

/** Once, before the first render: the theme, and what each host needs from the page. */
export function startShell() {
  const root = document.documentElement
  root.dataset.host = platform
  // Where the hour is written the 12-hour way («8:41 p. m.») it is twice as wide: the sheets that keep a column for it know.
  if (!H24) root.dataset.clock = '12'
  if (mobileLayout) root.dataset.phone = ''
  applyTheme()

  if (platform === 'mobile') {
    // Back from the background, the iPad's WebKit left layers unpainted: every one is painted anew (api/repaint.ts).
    if (device === 'iPad') startRepaintOnReturn()
    else if (device === 'Android') void import('@capacitor/app').then(({ App }) => startBack(App)).catch(() => undefined)
    // WebKit shows pressed states on touch only when a touch listener exists; the same touch wakes the haptics.
    document.addEventListener('touchstart', warmHaptics, { passive: true })
    // Android's web view follows the system's text size by itself.
    if (device !== 'Android') followTextSize()
    // Subtle, native Taptic feedback across controls on iPhone when the handler did not already fire its own haptic.
    document.addEventListener('click', (e) => {
      const target = e.target as Element | null
      const el = target?.closest?.('button:not(:disabled), [role="switch"], input[type="checkbox"], summary')
      if (!el) return
      if (el.matches('.work-line, .sheet-item, .aj-entry, .aj-go, .aj-word, .aj-model, [role="switch"], input[type="checkbox"], summary')) hapticIfQuiet('selection')
      else if (el.matches('.bt-more, .answer-act, .idea, .to-end, .btn, .aj-do, .corner, .who, .sheet-ren, .sheet-del')) hapticIfQuiet('soft')
    })
    // The status bar follows the paper: dark text by day, light at night.
    void import('@capacitor/status-bar')
      .then(({ StatusBar, Style }) => {
        const apply = () => void StatusBar.setStyle({ style: root.dataset.theme === 'dark' ? Style.Dark : Style.Light }).catch(() => undefined)
        apply()
        new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ['data-theme'] })
      })
      .catch(() => undefined)
  }
  if (mobileLayout) {
    // The keyboard never shrinks the web view: the native shell says how much it covers, and what floats rides it.
    startKeyboard({ native: platform === 'mobile', simulate: import.meta.env.DEV && /[?&]kb\b/.test(location.search) })
    // A link opens in the in-app Safari sheet, never by throwing her out of Faro.
    document.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const link = (e.target as Element | null)?.closest?.('a[href]')
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download')) return
      let url: URL
      try {
        url = new URL(link.href)
      } catch {
        return
      }
      if (!/^https?:$/.test(url.protocol) || url.origin === location.origin || /^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname)) return
      e.preventDefault()
      openExternal(url.href)
    })
  }
  // A file dropped outside the chat must not replace the app with that file.
  for (const type of ['dragover', 'drop'] as const) window.addEventListener(type, (e) => e.preventDefault())
}

/**
 * While the app is on screen: presence, the server's language, the Mac's menu commands and what the Mac's menus
 * need to know of the page. What the window shows, for the Mac's notices, and the number on the icon are told by
 * api/notifications.ts.
 */
export function useShell(place: Place, go: (p: Place) => void, openSettings: (level?: Level) => void) {
  const lang = useStore((s) => s.settings?.lang)
  const locale = useStore((s) => s.settings?.locale)
  const loaded = useStore((s) => s.agents.length > 0)
  const attention = useStore((s) => s.approvals.length)

  useEffect(() => startPresence(), [])
  // A tap on the iPhone's clock scrolls the place on screen to its top.
  useEffect(() => (platform === 'mobile' ? startStatusTap() : undefined), [])
  useEffect(() => followServerLanguage({ lang, locale }), [lang, locale])

  useEffect(() => {
    const desktop = window.faroDesktop
    if (!desktop?.onCommand) return
    return desktop.onCommand((c) => {
      const arg = c.arg as any
      switch (c.command) {
        case 'go':
          // One of the two places, Ajustes, or its page of this Mac (the updates and the permissions).
          if (arg === 'settings') openSettings()
          else if (arg === 'settings:mac') openSettings('mac')
          else go(arg === 'faro' ? 'faro' : 'bitacora')
          break
        case 'open':
          if (arg?.agentId) requestConversation(arg.agentId, arg.conversationId ?? '', undefined, arg.moment)
          go('faro')
          break
        case 'newConversation':
          go('faro')
          window.dispatchEvent(new CustomEvent('faro:new-conversation'))
          break
        case 'newIncognito':
          // «Nueva de incógnito» is what it says: the page that opens is not kept and nothing is learned from it.
          go('faro')
          window.dispatchEvent(new CustomEvent('faro:new-conversation', { detail: { incognito: true } }))
          break
        case 'notification':
          openTap(arg) // a clicked system notification: seen and read everywhere, then where it points (api/notifications.ts)
          break
        case 'stop':
          window.dispatchEvent(new CustomEvent('faro:stop'))
          break
        case 'history':
          // «Conversaciones» (⌘Y): the sheet of agents and sessions, in the conversation.
          go('faro')
          window.dispatchEvent(new CustomEvent('faro:sessions'))
          break
        case 'paused':
          // Paused or resumed from the Mac's menu bar: what Ajustes and the Bitácora say follows.
          void refreshSettings().catch(() => undefined)
          break
      }
    })
  }, [])

  useEffect(() => {
    window.faroDesktop?.setShellState?.({ loaded, inChat: place === 'faro', attention })
  }, [loaded, place, attention])
}
