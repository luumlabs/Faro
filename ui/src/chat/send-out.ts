import { keepBytesNatively, nativeSaves } from '../api/keep-file.ts'

/** Whether this device has a share sheet that takes files. */
export const sharesFiles = () => typeof navigator.canShare === 'function' && typeof File === 'function' && navigator.canShare({ files: [new File([], 'a.png', { type: 'image/png' })] })

/**
 * A picture, a document, a video or a sound leaves by her hand: the system's own share sheet where there is one that
 * takes files (the iPhone and the iPad: Save Video, Save to Files…), a saved file on the Mac.
 */
export async function sendOut(blob: Blob, name: string): Promise<void> {
  // Android's web view has neither a share sheet nor downloads: the app keeps it where the person picks.
  if (nativeSaves()) return keepBytesNatively(blob, name)
  const file = new File([blob], name, { type: blob.type })
  // The sheet opens only within ~5 s of a tap: a slow download before it is refused (NotAllowedError), and the caller
  // keeps the bytes for a second tap. Closing the sheet without choosing is not a failure.
  if (navigator.canShare?.({ files: [file] })) {
    return navigator.share({ files: [file] }).catch((e: unknown) => {
      if ((e as { name?: string })?.name !== 'AbortError') throw e
    })
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  // The save has the bytes by now; the address made for it is let go.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
