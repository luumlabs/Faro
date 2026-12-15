import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './support/render.ts'

type Mode = 'auto' | 'ask'
const rig = {
  providers: [] as unknown[], listener: undefined as (() => void) | undefined,
  mode: 'auto' as Mode, calls: [] as unknown[], cancel: false, stale: false, changed: false,
}
;(globalThis as any).__modes = rig

async function act(platform: 'desktop' | 'mobile') {
  Object.assign(rig, { mode: 'auto', calls: [], cancel: false, stale: false, changed: false })
  ;(globalThis as any).window = { faroDesktop: {
    async setAutonomyStrong(mode: Mode) {
      rig.calls.push(['strong', mode])
      if (rig.cancel) throw new Error('cancel')
      return { autonomy: mode }
    },
  } }
  return load<{ setAutonomy: (mode: Mode) => Promise<void>; untilConnected: (id: string, signal: AbortSignal) => Promise<boolean> }>('src/ajustes/acts.ts', {
    'api/platform.ts': `
      const r = globalThis.__modes
      export const platform = '${platform}'
      export const FaroSecure = { sign: async ({message}) => {
        r.calls.push(['sign', message])
        if (r.cancel) throw new Error('cancel')
        if (r.stale) r.changed = true
        return { signature: 'proof' }
      } }
      export const biometricError = e => e
      export const autonomySigningMessage = (nonce, mode) => 'faro-autonomy:v1:' + nonce + ':' + mode
      export const ruleDeleteSigningMessage = () => ''
      export const openExternal = () => {}
    `,
    'api/store.ts': `
      const r = globalThis.__modes
      export const getState = () => ({ host: 'app', settings: { autonomy: r.mode, paused: true }, clientEpoch: Number(r.changed), providers: r.providers })
      export const setState = update => {
        const state = update(getState())
        if (!state.settings.paused) throw Error('other settings changed')
        r.mode = state.settings.autonomy
      }
      export const useStore = () => ({})
      export const onStateChange = cb => { r.listener = cb; return () => { r.listener = undefined } }
      export const refreshProviders = async () => {}
      const original = { post: async (path, body) => {
        r.calls.push([path, body])
        return body ? { autonomy: body.mode } : { nonce: 'once' }
      } }
      export const api = () => r.changed ? {} : original
    `,
  })
}

for (const host of ['desktop', 'mobile'] as const) {
  test('switching work mode on ' + host + ' commits only the authenticated answer and preserves other settings', async () => {
    const { setAutonomy } = await act(host)
    await setAutonomy('ask')
    assert.equal(rig.mode, 'ask')
    assert.deepEqual(rig.calls, [['/api/autonomy', { mode: 'ask' }]])
    rig.cancel = true
    await assert.rejects(setAutonomy('auto'), /cancel/)
    assert.equal(rig.mode, 'ask')
    rig.calls = []
    rig.cancel = false
    await setAutonomy('auto')
    assert.equal(rig.mode, 'auto')
    assert.deepEqual(rig.calls, host === 'desktop' ? [['strong', 'auto']] : [
      ['/api/rules/nonce', undefined], ['sign', 'faro-autonomy:v1:once:auto'],
      ['/api/autonomy', { mode: 'auto', nonce: 'once', signature: 'proof' }],
    ])
  })
}

test('a base change during the mobile prompt never applies the signature to the next base', async () => {
  const { setAutonomy } = await act('mobile')
  rig.mode = 'ask'
  rig.stale = true
  await setAutonomy('auto')
  assert.equal(rig.mode, 'ask')
  assert.deepEqual(rig.calls, [['/api/rules/nonce', undefined], ['sign', 'faro-autonomy:v1:once:auto']])
})

test('a provider wait only consumes a fresh provider list from its own connection and releases its listener', async () => {
  const { untilConnected } = await act('mobile')
  const account = { id: 'p', enabled: true, configured: true }
  rig.providers = [account]
  const ctl = new AbortController()
  try {
    const first = untilConnected('p', ctl.signal)
    rig.listener?.()
    assert(rig.listener, 'an unrelated state change must not complete a sign-in')
    rig.providers = [account]
    rig.listener()
    assert.equal(await first, true)
    assert.equal(typeof rig.listener, 'undefined')
    const next = untilConnected('p', ctl.signal)
    rig.changed = true
    rig.providers = [account]
    rig.listener?.()
    assert.equal(await next, false)
    assert.equal(rig.listener, undefined)
  } finally { ctl.abort() }
})
