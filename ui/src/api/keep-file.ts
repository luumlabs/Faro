import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { keepScreenOn } from './screen-on.ts'

/*
 * Keeping a file Faro handed over on the phone and the tablet (chat/Media.tsx useKeep), done by the app itself:
 *
 *   - On the iPhone and the iPad (mobile/ios/App/App/FaroFiles.swift) the app downloads it straight to a file, telling
 *     the page how much has come, and opens the system's share sheet on that file (Save Video, Save to Files…). The
 *     page's own share (navigator.share) reads the whole file into the web view's memory, and again to hand it over,
 *     which a video of a gigabyte does not survive; and it opens only within ~5 s of a tap, long gone by the time a big
 *     file is here. The file leaves the phone's temporary folder once the sheet is done with it.
 *   - On Android (mobile/android/app/src/main/java/com/faro/mobile/FaroFilesPlugin.java), whose web view has neither a
 *     share sheet nor downloads, the system's own «save as» asks first where it goes, and the app then downloads it
 *     straight there. A picture on screen and the copy of everything (ajustes/acts.ts) go the same way. When it cannot,
 *     it says why as a KeepFailed, for the caller to say in the person's language.
 *
 * Where a file comes from and with what headers is the caller's to say (api/client.ts fileRequest, signedFileRequest):
 * nothing here talks to the base.
 */

interface FaroFilesPlugin {
  share(o: { id: string; url: string; authorization: string; name: string }): Promise<{ completed: boolean }>
  pick(o: { name: string; mime?: string }): Promise<{ id?: string }>
  download(o: { id: string; url: string; headers: Record<string, string> }): Promise<void>
  write(o: { id: string; data: string }): Promise<void>
  forget(o: { id: string }): Promise<void>
  addListener(event: 'progress', fn: (e: { id: string; part: number }) => void): Promise<PluginListenerHandle>
}

/** What the app fetches by itself: the address on the endpoint of right now, and the headers it goes with. */
export type FileRequest = { url: string; headers: Record<string, string> }

/**
 * Why Android could not keep a file: the app's code (REFUSED, UNWRITABLE, CUT, BUSY…) and, when the base refused,
 * its status and its answer, which the caller's client reads as any refusal of the base (api/client.ts refused). It
 * carries no sentence of its own: the app's are in English, and the caller says it in the person's language.
 */
export class KeepFailed extends Error {
  code: string
  status?: number
  body?: string
  constructor(code: string, status?: number, body?: string) {
    super('')
    this.name = 'KeepFailed'
    this.code = code
    if (status !== undefined) this.status = status
    if (body !== undefined) this.body = body
  }
}

/** A refusal of the app (Capacitor's error: `code`, and `data` with the base's status and answer) as a KeepFailed. */
function failed(e: any): KeepFailed {
  const data = e?.data
  return new KeepFailed(typeof e?.code === 'string' ? e.code : 'FAILED', Number.isInteger(data?.status) ? data.status : undefined, typeof data?.body === 'string' ? data.body : undefined)
}

/** What the app was asked, with its refusal as a KeepFailed. */
const asked = <T,>(call: Promise<T>): Promise<T> => call.catch((e) => Promise.reject(failed(e)))

const FaroFiles = registerPlugin<FaroFilesPlugin>('FaroFiles')

/** This app keeps files natively (a build of the phone app that has FaroFiles). */
export const nativeKeep = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('FaroFiles')

/** Keeping natively saves where the person picks (Android) instead of opening the share sheet (the iPhone and the iPad). */
export const nativeSaves = () => nativeKeep() && Capacitor.getPlatform() === 'android'

/** Hears how much of the download `id` has come (0–1), with the screen on, until the returned function is called. */
async function hear(id: string, onProgress: (part: number) => void): Promise<() => void> {
  const free = keepScreenOn()
  const heard = await FaroFiles.addListener('progress', (e) => {
    if (e?.id !== id || !Number.isFinite(e.part)) return
    onProgress(Math.min(1, Math.max(0, e.part)))
    // All here: the iPhone's share sheet may stay open as long as she likes, and the screen may go out over it.
    if (e.part >= 1) free()
  })
  return () => {
    free()
    void heard.remove()
  }
}

/**
 * Android: asks where the file goes, then has the app fetch `request` straight there. Closing the «save as» is not a
 * failure; a place picked is given up when the request cannot be made (a fingerprint refused) or the file does not
 * come whole.
 */
async function saveNatively(name: string, mime: string | undefined, request: () => Promise<FileRequest>, onProgress: (part: number) => void): Promise<void> {
  const { id } = await asked(FaroFiles.pick({ name, ...(mime ? { mime } : {}) }))
  if (!id) return
  let sent: FileRequest
  try {
    sent = await request()
  } catch (e) {
    void FaroFiles.forget({ id })
    throw e
  }
  const stop = await hear(id, onProgress)
  try {
    await asked(FaroFiles.download({ id, ...sent }))
  } finally {
    stop()
  }
}

/**
 * Keeps the file `request` says (a file of the base, with this device's token) under `name`; `onProgress` hears how
 * much has come (0–1).
 */
export async function keepNatively(request: () => Promise<{ url: string; authorization: string }>, name: string, onProgress: (part: number) => void): Promise<void> {
  if (nativeSaves()) {
    return saveNatively(name, undefined, async () => {
      const { url, authorization } = await request()
      return { url, headers: { authorization } }
    }, onProgress)
  }
  const { url, authorization } = await request()
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  const stop = await hear(id, onProgress)
  try {
    await FaroFiles.share({ id, url, authorization, name })
  } finally {
    stop()
  }
}

/** Android: an answer that needs the person's proof (the copy of everything), fetched by the app straight where they pick. */
export function keepSignedNatively(request: () => Promise<FileRequest>, name: string, mime: string): Promise<void> {
  return saveNatively(name, mime, request, () => {})
}

/** Android: bytes this page already holds (a picture on screen), kept where the person picks. */
export async function keepBytesNatively(blob: Blob, name: string): Promise<void> {
  const { id } = await asked(FaroFiles.pick({ name, ...(blob.type ? { mime: blob.type } : {}) }))
  if (!id) return
  let data: string
  try {
    data = await base64(blob)
  } catch (e) {
    void FaroFiles.forget({ id })
    throw e
  }
  await asked(FaroFiles.write({ id, data }))
}

/** A blob's bytes as base64 (a picture: a few MB at most), a piece at a time. */
async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}
