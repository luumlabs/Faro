import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ChatMessage } from '../src/providers/types.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../src/app.ts')
const { createConversation } = await import('../src/agents/conversations.ts')
const { lighter } = await import('../src/agents/lighter.ts')
const { stateText } = await import('../src/tools/computer.ts')

// One field in a long local inventory changes with each step. No screen, microphone or model is needed.
function inventory(n: number) {
  const fields = Array.from({ length: 90 }, (_, i) => {
    const id = 10 + 3 * i
    const name = ['Té verde', 'Arándanos', 'Arroz integral', 'Pan de centeno', 'Aceite de oliva'][i % 5]
    return [
      `    [${id}] Row "Estante ${i + 1}"`,
      `      [${id + 1}] StaticText "${name}"`,
      `      [${id + 2}] TextField "Unidades" value="${i === 45 ? n : 3 * i}" (Confirm)`,
    ].join('\n')
  })
  return stateText({
    app: { name: 'Inventario', bundleId: 'example.inventory' },
    window: 'Almacén',
    menubar: '[1] Inventario | [2] Archivo | [3] Editar',
    focused: `[147] TextField "Unidades" value="${n}"`,
    text: ['[4] Window "Almacén"', '  [5] Table "Existencias"', ...fields, '  [280] Button "Aplicar" (Press)'].join('\n'),
  })
}

const tool = (content: string, toolCallId = 'read', toolName = 'mac_ui'): ChatMessage =>
  ({ role: 'tool', toolCallId, toolName, content })
const rowRef = /^… \(filas AX (\d+)–(\d+) idénticas en la siguiente lectura mac_ui\)$/

// Resolve references from the newest tree backwards. Even ordering and spaces must round-trip.
function reconstruct(readings: string[]) {
  const restored = [...readings]
  for (let i = restored.length - 2; i >= 0; i--) {
    const next = restored[i + 1]!.split('\n')
    const start = next.indexOf('Interfaz:') + 1
    restored[i] = restored[i]!.split('\n').map(line => {
      const ref = rowRef.exec(line)
      return ref ? next.slice(start + Number(ref[1]) - 1, start + Number(ref[2])).join('\n') : line
    }).join('\n')
  }
  return restored
}

test('twenty full AX reads keep the latest tree and every earlier value with less than a tenth of the history text', t => {
  const history = Array.from({ length: 20 }, (_, i) => tool(inventory(i), 'r' + i))
  const original = history.map(m => m.content)
  const sent = lighter(history)
  assert.equal(sent.at(-1), history.at(-1))
  assert.deepEqual(history.map(m => m.content), original)
  assert.deepEqual(reconstruct(sent.map(m => m.content)), original)
  for (let i = 0; i < history.length; i++) {
    assert.ok(sent[i]!.content.includes(`[147] TextField "Unidades" value="${i}" (Confirm)`))
    assert.ok(sent[i]!.content.includes(`Foco: [147] TextField "Unidades" value="${i}"`))
    assert.equal(sent[i]!.toolCallId, 'r' + i)
  }
  // Only the previously latest entry may change when the next read arrives.
  assert.deepEqual(lighter(history.slice(0, -1)).slice(0, -1), sent.slice(0, -2))
  assert.deepEqual(lighter(sent), sent)
  const chars = (ms: ChatMessage[]) => ms.reduce((n, m) => n + m.content.length, 0)
  t.diagnostic(`AX read content only, characters: ${chars(history)} → ${chars(sent)}`)
  assert.ok(chars(sent) * 10 < chars(history))
})

test('order, movement, indentation, inserted rows, alerts and warnings survive historical compaction', () => {
  const first = inventory(1).replace('[147] TextField', '  [147] SecureTextField')
    .replace('[150] TextField', '[150] StaticText "Permiso denegado"\n      [1591] TextField')
    + '\nAviso: el botón está bloqueado.\n\n(Captura adjunta)'
  const second = inventory(2).replace('    [43] Row "Estante 12"', '  [43] Row "Estante 12"')
  const third = inventory(3).replace('[150] TextField', '[150] Button')
  const readings = [first, second, third]
  const compact = lighter(readings.map((m, i) => tool(m, 'r' + i)))
  assert.deepEqual(reconstruct(compact.map(m => m.content)), readings)
  assert.match(compact[0]!.content, /Permiso denegado/)
  assert.match(compact[0]!.content, /SecureTextField/)
  assert.match(compact[0]!.content, /Aviso: el botón está bloqueado.\n\n\(Captura adjunta\)$/)
  assert.match(compact[1]!.content, /\n  \[43\] Row/)
  assert.match(compact[1]!.content, /\[150\] TextField/)
})

test('selective inspections, failures, other windows and diffs break a run, and no non-reading is rewritten', () => {
  const state = inventory(3)
  for (const boundary of [
    tool(state.replace('Almacén', 'Almacén 2')),
    tool(state + '\nCoincidencias por búsqueda: Unidades. 10 de 400 elementos visibles en este extracto.'),
    tool(state.replace('Interfaz:', 'Cambios desde la última lectura:')),
    tool('Error al leer la ventana'),
    { ...tool(state), meta: { outcome: 'blocked' } },
    { ...tool(state), meta: { effect: 'sent' } },
    { ...tool(state), meta: { next: 'observe', effect: 'unknown' } },
  ]) {
    const mixed = [tool(state), boundary, tool(state)]
    assert.equal(lighter(mixed), mixed)
  }
  const other: ChatMessage[] = [
    { role: 'user', content: state },
    { role: 'assistant', content: '¿Quieres conservar los cambios?', reasoning: '…' },
    { ...tool(state, 'click', 'mac_click'), meta: { effect: 'sent', outcome: 'unverified' } },
    tool(state, 'actions', 'mac_actions'),
    tool(state, 'snapshot', 'browser_snapshot'),
  ]
  const metadata = { page: 'https://example.test/list', effect: 'none', searchUrls: ['https://example.test/result'] }
  const sent = lighter([{ ...tool(state), meta: metadata }, ...other, tool(state)])
  assert.match(sent[0]!.content, /filas AX/)
  assert.equal(sent[0]!.meta, metadata)
  for (const [index, original] of other.entries()) assert.equal(sent[index + 1], original)
})

test('provider history only references a paired result inside the chosen window and leaves the stored transcript intact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-ax-history-'))
  const app = new App({ dataDir: dir })
  try {
    const main = app.agents.create({ template: 'main', provider: 'local', model: 'fixture' })
    const room = createConversation(app.db, main.id, 'chat', '', true, { bank: 0, tainted: false, deferPublish: true })
    const human = 'Revisa el inventario sin realizar cambios.'
    app.conversations.add(room.id, { role: 'user', source: 'mac', content: human })
    function read(id: string, content: string, orphan = false) {
      if (!orphan) app.conversations.add(room.id, { role: 'assistant', content: '', toolCalls: [{ name: 'mac_ui', id, arguments: '{}' }], source: 'agent' })
      return app.conversations.add(room.id, { role: 'tool', toolName: 'mac_ui', toolCallId: id, content, source: 'tool' })
    }
    const first = read('first', inventory(1))
    const last = read('second', inventory(2))
    read('orphan', inventory(3), true)
    // For a model that reads little: with a larger budget it waits until there is more to take out (contexto-ligero.test.ts).
    const given = (until?: number) => app.conversations.providerHistory(room, false, until, undefined, 'work', undefined, 3_000)
    const sent = await given()
    assert.equal(sent[0]!.content, human)
    assert.equal(sent.length, 5)
    assert.equal(sent.at(-1)!.content, last.content)
    assert.match(sent[2]!.content, /filas AX/)
    assert.equal((await given(first.seq)).at(-1)!.content, first.content)
    assert.equal(app.conversations.message(first.id)!.content, inventory(1))
  } finally {
    await app.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
