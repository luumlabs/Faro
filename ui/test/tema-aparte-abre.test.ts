import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Base, loadApp, net, until } from './support/fake-base.ts'

const { store, FaroClient, showingConversation } = await loadApp({ mobile: true })
const S = () => store.getState()

async function connect(b: Base) {
  net.base = b
  const c = new FaroClient({ baseUrl: 'http://127.0.0.1:4100', token: 'tok' })
  store.attachClient(c, () => {})
  await until(() => S().ready && S().conn === 'online' && !S().syncing, 5000, 'ready')
  return c
}

/** The step of a turn there that took the topic to «Tareas» (cnv_tareas). */
const moved = { role: 'tool' as const, content: 'Abrí «Tareas» en su lista…', source: 'tool', toolCallId: 't1', toolName: 'conversation_apart', apart: { conversationId: 'cnv_tareas', agentId: 'agt_faro', title: 'Tareas' } }

test('a suggestion never switches chats by itself and disappears across devices after a decision', async () => {
  const b = new Base()
  const question = b.add('cnv_faro', { role: 'user', content: 'Mira el proyecto Aula' })
  await connect(b)
  store.takeRequest()
  await store.loadMessages('cnv_faro')
  const hide = showingConversation('agt_faro', 'cnv_faro')
  const offer = { id: 'topic_test', suggested: 'new', title: 'Estadísticas de Aula', turns: 1 }
  const latest = () => S().messages.cnv_faro?.find((m: any) => m.id === question.id)
  b.update('cnv_faro', question.id, { sessionOffer: offer } as any)
  await until(() => latest()?.sessionOffer?.id === offer.id)
  assert.equal(store.takeRequest(), undefined)
  b.update('cnv_faro', question.id, { sessionOffer: undefined } as any)
  await until(() => !latest()?.sessionOffer)
  assert.equal(store.takeRequest(), undefined)
  // An event replayed by an older Mac still gets its link, never an automatic jump.
  b.add('cnv_faro', { ...moved, id: 'msg_legacy' })
  await until(() => S().messages.cnv_faro?.some((m: any) => m.id === 'msg_legacy'))
  assert.equal(store.takeRequest(), undefined)
  hide()
})
