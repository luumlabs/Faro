import { contextBridge, ipcRenderer } from 'electron'
import type { ProtectedSetupAction } from '../../shared/protected-access.ts'

/*
 * The renderer gets the local server address and the admin token (`connection`), plus a few actions that run in the
 * main process. The token comes over IPC (not argv, which any process can list); Touch ID–backed decisions never
 * expose the strong token to the page. The same bridge serves the window and the ⌥Space quick panel; the main
 * process checks which one is asking.
 */
const boot: { managedByStore?: boolean; strongProof?: 'touchid' | 'password'; locale?: string } = ipcRenderer.sendSync('faro:bootstrap') ?? {}

/** Subscribes to a main-process message; returns the unsubscribe. */
function listen<T>(channel: string, cb: (value: T) => void) {
  const listener = (_e: unknown, value: T) => cb(value)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

contextBridge.exposeInMainWorld('faroDesktop', {
  platform: 'desktop',
  ...(boot.managedByStore ? { writing: (input: string | null) => ipcRenderer.invoke('faro:writing', input) } : {}),
  /** Where the server is and its token, once it is up: it waits for a start, or for a restart, which brings a new one. */
  connection: () => ipcRenderer.invoke('faro:connection'),
  /** Whether what it waits for is the server going through its data, which can take minutes. */
  atItsData: () => ipcRenderer.invoke('faro:atItsData'),
  /** How this Mac confirms sensitive actions: 'touchid', or 'password' (macOS owner authentication, no Touch ID). */
  strongProof: boot.strongProof,
  /** The Mac's region (i18n: «Idioma: Como tu Mac»). */
  locale: boot.locale ?? '',
  decideStrong: (approvalId: string, decision: string, rule?: unknown) => ipcRenderer.invoke('faro:decideStrong', approvalId, decision, rule),
  deleteRulesStrong: (ids: string[]) => ipcRenderer.invoke('faro:deleteRulesStrong', ids),
  setAutonomyStrong: (mode: 'auto' | 'ask') => ipcRenderer.invoke('faro:setAutonomyStrong', mode),
  // Notifications: the main process shows the server's notices itself (notifications.ts); the page posts its own
  // (an update, an answer that must wait) with `notify`. A click comes back as the `notification` command.
  notify: (title: string, body: string, opts?: { id?: string; tap?: unknown; force?: boolean; actions?: string[]; reply?: string }) => ipcRenderer.send('faro:notify', title, body, opts),
  notifyStatus: () => ipcRenderer.invoke('faro:notifyStatus'),
  /** What the page shows (view, chats, on screen): a notice about the conversation she is reading stays quiet. */
  noticeContext: (ctx: unknown) => ipcRenderer.send('faro:noticeContext', ctx),
  setBadge: (count: number) => ipcRenderer.send('faro:badge', count),
  ...(boot.managedByStore ? {} : {
    claudeLogin: () => navigator.userActivation.isActive ? ipcRenderer.invoke('faro:claudeLogin') : Promise.resolve(false),
  }),
  presentBrowser: (room: string, control: string, view: string) => navigator.userActivation.isActive
    ? ipcRenderer.invoke('faro:presentBrowser', room, control, view) : Promise.resolve(false),
  openExternal: (url: string) => ipcRenderer.send('faro:openExternal', url),
  /** The system's own context menu over a card or selected words: it answers the id of the line she chose, or null. */
  menu: (items: unknown) => ipcRenderer.invoke('faro:menu', items),
  tailnet: () => ipcRenderer.invoke('faro:tailnet'),
  tailnetLogin: () => ipcRenderer.invoke('faro:tailnetLogin'),
  /** Signs this Mac's node out of Tailscale; resolves once it is out (status `logged_out`, then `needs_login`). */
  tailnetLogout: () => ipcRenderer.invoke('faro:tailnetLogout'),
  claimVoice: () => ipcRenderer.invoke('faro:claimVoice'),
  onVoiceTaken: (cb: () => void) => listen('faro:voiceTaken', () => cb()),
  askMicrophone: () => ipcRenderer.invoke('faro:askMicrophone'),
  ...(boot.managedByStore ? {} : {
    /** «Dar acceso a tu Mac»: Accessibility and Screen Recording for Faro, read live, and whose row decides; never prompts. */
    macAccess: () => ipcRenderer.invoke('faro:macAccess'),
    protectedSetup: (action: ProtectedSetupAction) => ipcRenderer.invoke('faro:protectedSetup', action),
    /** Opens System Settings at that permission's list (and only then asks macOS to put Faro on it). */
    openPrivacyPane: (which: 'accessibility' | 'screen') => ipcRenderer.invoke('faro:openPrivacyPane', which),
    /** «Reparar»: takes Faro's old row out of that list, adds Faro again and opens it ({ reset, fix? }). */
    repairPrivacyPane: (which: 'accessibility' | 'screen') => ipcRenderer.invoke('faro:repairPrivacyPane', which),
  }),
  onTailnet: (cb: (s: unknown) => void) => listen('faro:tailnet', cb),
  confirm: (o: { title: string; message?: string; action: string }) => ipcRenderer.invoke('faro:confirm', o),
  ...(boot.managedByStore ? {} : {
    getLoginItem: () => ipcRenderer.invoke('faro:getLoginItem'),
    setLoginItem: (open: boolean) => ipcRenderer.invoke('faro:setLoginItem', open),
  }),
  setTheme: (pref: 'system' | 'light' | 'dark') => ipcRenderer.send('faro:setTheme', pref),
  // Updates from GitHub Releases (desktop/src/updater.ts): the state, «Buscar actualizaciones», «Actualizar ahora».
  updates: boot.managedByStore ? undefined : {
    state: () => ipcRenderer.invoke('faro:updates:state'),
    check: () => ipcRenderer.invoke('faro:updates:check'),
    install: () => ipcRenderer.invoke('faro:updates:install'),
    rollback: () => ipcRenderer.invoke('faro:updates:rollback'),
    onState: (cb: (s: unknown) => void) => listen('faro:updates', cb),
  },

  // ── Mac shell ──
  /** Menu bar, tray and quick-panel commands. Subscribing tells the main process the page is listening. */
  onCommand: (cb: (c: { command: string; arg?: unknown }) => void) => {
    const off = listen('faro:command', cb)
    ipcRenderer.send('faro:shellReady')
    return off
  },
  setShellState: (state: unknown) => ipcRenderer.send('faro:shellState', state),
  setPaused: (paused: boolean) => ipcRenderer.invoke('faro:setPaused', paused),
  ...(!boot.managedByStore && process.platform === 'darwin' ? { openCompanion: () => ipcRenderer.send('faro:openCompanion') } : {}),
  ...(!boot.managedByStore && process.platform === 'darwin' && location.hash !== '#companion' && location.hash !== '#quick' ? {
    dictation: (input: unknown) => ipcRenderer.invoke('faro:dictation', input),
    onDictation: (cb: (event: { key: string; partial: string }) => void) => listen('faro:dictationPreview', cb),
  } : {}),
  ...(location.hash === '#companion' && !boot.managedByStore ? {
    companion: (name: string, data?: unknown) => ipcRenderer.invoke('faro:companion', name, data),
    onCompanionMedia: (cb: (event: unknown) => void) => listen('faro:companionMedia', cb),
    onCompanion: (cb: (event: string) => void) => listen('faro:companion', cb),
  } : {}),
  quickHide: () => ipcRenderer.send('faro:quickHide'),
  ...(location.hash === '#quick' ? { quickWorking: (working: boolean) => ipcRenderer.send('faro:quickWorking', working) } : {}),
  quickResize: (height: number) => ipcRenderer.send('faro:quickResize', height),
  openMain: (target?: unknown) => ipcRenderer.send('faro:openMain', target),
  onQuickShown: (cb: () => void) => listen('faro:quickShown', () => cb()),
})
