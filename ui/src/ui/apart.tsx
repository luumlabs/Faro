import { useEffect, useState, type ComponentType, type ReactNode } from 'react'

/**
 * A part of the app kept in a file of its own (the app itself beside the ⌥Space panel, Settings, pairing): asked
 * for when it is first drawn, or before with `preload()`, and drawn as soon as it is there. Meanwhile, `waiting`.
 *
 * Not React.lazy. A lazy part shows its Suspense fallback first even when its file is a few milliseconds away, and
 * React then holds the part back until that fallback has been on screen for 300 ms (so that loading states do not
 * flicker). Measured: on every start the app opened its connection 300 ms after its own code had arrived, and
 * Settings took 320 ms to open the first time against 25 the next ones.
 *
 * A part that does not arrive throws while it is drawn, so the nearest boundary says so (ui/Safe.tsx); drawn again,
 * it is asked for again.
 */
export function apart<P extends object>(load: () => Promise<ComponentType<P>>, waiting: ReactNode = null) {
  let Part: ComponentType<P> | undefined
  let arriving: Promise<void> | undefined
  const preload = (): Promise<void> =>
    (arriving ??= load()
      .then((part) => {
        // A file that came without the part it was asked for (a name that changed) did not arrive either: said like
        // one that failed, instead of waiting for ever with nothing to tell why.
        if (!part) throw new Error('part')
        Part = part
      })
      .catch((error: unknown) => {
        arriving = undefined
        throw error
      }))
  function Apart(props: P) {
    // Settled when it mounts and kept: what is on screen is never mounted again because its file arrived meanwhile.
    const [drawn, setDrawn] = useState<{ Part?: ComponentType<P>; failed?: unknown }>(() => ({ Part }))
    useEffect(() => {
      if (drawn.Part) return
      preload().then(
        () => setDrawn({ Part }),
        (failed: unknown) => setDrawn({ failed: failed ?? new Error('part') }),
      )
    }, [])
    if (drawn.failed !== undefined) throw drawn.failed
    const Drawn = drawn.Part
    return Drawn ? <Drawn {...props} /> : waiting
  }
  return Object.assign(Apart, { preload })
}
