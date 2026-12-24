import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import * as handoffs from '../src/api/handoffs.ts'
import * as merging from '../src/api/messages-merge.ts'
import * as heldSends from '../src/api/held.ts'
import * as sendLimits from '../src/api/send-limit.ts'
import * as takes from '../src/components/take.ts'
import * as own from '../src/api/own.ts'
import * as overlay from '../src/api/state-overlay.ts'
import type { TaskProgress } from '../../shared/task-progress.ts'

/*
 * The progress of a task is read two ways: live (`run.started`, `task.progress`, `run.finished`) and from the copy the
 * conversation keeps, which is read when she opens it and when its title changes. The copy answers a request, the
 * events come over a socket, and the two are not ordered against each other: an answer that left before a newer event
 * and arrives after it must not take the line back, nor give a new run the steps of the last one.
 */

const noop = () => {}
function openStore(get = async () => ({}), batch = false) {
  const module = { exports: {} as Record<string, any> }
  const code = transformSync(readFileSync(new URL('../src/api/store.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'cjs' }).code
  const deps: Record<string, unknown> = {
    react: { useRef: (current: unknown) => ({ current }), useSyncExternalStore: () => undefined },
    './motion': { rafCoalesce: (f: any) => batch ? Object.assign(() => {}, { cancel: noop, flush: f }) : Object.assign(f, { cancel: noop, flush: noop }) },
    './messages-merge': merging,
    './held.ts': heldSends,
    './send-limit.ts': sendLimits,
    '../components/take.ts': takes,
    './drafts.ts': { releaseUnsent: noop, forgetConversationDrafts: noop },
    './notifications': { resetNotices: noop, handleNoticeEvent: noop, chatOnScreen: () => undefined },
    './asks': { resetAskSession: noop, onAskEvent: noop, isBackground: (id: string) => id === 'cnv_bg' },
    './browser-control': { applyControl: (c: any) => c, controlFrom: () => ({}) },
    './codes.ts': { applyCodeWait: (c: any) => c, codesFrom: () => ({}) },
    './own.ts': own,
    './state-overlay.ts': overlay,
    './handoffs.ts': handoffs,
    './platform': { haptic: noop },
    '../components/approval-model.ts': { plainDetails: (d: any) => d },
    '../../../shared/vault-chat.ts': { isVaultSecretText: () => false },
  }
  runInNewContext(code, { module, exports: module.exports, require: (name: string) => deps[name] ?? {}, crypto: { randomUUID: () => 'req_1' }, setTimeout, clearTimeout })
  let emit: (e: unknown) => void = noop
  module.exports.attachClient({ close: noop, onStatus: noop, on: (f: (e: unknown) => void) => (emit = f), connect: noop, get })
  return { store: module.exports, emit: (e: unknown) => emit(e) }
}

const at = (second: number) => `2026-11-22T10:00:${String(second).padStart(2, '0')}.000Z`
const progress = (step: string, second: number | undefined, over: Partial<TaskProgress> = {}) => ({ status: 'running', goal: 'Comparar vuelos', done: ['Buscó fechas'], pending: [], currentStep: step, steps: 2, round: 1, ...(second === undefined ? {} : { updatedAt: at(second) }), ...over })

test('a copy of the progress that left the Mac before a newer event does not take the line back', () => {
  const { store, emit } = openStore()
  try {
    emit({ type: 'run.started', conversationId: 'cnv_1', agentId: 'agt_1', taskProgress: progress('Paso 1', 1) })
    emit({ type: 'task.progress', conversationId: 'cnv_1', taskProgress: progress('Paso 2', 5) })
    emit({ type: 'run.finished', conversationId: 'cnv_1', taskProgress: progress('Terminado', 9, { status: 'done' }) })
    assert.equal(store.getState().taskProgress.cnv_1.currentStep, 'Terminado')
    // The conversation's answer was read before the last two events and lands now.
    store.setTaskProgress('cnv_1', progress('Paso 2', 5))
    assert.equal(store.getState().taskProgress.cnv_1.currentStep, 'Terminado', 'older: left as it is')
    store.setTaskProgress('cnv_1', progress('Terminado', 9, { status: 'done' }))
    assert.equal(store.getState().taskProgress.cnv_1.updatedAt, at(9), 'the same moment: nothing to replace')
  } finally {
    store.detachClient()
  }
})

test('a newer copy replaces an older line, and one that carries no time never replaces one', () => {
  const { store, emit } = openStore()
  try {
    emit({ type: 'task.progress', conversationId: 'cnv_1', taskProgress: progress('Paso 2', 5) })
    store.setTaskProgress('cnv_1', progress('Paso 3', 8, { status: 'done' }))
    assert.deepEqual([store.getState().taskProgress.cnv_1.currentStep, store.getState().taskProgress.cnv_1.status], ['Paso 3', 'done'], 'what the conversation has seen after the line she holds')
    store.setTaskProgress('cnv_1', progress('Sin hora', undefined))
    assert.equal(store.getState().taskProgress.cnv_1.currentStep, 'Paso 3', 'no time, no say')
    // With nothing on the line, the copy is the line, with or without a time (opening a conversation).
    store.setTaskProgress('cnv_2', progress('Sin hora', undefined))
    assert.equal(store.getState().taskProgress.cnv_2.currentStep, 'Sin hora')
  } finally {
    store.detachClient()
  }
})

test('while a run goes on the events are its progress: the last run\'s copy does not come back, and comes after it ends', () => {
  const { store, emit } = openStore()
  try {
    // A new run that has said nothing yet clears the line; the last run's copy reaches the page late.
    emit({ type: 'run.finished', conversationId: 'cnv_1', taskProgress: progress('Ayer', 3, { status: 'done' }) })
    emit({ type: 'run.started', conversationId: 'cnv_1', agentId: 'agt_1' })
    assert.equal(store.getState().taskProgress.cnv_1, undefined)
    store.setTaskProgress('cnv_1', progress('Ayer', 3, { status: 'done' }))
    assert.equal(store.getState().taskProgress.cnv_1, undefined, 'the new run has none of yesterday\'s steps')
    emit({ type: 'task.progress', conversationId: 'cnv_1', taskProgress: progress('Hoy', 20) })
    store.setTaskProgress('cnv_1', progress('Ayer', 3, { status: 'done' }))
    assert.equal(store.getState().taskProgress.cnv_1.currentStep, 'Hoy')
    emit({ type: 'run.finished', conversationId: 'cnv_1' })
    assert.equal(store.getState().taskProgress.cnv_1.status, 'done', 'the run that said something is settled')
    // (A run that ended with nothing to say is settled at the time of its event: the copy has to be newer than that.)
    store.setTaskProgress('cnv_1', progress('Cierre', undefined, { status: 'done', updatedAt: new Date(Date.now() + 60_000).toISOString() }))
    assert.equal(store.getState().taskProgress.cnv_1.currentStep, 'Cierre', 'once it ended, a newer copy of the conversation goes in')
  } finally {
    store.detachClient()
  }
})

test('reconnecting takes the progress of the run the base says, and closes it when that run ends', () => {
  const { store, emit } = openStore(() => new Promise(() => {}))
  try {
    const active = progress('En el navegador', 21)
    emit({ type: 'run.started', conversationId: 'cnv_1', agentId: 'agt_1', taskProgress: active })
    emit({ type: 'ready', running: ['cnv_1'], taskProgress: {} })
    assert.equal(store.getState().taskProgress.cnv_1, undefined, 'a run started while away does not inherit the steps of the one before')
    emit({ type: 'ready', running: ['cnv_1'], taskProgress: { cnv_1: active } })
    assert.equal(store.getState().taskProgress.cnv_1.currentStep, 'En el navegador')
    emit({ type: 'run.finished', conversationId: 'cnv_1', error: 'fixture error' })
    const closed = store.getState().taskProgress.cnv_1
    assert.equal(closed.status, 'failed')
    assert.equal(closed.currentStep, undefined)
    assert.equal(store.getState().running.cnv_1, undefined)
  } finally {
    store.detachClient()
  }
})

test('a conversation the page does not show (the vigía\'s own) has no line', () => {
  const { store, emit } = openStore()
  try {
    emit({ type: 'task.progress', conversationId: 'cnv_bg', taskProgress: progress('Oculto', 1) })
    emit({ type: 'run.started', conversationId: 'cnv_bg', agentId: 'agt_1', taskProgress: progress('Oculto', 2) })
    emit({ type: 'run.finished', conversationId: 'cnv_bg', taskProgress: progress('Oculto', 3, { status: 'done' }) })
    assert.deepEqual(Object.keys(store.getState().taskProgress), [])
    assert.deepEqual(Object.keys(store.getState().running), [])
  } finally {
    store.detachClient()
  }
})

function pendingRead() {
  let resolve!: (data: object) => void
  let reject!: (error: Error) => void
  const promise = new Promise<object>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

test('late settings reads cannot roll a confirmed mode back, even inside a state refresh', async () => {
  for (const snapshot of [false, true]) {
    const stale = pendingRead()
    const { store, emit } = openStore(() => stale.promise)
    try {
      const pending = snapshot ? store.refreshState() : emit({ type: 'settings.updated' })
      store.setState({ settings: { autonomy: 'auto' } })
      stale.resolve(snapshot ? { running: [], settings: { autonomy: 'ask' } } : { autonomy: 'ask' })
      await pending
      await Promise.resolve()
      assert.equal(store.getState().settings.autonomy, 'auto')
      if (snapshot) assert.equal(store.getState().ready, true)
    } finally {
      store.detachClient()
    }
  }
})

test('overlapping reads keep the newest successful settings and approval snapshot', async () => {
  const a = pendingRead(), b = pendingRead()
  const requests = [a.promise, b.promise]
  const { store } = openStore(() => requests.shift()!)
  try {
    const older = store.refreshState(), newer = store.refreshState()
    b.resolve({ running: [], settings: { autonomy: 'auto' }, approvals: [] })
    await newer
    a.resolve({ running: ['old'], settings: { autonomy: 'ask' }, approvals: [{ id: 'gone', tier: 2 }] })
    await older
    assert.equal(store.getState().settings.autonomy, 'auto')
    assert.equal(store.getState().approvals.length, 0)
    assert(!('old' in store.getState().running))
  } finally {
    store.detachClient()
  }
})

test('a deleted conversation releases its live answer and delivery records without disturbing another chat', () => {
  const { store, emit } = openStore()
  try {
    store.setState({ messages: { a: [{ id: 'm' }], b: [{ id: 'n' }] }, sent: { m: { at: 3 }, n: { at: 4 } } })
    for (const conversationId of ['a', 'b']) {
      emit({ type: 'run.started', conversationId, agentId: 'agent' })
      emit({ type: 'message.delta', conversationId, messageId: 'reply', kind: 'text', delta: 'borrador' })
    }
    emit({ type: 'conversation.updated', deleted: 'a' })
    const next = store.getState()
    for (const field of ['messages', 'drafts', 'runStarts', 'running', 'errors']) {
      assert(!('a' in next[field]), field)
      assert('b' in next[field], field)
    }
    assert.equal(next.sent.m, undefined)
    assert.equal(next.sent.n.at, 4)
  } finally {
    store.detachClient()
  }
})

test('the next connection never adopts a previous client’s in-flight messages, status or settings', async () => {
  const stale = pendingRead()
  const { store, emit } = openStore(() => stale.promise)
  const previous = store.loadMessages('c')
  emit({ type: 'message.created', message: { id: 'old', conversationId: 'c', seq: 1, role: 'assistant', content: 'old' } })
  emit({ type: 'settings.updated' })
  store.detachClient()
  store.attachClient({ close: noop, on: noop, onStatus: noop, connect: noop, get: async () => [] })
  try {
    await store.loadMessages('c')
    emit({ type: 'run.started', conversationId: 'c', agentId: 'old' })
    stale.resolve({ autonomy: 'ask' })
    await previous
    await Promise.resolve()
    assert.equal(store.getState().messages.c.length, 0)
    assert.equal(store.getState().running.c, undefined)
    assert.equal(store.getState().settings.autonomy, undefined)
  } finally {
    store.detachClient()
  }
})

test('one frame preserves interleaved drafts, retries and tool events without mutating earlier snapshots', () => {
  const { store, emit } = openStore(undefined, true)
  const part = (conversationId: string, messageId: string, kind: string, delta: string) =>
    emit({ type: 'message.delta', conversationId, messageId, kind, delta })
  try {
    for (const conversationId of ['a', 'b', 'c']) emit({ type: 'run.started', conversationId, agentId: 'agent' })
    part('a', 'reply', 'text', 'Uno')
    emit({ type: 'calendar.changed' })
    const previous = store.getState().drafts
    part('a', 'reply', 'text', ' dos')
    part('b', 'other', 'retry', 'Espera')
    part('a', 'reply', 'tool_call', 'web_fetch')
    part('b', 'again', 'retry', 'Segundo intento')
    part('a', 'reply', 'reasoning', 'Dato')
    assert.equal(store.getState().drafts.a.text, 'Uno')
    emit({ type: 'calendar.changed' })
    const next = store.getState().drafts
    assert.equal(next.a.text, 'Uno dos')
    assert.equal(next.a.reasoning, 'Dato')
    assert.equal(next.a.tools[0], 'web_fetch')
    assert.equal(next.b.retries, 2)
    assert.equal(next.b.note, 'Segundo intento')
    assert.equal(next.c, previous.c)
    assert.equal(previous.a.text, 'Uno')
    assert.equal(previous.a.tools.length, 0)
    part('b', 'again', 'text', 'Ya')
    emit({ type: 'run.finished', conversationId: 'a' })
    assert.equal(store.getState().drafts.a, undefined)
    assert.equal(store.getState().drafts.b.retries, undefined)
    assert.equal(store.getState().drafts.b.note, undefined)
  } finally {
    store.detachClient()
  }
})

test('how far its model has read is known while it reads, and once it writes only when it was', () => {
  const { store, emit } = openStore(undefined, true)
  const say = (kind: string, more: object) => {
    emit({ type: 'message.delta', conversationId: 'a', messageId: 'reply', kind, delta: '', ...more })
    emit({ type: 'calendar.changed' })
    const { read, readAt, reasoning } = store.getState().drafts.a
    return [read, typeof readAt, reasoning]
  }
  try {
    emit({ type: 'run.started', conversationId: 'a', agentId: 'agent' })
    assert.deepEqual(say('retry', { delta: 'Espera' }), [undefined, 'undefined', ''])
    assert.deepEqual(say('reading', { read: 0.4 }), [0.4, 'number', ''])
    assert.deepEqual(say('reading', { read: 0.8 }), [0.8, 'number', ''])
    assert.deepEqual(say('reasoning', { delta: 'Veamos' }), [undefined, 'number', 'Veamos'])
    assert.deepEqual(say('reading', { read: 1 }), [undefined, 'number', 'Veamos'])
  } finally {
    store.detachClient()
  }
})

test('a reload transfers a delivery receipt to the stored id and releases the temporary id', () => {
  const { store } = openStore()
  try {
    const local = { id: 'local:temp', requestId: 'req-a', content: 'ok', role: 'user' }
    store.setState({ messages: { c: [local] }, sent: { [local.id]: { at: 2, midTurn: true } } })
    store.setState({ messages: { c: [{ ...local, id: 'saved' }] } })
    const current = store.getState().sent
    assert.equal(current.saved.key, local.id)
    assert.equal(current.saved.midTurn, true)
    assert.equal(current[local.id], undefined)
  } finally {
    store.detachClient()
  }
})

test('a snapshot in transit never revives a deleted session or undoes what changed in the agent', async () => {
  const stale = pendingRead()
  const { store, emit } = openStore(() => stale.promise)
  try {
    const pending = store.refreshState()
    emit({ type: 'agent.updated', agent: { id: 'main', role: 'main', model: 'new' } })
    emit({ type: 'agent.deleted', id: 'old' })
    emit({ type: 'conversation.updated', deleted: 'removed' })
    stale.resolve({ running: ['removed', 'open'], runningAgents: { removed: 'old', open: 'other' },
      taskProgress: { removed: progress('Anterior', 5) },
      agents: [{ id: 'old' }, { id: 'main', role: 'main', model: 'old' }, { id: 'other' }] })
    await pending
    const state = store.getState()
    assert.equal(state.agents[0].model, 'new')
    assert.deepEqual(Array.from(state.agents, (a: any) => a.id), ['main', 'other'])
    for (const field of ['running', 'taskProgress', 'runStarts']) assert(!('removed' in state[field]), field)
    assert.equal(state.running.open, 'other')
  } finally { store.detachClient() }
})

test('a disconnected server cannot send provider accounts to the next connection', async () => {
  const stale = pendingRead()
  const { store, emit } = openStore(() => stale.promise)
  emit({ type: 'providers.updated' })
  store.detachClient()
  store.attachClient({ close: noop, on: noop, onStatus: noop, connect: noop })
  try {
    stale.resolve([{ id: 'old' }])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(store.getState().providers.length, 0)
  } finally { store.detachClient() }
})

test('a burst during a read triggers one final fetch per resource and preserves individual events', async () => {
  const first = pendingRead(), second = pendingRead()
  const paths: string[] = []
  const { store, emit } = openStore((path?: string) => {
    paths.push(path!)
    return path === '/api/settings' ? first.promise : second.promise
  })
  try {
    for (let i = 0; i < 24; i++) {
      emit({ type: 'memory.updated' })
      emit({ type: 'providers.updated' })
    }
    assert.equal(paths.length, 2)
    first.resolve({ autonomy: 'ask' })
    second.resolve([{ id: 'changed' }])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(paths.length, 4)
    assert.equal(store.getState().providers[0].id, 'changed')
    assert.equal(store.getState().settings.autonomy, 'ask')
    assert.equal(store.getState().versions.memory, 24)
  } finally { store.detachClient() }
})

test('a failed provider read cannot swallow a later update or allow an old snapshot to replace it', async () => {
  const old = pendingRead(), first = pendingRead()
  const reads = [old.promise, first.promise, Promise.resolve([{ id: 'new' }])]
  const { store, emit } = openStore(() => reads.shift()!)
  try {
    const initial = store.refreshState()
    emit({ type: 'providers.updated' })
    const next = store.refreshProviders()
    first.reject(Error('offline'))
    await next
    old.resolve({ running: [], providers: [{ id: 'old' }] })
    await initial
    assert.equal(store.getState().providers[0].id, 'new')
    assert.equal(reads.length, 0)
  } finally { store.detachClient() }
})

test('a write after a queued settings notice retires both older requests', async () => {
  const stale = pendingRead()
  let calls = 0
  const { store, emit } = openStore(() => { calls++; return stale.promise })
  try {
    emit({ type: 'task.updated' })
    const queued = store.refreshSettings()
    store.setState({ settings: { autonomy: 'auto' } })
    stale.resolve({ autonomy: 'ask' })
    await queued
    assert.equal(store.getState().settings.autonomy, 'auto')
    assert.equal(calls, 1)
  } finally { store.detachClient() }
})
