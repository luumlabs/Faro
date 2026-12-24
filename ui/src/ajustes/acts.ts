import { useCallback, useEffect, useRef, useState } from 'react'
import { autonomySigningMessage, biometricError, FaroSecure, openExternal, platform, ruleDeleteSigningMessage } from '../api/platform.ts'
import { clearAllDrafts } from '../api/drafts.ts'
import { forgetMobileChat } from '../api/mobile-chat.ts'
import { KeepFailed, keepSignedNatively, nativeSaves } from '../api/keep-file.ts'
import { api, getState, onStateChange, refreshProviders, setState, useStore, type Agent, type Provider } from '../api/store.ts'
import { lang, t } from '../i18n/index.ts'
import { eraseSigningMessage, firstModel, isOn, removalNeedsProof, sentence, type ModelInfo, type Rule } from './logic.ts'

/*
 * What Ajustes and the welcome ask of the server. The three things that give Faro a freer hand (the automatic mode,
 * taking back an «ask me» or a «never», erasing everything) carry each device's strong proof: on the Mac the app's main
 * process does them after Touch ID (the window never has that token); on the iPhone, a Face ID signature over a number
 * used once. A development tab has neither: the server says no, in its own sentence.
 */

const freshNonce = async () => String((await api().post<{ nonce: string }>('/api/rules/nonce')).nonce)

async function faceId(message: string): Promise<string> {
  try {
    return (await FaroSecure.sign({ message, lang })).signature
  } catch (e) {
    throw biometricError(e, getState().host)
  }
}

/**
 * Her rule: Face ID is for money and for the Cofre, not for working with Faro. What touches money or secrets (a
 * higher cap, a card, a password, a model's key), and exporting everything: on the Mac it is an ordinary request; on
 * the iPhone she signs it with Face ID. The signature ties a number of the Mac's, used once, to that exact request
 * (its path and its body: shared/proof.ts), so it is no good for anything else, nor twice. `widens`: whether the
 * change gives a freer hand (shared/widening.ts); what takes it away never asks for anything. The body goes straight
 * to the request: it is neither kept nor repeated here.
 */
export function signed<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body: unknown, widens = true): Promise<T> {
  return api().signed<T>(method, path, body, widens)
}

/** `signed` for an answer that is a file: the bytes come back as a Blob, never parsed (api/client.ts `signedBlob`). */
export function signedBlob(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body: unknown, widens = true): Promise<Blob> {
  return api().signedBlob(method, path, body, widens)
}

/** Pausing it and waking it again, from anywhere. */
export async function setPaused(paused: boolean) {
  const { clientEpoch } = getState()
  const r = await api().post<{ paused: boolean }>('/api/pause', { paused })
  if (getState().clientEpoch !== clientEpoch) return
  // The pause does not come with `settings.updated`: it is written here with what the server answered.
  setState((s) => ({ settings: { ...s.settings, paused: !!r.paused } }))
}

let lastSaved: Promise<unknown> = Promise.resolve()
/**
 * An ordinary setting. The server skips in silence what is not valid: what counts is what it answers. They travel one
 * after another, in the order they were chosen: each answer carries every setting, and one that came late would undo on
 * the screen what was chosen after it. `widens`: it lets Faro spend more, and from a phone that is signed.
 */
export function saveSetting(patch: Record<string, unknown>, widens = false): Promise<Record<string, unknown>> {
  const client = api()
  const send = async () => {
    const settings = await client.signed<Record<string, unknown>>('PATCH', '/api/settings', patch, widens)
    if (api() === client) setState({ settings })
    return settings
  }
  const mine = lastSaved.then(send, send)
  lastSaved = mine
  return mine
}

/** The mode lives on the base. Only the signed response can change the selector. */
export async function setAutonomy(mode: 'auto' | 'ask') {
  const client = api()
  const apply = async () => {
    if (mode === 'auto') {
      if (platform === 'desktop' && window.faroDesktop?.setAutonomyStrong) return window.faroDesktop.setAutonomyStrong(mode)
      if (platform === 'mobile') {
        const nonce = String((await client.post<{ nonce: string }>('/api/rules/nonce')).nonce)
        if (api() !== client) return
        const signature = await faceId(autonomySigningMessage(nonce, mode))
        if (api() !== client) return
        return client.post('/api/autonomy', { mode, nonce, signature })
      }
    }
    return client.post('/api/autonomy', { mode })
  }
  const settings = await apply()
  if (api() !== client) return
  if (settings?.autonomy !== mode) throw new Error(t('ajustes.modoSinCambio'))
  setState(s => ({ settings: { ...s.settings, autonomy: mode } }))
}

export async function removeRule(rule: Rule) {
  if (removalNeedsProof(rule)) {
    if (platform === 'desktop' && window.faroDesktop?.deleteRulesStrong) return window.faroDesktop.deleteRulesStrong([rule.id])
    if (platform === 'mobile') {
      const nonce = await freshNonce()
      const signature = await faceId(ruleDeleteSigningMessage(nonce, [rule.id]))
      return api().post('/api/rules/delete', { ids: [rule.id], nonce, signature })
    }
  }
  return api().del(`/api/rules/${rule.id}`)
}

/** Erasing everything: the sentence she writes and the strong proof. */
export async function eraseEverything(confirm: string) {
  const done = await (async () => {
    if (platform === 'desktop' && window.faroDesktop) return window.faroDesktop.decideStrong('', 'erase', { confirm })
    if (platform === 'mobile') {
      const nonce = await freshNonce()
      const signature = await faceId(eraseSigningMessage(nonce))
      return api().post('/api/erase', { confirm, nonce, signature })
    }
    return api().post('/api/erase', { confirm })
  })()
  // What she had half-written is hers on this device, and it is part of what she asked to erase.
  await clearAllDrafts()
  if (platform === 'mobile') forgetMobileChat()
  return done
}

/** A copy ready to go out: on the iPhone it waits for a second tap, which is the one that opens the share sheet. */
export interface ExportFile {
  file: File
}

/**
 * Why Android could not keep the copy, as this screen says it: the base's refusal in its own words (a 401 ends the
 * connection, as for any request), a place that cannot be written, or else the plain «No se pudo» (logic.ts sentence).
 */
function keptCopyError(e: unknown): unknown {
  if (!(e instanceof KeepFailed)) return e
  if (e.code === 'REFUSED' && e.status) {
    let said: unknown = {}
    try {
      said = e.body ? JSON.parse(e.body) : {}
    } catch {}
    return api().refused(e.status, said)
  }
  return e.code === 'UNWRITABLE' ? new Error(t('ajustes.copiaSinSitio')) : e
}

/**
 * What Faro keeps of her, to a file: on the Mac, as a download. On the iPhone the share sheet only opens within some
 * 5 s of a tap, and Face ID and the download take longer: the file is got ready here and handed back, and
 * `shareExport`, on a tap of hers, shares it.
 */
export async function exportEverything(): Promise<ExportFile | undefined> {
  const name = `faro-${new Date().toISOString().slice(0, 10)}.json`
  // On Android the app itself fetches it where the person picks: its web view keeps no download.
  if (nativeSaves()) {
    await keepSignedNatively(() => api().signedFileRequest('/api/export'), name, 'application/json').catch((e) => {
      throw keptCopyError(e)
    })
    return undefined
  }
  // The bytes the server streamed go to the file as they are: her history may be hundreds of MB, and a parse followed
  // by a re-stringify would hold it several times over (and stop at the longest string the web view can build).
  const bytes = await signedBlob('GET', '/api/export', undefined)
  // Only the label changes (the server adds a charset): a slice of a Blob shares its bytes, it does not copy them.
  const blob = bytes.slice(0, bytes.size, 'application/json')
  if (platform === 'mobile' && typeof File !== 'undefined' && navigator.canShare) {
    const file = new File([blob], name, { type: 'application/json' })
    if (navigator.canShare({ files: [file] })) return { file }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return undefined
}

/** Opens the share sheet with the copy: called right in the tap, with nothing waited for before it. */
export function shareExport(copy: ExportFile): Promise<void> {
  // Closing the sheet without choosing anything is not a failure.
  return navigator.share({ files: [copy.file] }).catch((e: unknown) => {
    const name = (e as { name?: string })?.name
    if (name === 'AbortError') return
    throw name === 'NotAllowedError' ? new Error(t('ajustes.compartirNoSalio')) : e
  })
}

// ── What it thinks with ──

const putProvider = (status: Provider) => setState((s) => ({ providers: s.providers.map((p) => (p.id === status.id ? status : p)) }))

/**
 * Tries the key and, if it works, keeps it. It does not change what Faro thinks with: that is `thinkWith`. From the
 * iPhone she signs it: with somebody else's key, what Faro thinks would go to the account of whoever put it there.
 */
export async function connectKey(id: string, apiKey: string) {
  putProvider(await signed<Provider>('POST', `/api/providers/${id}/connect`, { apiKey }))
}

export async function selectLocalModel(server: string, model: string) {
  const agent = await api().post<Agent>('/api/providers/local/select', { server, model })
  setState((s) => ({ agents: s.agents.map((a) => (a.id === agent.id ? agent : a)) }))
}

/** Faro thinks with that model from now on. */
export async function thinkWith(provider: string, model: string) {
  const main = getState().agents.find((a) => a.role === 'main') ?? (await api().get<Agent[]>('/api/agents')).find((a) => a.role === 'main')
  if (!main) throw new Error(t('ajustes.sinAgente'))
  const agent = await api().patch<Agent>(`/api/agents/${main.id}`, { provider, model })
  setState((s) => ({ agents: s.agents.map((a) => (a.id === agent.id ? agent : a)) }))
}

/** How much Faro thinks before it answers: «auto» or one of its model's levels. */
export async function setEffort(level: string) {
  const main = getState().agents.find((a) => a.role === 'main')
  if (!main) throw new Error(t('ajustes.sinAgente'))
  const agent = await api().patch<Agent>(`/api/agents/${main.id}`, { reasoning: level })
  setState((s) => ({ agents: s.agents.map((a) => (a.id === agent.id ? agent : a)) }))
}

/** A provider just connected, first used with its usual model (or the first of its list that will do). */
export async function thinkWithFirst(provider: string) {
  const models = provider === 'openrouter' ? [] : await api()
    .get<ModelInfo[]>(`/api/providers/${provider}/models`)
    .catch(() => [] as ModelInfo[])
  const model = firstModel(provider, models)
  if (!model) throw new Error(t('ajustes.sinModelos'))
  await thinkWith(provider, model)
}

/** Its key is deleted (or its session closed). What Faro thinks with does not change by itself: if it was this one, Faro has no model until she picks another. */
export async function disconnectProvider(id: string) {
  putProvider(await api().put<Provider>(`/api/providers/${id}`, { apiKey: null }))
}

/**
 * Signing in with an account instead of pasting a key: the server gives the address (never to a phone) and it opens
 * outside, in the browser. What comes back from there is received by the server, never by this page.
 */
export async function startSignIn(kind: 'chatgpt' | 'openrouter', fresh = false): Promise<string> {
  const r = kind === 'chatgpt' ? await api().post<{ url?: string }>('/api/providers/chatgpt/connect', { fresh }) : await api().post<{ url?: string }>('/api/providers/openrouter/connect')
  const url = String(r?.url ?? '')
  if (!/^https:\/\//.test(url)) throw new Error(t('ajustes.noSePudo'))
  openExternal(url)
  return url
}

/**
 * Waits until the server says that provider is connected: it tells with `providers.updated` and, in case that is lost,
 * it is asked every few seconds. `false` if the wait ends before (she cancelled or closed).
 */
export function untilConnected(id: string, signal: AbortSignal): Promise<boolean> {
  const { clientEpoch, providers } = getState()
  // Opening a new sign-in while another account is configured must wait
  // for a new provider list, even if other state changes first.
  const connected = () => {
    const current = getState()
    return current.clientEpoch === clientEpoch && current.providers !== providers &&
      current.providers.some(p => p.id === id && isOn(p))
  }
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearInterval(timer)
      off()
      signal.removeEventListener('abort', stop)
      resolve(ok)
    }
    // If the wait ends just as it gets connected (the screen changes at that moment), it counts as connected.
    const stop = () => finish(connected())
    const off = onStateChange(() => {
      if (getState().clientEpoch !== clientEpoch) finish(false)
      else if (connected()) finish(true)
    })
    const timer = setInterval(() => void refreshProviders().catch(() => undefined), 3000)
    signal.addEventListener('abort', stop)
    if (signal.aborted) stop()
  })
}

// ── Reading and doing, for the screens ──

/**
 * What each list said last, per server: a screen opened again comes out whole with it, and the read on opening only
 * corrects it (without this, on an iPhone, a row that arrived late moved the ones under it). What is in the vault, the
 * payments and the sites the browser is signed in to are not kept: they live only while their screen is open.
 */
const lastLoads = new WeakMap<object, Map<string, unknown>>()
export const keepsLast = (path: string) => !/^\/api\/(vault|ledger|pair|agents)(?=[/?]|$)/.test(path)
function lastOf(client: object): Map<string, unknown> {
  let kept = lastLoads.get(client)
  if (!kept) lastLoads.set(client, (kept = new Map()))
  return kept
}
function readLast<T>(path: string | null): T | undefined {
  if (!path || !keepsLast(path)) return undefined
  try {
    return lastOf(api()).get(path) as T | undefined
  } catch {
    return undefined
  }
}
/** A list read before its screen opens, so that the first time too it comes out whole (views/Ajustes.tsx). */
export function readAhead(path: string) {
  if (!keepsLast(path)) return
  try {
    const client = api()
    if (lastOf(client).has(path)) return
    void client.get(path).then(
      (d) => void (lastOf(client).has(path) || lastOf(client).set(path, d)),
      () => undefined,
    )
  } catch {}
}

/**
 * A list of the server's that is kept up to date: read on opening, when the connection comes back and when one of the
 * events that change it arrives (most carry no data: they mean «read again»). Opened again, it begins with what it read
 * last time (`keepsLast`). `reload` ends when it has been read again: whoever changed the list waits for it.
 */
export function useLoad<T>(path: string | null, events: string[] = []): { data: T | undefined; failed: string; reload: () => Promise<void> } {
  const epoch = useStore((s) => s.connectionEpoch)
  const [data, setData] = useState<T | undefined>(() => readLast<T>(path))
  const [failed, setFailed] = useState('')
  const again = useRef(async () => {})
  const key = events.join(' ')
  useEffect(() => {
    if (!path) return
    let alive = true
    let generation = 0
    const load = (again.current = () => {
      const request = ++generation
      const client = api()
      return client
        .get<T>(path)
        .then((d) => {
          if (!alive || request !== generation) return
          if (keepsLast(path)) lastOf(client).set(path, d)
          setData(d)
          setFailed('')
        })
        .catch((e) => void (alive && request === generation && setFailed(sentence(e))))
    })
    void load()
    const off = key ? api().on((e: { type?: string }) => e?.type && key.split(' ').includes(e.type) && void load()) : undefined
    return () => {
      alive = false
      off?.()
    }
  }, [path, key, epoch])
  return { data, failed, reload: useCallback(() => again.current(), []) }
}

/**
 * «Entrar con Google» for Gemini: the ID and the secret of the client she made in her Google Cloud project go straight
 * to the server (never from a phone), which gives back Google's address, opened outside. The secret is neither kept in
 * the page nor repeated; what comes back from Google is received by the server.
 */
export async function startGoogleSignIn(clientId: string, clientSecret: string): Promise<void> {
  const r = await api().post<{ url?: string }>('/api/providers/google/signin', { clientId, clientSecret })
  const url = String(r?.url ?? '')
  if (!url.startsWith('https://accounts.google.com/')) throw new Error(t('ajustes.noSePudo'))
  openExternal(url)
}
