import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { macEntryWords, updateWords, wayBack, type UpdateState } from '../src/ajustes/logic.ts'
import { readTap, readTarget } from '../src/api/notices/rules.ts'
import { updateNotice, watchMacUpdates, type MacUpdatesBridge, type UpdateNotice } from '../src/api/updates.ts'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  }
}

function fakeBridge(initial: UpdateState) {
  let state = initial
  const subs = new Set<(s: UpdateState) => void>()
  let installs = 0
  let checks = 0
  const bridge: MacUpdatesBridge = {
    state: async () => state,
    check: async () => {
      checks++
      return state
    },
    install: async () => {
      installs++
      state = { ...state, status: 'downloading', progress: { received: 50, total: 100 } }
      subs.forEach((cb) => cb(state))
      return state
    },
    onState: (cb) => {
      subs.add(cb)
      return () => void subs.delete(cb)
    },
  }
  return {
    bridge,
    push: (next: UpdateState) => {
      state = next
      subs.forEach((cb) => cb(state))
    },
    get installs() {
      return installs
    },
    get checks() {
      return checks
    },
  }
}

test('una actualización desde GitHub en macOS tiene aviso propio y lleva a Ajustes › Esta Mac', () => {
  const current = { version: '0.1.0', build: 1 }
  assert.equal(updateNotice(null), null)
  assert.equal(updateNotice({ status: 'current', current }), null)

  const offer: UpdateState = {
    status: 'available',
    current,
    available: { version: '0.2.0', build: 5, notes: 'Reconexión rápida' },
  }
  const n = updateNotice(offer)
  assert.deepEqual(n, {
    key: 'mac:0.2.0+5',
    id: 'faro-update',
    title: 'Hay una versión nueva de Faro',
    body: 'La versión 0.2.0 está lista para actualizar.',
    tap: { target: { kind: 'settings', level: 'mac' } },
  })

  // A version that has failed before, or a development run, does not bother her by itself.
  assert.equal(updateNotice({ ...offer, failedBefore: { version: '0.2.0', reason: 'start' } }), null)
  assert.equal(updateNotice({ ...offer, blocked: 'dev' }), null)
  // On a read-only volume, or translocated, it tells her without promising to install by itself.
  assert.equal(updateNotice({ ...offer, blocked: 'readOnly' })?.body, 'Hay una versión nueva (0.2.0), pero esta copia no puede instalarla sola.')

  // After updating and restarting, it confirms the installed version once.
  const installed = updateNotice({ status: 'current', current: { version: '0.2.0', build: 5 }, updatedFrom: '0.1.0' })
  assert.deepEqual(installed, {
    key: 'mac-installed:0.2.0+5',
    id: 'faro-updated',
    title: 'Faro se actualizó',
    body: 'Ahora tienes la versión 0.2.0.',
    tap: { target: { kind: 'settings', level: 'mac' } },
  })
})

test('se puede volver a la versión anterior mientras sepa leer los datos; si no, se dice por qué en vez de ofrecerlo', () => {
  const previous = { version: '0.1.0', build: 1, until: '2026-12-20T10:00:00.000Z' }
  const settled: UpdateState = { status: 'current', current: { version: '0.2.0', build: 2 }, previous }
  assert.equal(wayBack(settled), '0.1.0')
  assert.equal(updateWords(settled).detail, undefined)
  assert.equal(wayBack({ ...settled, status: 'downloading' }), undefined, 'con otra versión en camino')

  const moved: UpdateState = { ...settled, previous: { ...previous, dataMoved: true } }
  assert.equal(wayBack(moved), undefined)
  assert.equal(updateWords(moved).detail, 'Ya no se puede volver a la 0.1.0: tus datos se pusieron al día con esta.')
})

test('watchMacUpdates anuncia cada versión nueva una sola vez, calla si Esta Mac ya está abierta y reintenta si estaba oculta sin permiso', async () => {
  const storage = memoryStorage()
  const current = { version: '0.1.0', build: 1 }
  const { bridge, push } = fakeBridge({ status: 'current', current })
  const announced: UpdateNotice[] = []
  let viewing = false
  let allow = true

  const onAnnounce = (n: UpdateNotice) => {
    if (!allow) return false
    announced.push(n)
    return true
  }

  const stop = watchMacUpdates(onAnnounce, { bridge, storage, visible: () => true, viewing: () => viewing })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(announced.length, 0)

  // 0.2.0 arrives from GitHub: it is announced once.
  const v2: UpdateState = { status: 'available', current, available: { version: '0.2.0', build: 2 } }
  push(v2)
  assert.equal(announced.length, 1)
  assert.equal(announced[0]?.body, 'La versión 0.2.0 está lista para actualizar.')

  // The same state again, or mounting again, does not repeat the notice.
  push(v2)
  assert.equal(announced.length, 1)
  stop()

  const stop2 = watchMacUpdates(onAnnounce, { bridge, storage, visible: () => true, viewing: () => viewing })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(announced.length, 1)

  // If she is looking at Ajustes › Esta Mac when 0.3.0 comes out, it counts as seen: no notice at the top as well.
  viewing = true
  push({ status: 'available', current, available: { version: '0.3.0', build: 3 } })
  assert.equal(announced.length, 1)
  viewing = false
  push({ status: 'available', current, available: { version: '0.3.0', build: 3 } })
  assert.equal(announced.length, 1)

  // If 0.4.0 arrives in the background without the system's permission (allow = false), it waits for her to come back.
  allow = false
  const v4: UpdateState = { status: 'available', current, available: { version: '0.4.0', build: 4 } }
  push(v4)
  assert.equal(announced.length, 1)
  allow = true
  push(v4)
  assert.equal(announced.length, 2)
  assert.equal(announced[1]?.key, 'mac:0.4.0+4')
  stop2()
})

test('la portada de Ajustes, el menú de macOS y el toque del aviso llevan directo a Esta Mac para actualizar', () => {
  const current = { version: '0.1.0', build: 1 }
  const offer: UpdateState = { status: 'available', current, available: { version: '0.2.0', build: 2 } }

  // On the first page of Ajustes, «Esta Mac» announces the version there is.
  assert.equal(macEntryWords(false, null), 'Permisos, arranque y actualizaciones')
  assert.equal(macEntryWords(false, offer), 'Hay una versión nueva: 0.2.0.')
  assert.equal(macEntryWords(true, offer), 'Falta darme acceso')
  assert.deepEqual(updateWords(offer), { line: 'Hay una versión nueva: 0.2.0.', action: 'install' })

  // The notice's target keeps the level «mac», and takes no old or arbitrary section.
  assert.deepEqual(readTarget({ kind: 'settings', level: 'mac' }), { kind: 'settings', level: 'mac' })
  assert.deepEqual(readTarget({ kind: 'settings', section: 'connections' }), { kind: 'settings' })
  assert.deepEqual(readTap({ target: { kind: 'settings', level: 'mac' } }), { target: { kind: 'settings', level: 'mac' } })

  // The menu's «Buscar actualizaciones…» and the menu-bar icon open «Esta Mac».
  assert.match(read('../../desktop/src/main.ts'), /function openUpdates\(check: boolean\) \{\n  toMain\('go', 'settings:mac'\)/)
  assert.match(read('../src/api/shell.ts'), /arg === 'settings:mac'\) openSettings\('mac'\)/)

  // App.tsx takes the level 'mac', and it can be jumped to with Ajustes already open.
  const app = read('../src/App.tsx')
  assert.match(app, /level === 'mac'/)
  assert.match(app, /<Ajustes start=\{settingsStart\} jump=\{settingsJump\}/)

  // Ajustes › Esta Mac ties updating, and going back to the version before, to faroDesktop.updates.
  const ajustes = read('../src/views/Ajustes.tsx')
  assert.match(ajustes, /useMacUpdate\(true\)/)
  assert.match(ajustes, /updates!\.install\(\)/)
  assert.match(ajustes, /updates!\.rollback!\(\)/)
})
