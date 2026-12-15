// SPDX-License-Identifier: AGPL-3.0-only
// With the additional terms under section 7 of the license in NOTICE.md, at the root of the repository.
import type { DraftStorage } from './drafts.ts'

export interface AndroidDraftStorage extends DraftStorage {
  committed(): Promise<void>
}

/** Opening a damaged or locked database must not hold the whole app on its launch screen.
 * Only a successful strict transaction makes the legacy import authoritative. */
export function openAndroidDraftStorage(
  factory: IDBFactory,
  migrate: () => Iterable<[string, string]>,
  timeoutMs = 3000,
): Promise<AndroidDraftStorage> {
  return new Promise((resolve, reject) => {
    let done = false
    let db: IDBDatabase | undefined
    let loading: IDBTransaction | undefined
    const fail = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { loading?.abort() } catch { /* Already finished. */ }
      db?.close()
      reject(new Error('android_draft_storage_unavailable'))
    }
    const timer = setTimeout(fail, timeoutMs)
    let open: IDBOpenDBRequest
    try { open = factory.open('faro.android.drafts', 1) } catch { fail(); return }
    open.onblocked = fail
    open.onerror = fail
    open.onupgradeneeded = () => {
      if (done) open.transaction?.abort()
      else open.result.createObjectStore('entries')
    }
    open.onsuccess = () => {
      const opened = open.result
      if (done) { opened.close(); return }
      db = opened
      const values = new Map<string, string>()
      try { loading = db.transaction('entries', 'readwrite', { durability: 'strict' }) } catch { fail(); return }
      const tx = loading
      const store = tx.objectStore('entries')
      const marker = store.get('migrated')
      marker.onsuccess = () => {
        if (marker.result !== true) {
          try {
            for (const [key, value] of migrate()) store.put(value, key)
            store.put(true, 'migrated')
          } catch { fail(); return }
        }
        const cursor = store.openCursor()
        cursor.onsuccess = () => {
          const row = cursor.result
          if (!row) return
          if (typeof row.key === 'string' && typeof row.value === 'string') values.set(row.key, row.value)
          row.continue()
        }
      }
      tx.onabort = fail
      tx.oncomplete = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(bufferedDrafts(opened, values))
      }
    }
  })
}

/** A package update can stop a foreground WebView before its DOM Storage flushes.
 * Reads stay synchronous for the composer. Edits made in one event share one strict on-disk transaction. */
function bufferedDrafts(db: IDBDatabase, values: Map<string, string>): AndroidDraftStorage {
  const dirty = new Set<string>()
  const waiting = new Set<() => void>()
  let writing = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryDelay = 1000
  let closed = false
  db.onversionchange = () => {
    closed = true
    clearTimeout(retry)
    db.close()
  }
  function flush() {
    if (closed || writing || !dirty.size) return
    clearTimeout(retry)
    retry = undefined
    const batch = [...dirty]
    dirty.clear()
    writing = true
    const failed = () => {
      writing = false
      // If disk space runs out, back off. Retry the latest intent for each key, including deletions.
      for (const key of batch) dirty.add(key)
      if (!closed) retry = setTimeout(flush, retryDelay)
      retryDelay = Math.min(60_000, retryDelay * 2)
    }
    let tx: IDBTransaction
    try { tx = db.transaction('entries', 'readwrite', { durability: 'strict' }) } catch { failed(); return }
    tx.onabort = failed
    tx.oncomplete = () => {
      writing = false
      retryDelay = 1000
      if (dirty.size) flush()
      else {
        for (const resolve of waiting) resolve()
        waiting.clear()
      }
    }
    const store = tx.objectStore('entries')
    try {
      for (const key of batch) {
        const value = values.get(key)
        if (value === undefined) store.delete(key)
        else store.put(value, key)
      }
    } catch { tx.abort() }
  }
  function changed(key: string) {
    dirty.add(key)
    if (dirty.size === 1 && !writing && retry === undefined) queueMicrotask(flush)
  }
  return {
    get length() { return values.size },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem(key, value) {
      if (values.get(key) === value) return
      values.set(key, value)
      changed(key)
    },
    removeItem(key) {
      if (values.delete(key)) changed(key)
    },
    committed() {
      if (!writing && !dirty.size) return Promise.resolve()
      return new Promise(resolve => { waiting.add(resolve); flush() })
    },
  }
}
