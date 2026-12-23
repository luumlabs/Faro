import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

/*
 * What each device asks for before a sensitive approval, as the approval card, the notices and the errors name it:
 * Face ID or Touch ID as the iPhone or the iPad says it has (an iPhone SE and most iPads have Touch ID), Android's own
 * confirmation, the Mac's Touch ID or password; the Linux window and a browser send the person to a paired phone.
 * The real api/platform.ts, started as each host starts it, on an invented device.
 */

interface Exports {
  approvalProof(): string
  noticeProof(): string
  biometricError(e: unknown, host?: 'app' | 'server'): Error
  t(key: string, params?: Record<string, unknown>): string
}
interface Host {
  os: 'ios' | 'android' | 'web'
  plugins?: Record<string, unknown>
  window?: Record<string, unknown>
  userAgent?: string
  maxTouchPoints?: number
}

const out = await build({
  stdin: {
    contents: `export { approvalProof, noticeProof, biometricError } from './api/platform.ts'\nexport { t } from './i18n/index.ts'`,
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  logLevel: 'silent',
  define: { 'import.meta.env.DEV': 'false', 'import.meta.env': '{"DEV":false,"PROD":true}' },
  plugins: [
    {
      name: 'cap-mock',
      setup(b) {
        b.onResolve({ filter: /^@capacitor\/core$/ }, (args) => ({ path: args.path, namespace: 'cap-mock' }))
        b.onLoad({ filter: /.*/, namespace: 'cap-mock' }, () => ({
          loader: 'js',
          contents: `
            export const Capacitor = { isNativePlatform: () => globalThis.__host.os !== 'web', getPlatform: () => globalThis.__host.os, isPluginAvailable: () => false }
            export const registerPlugin = (name) => globalThis.__host.plugins[name] ?? {}
          `,
        }))
      },
    },
  ],
})

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Teléfono de prueba) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'

/** The page as `host` starts it, after the device has answered what it has. */
async function start(host: Host): Promise<Exports> {
  const items = new Map<string, string>()
  Object.assign(globalThis, {
    __host: { plugins: {}, ...host },
    window: { addEventListener() {}, removeEventListener() {}, ...host.window },
    document: { documentElement: {} },
    location: { search: '', pathname: '/', hash: '', href: 'capacitor://localhost/', origin: 'capacitor://localhost' },
    localStorage: { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) },
  })
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: host.userAgent ?? '', maxTouchPoints: host.maxTouchPoints ?? 0, language: 'es-ES', languages: ['es-ES'] }, configurable: true })
  const mod = { exports: {} as Exports }
  new Function('require', 'module', 'exports', out.outputFiles[0]!.text)(createRequire(import.meta.url), mod, mod.exports)
  await new Promise((done) => setImmediate(done))
  return mod.exports
}

const answers = (kind: string) => ({ FaroSecure: { biometry: async () => ({ kind }) } })

test('an iPad or an iPhone with Touch ID is asked for Touch ID: on its card, in its notices and in its errors', async () => {
  const ipad = await start({ os: 'ios', userAgent: IPAD, maxTouchPoints: 5, plugins: answers('touchID') })
  assert.equal(ipad.approvalProof(), 'Touch ID')
  assert.equal(ipad.noticeProof(), 'Touch ID')
  assert.equal(ipad.biometricError({ code: 'USER_CANCEL' }).message, 'Touch ID cancelado')
  assert.equal(ipad.biometricError({ code: 'AUTH_FAILED' }).message, 'Touch ID no te reconoció. Vuelve a intentarlo.')
  assert.equal(ipad.biometricError({ code: 'SIGN_FAILED' }).message, 'La llave de este iPad ya no es válida (cambió Touch ID). Vuelve a emparejarlo desde la Mac.')
  assert.equal(ipad.biometricError({ code: 'NO_KEY' }, 'app').message, 'Este iPad todavía no tiene llave de aprobación. Vuelve a emparejarlo desde la Mac.')
  // Paired with a Faro Server base (the store's host): it is paired again with the base, which has no Mac app.
  assert.equal(ipad.biometricError({ code: 'SIGN_FAILED' }, 'server').message, 'La llave de este iPad ya no es válida (cambió Touch ID). Vuelve a emparejarlo con tu base.')
  assert.equal(ipad.biometricError({ code: 'NO_KEY' }, 'server').message, 'Este iPad todavía no tiene llave de aprobación. Vuelve a emparejarlo con tu base.')
  assert.equal(ipad.biometricError({ code: 'USER_CANCEL' }, 'server').message, 'Touch ID cancelado')
  assert.equal(ipad.t('chat.llaveSinFaceId'), 'No se confirmó en este iPad, así que no guardé nada. Pega la llave otra vez.')
})

test('the iPad app on a Vision Pro is asked for Optic ID', async () => {
  const vision = await start({ os: 'ios', userAgent: IPAD, maxTouchPoints: 5, plugins: answers('opticID') })
  assert.equal(vision.approvalProof(), 'Optic ID')
  assert.equal(vision.biometricError({ code: 'USER_CANCEL' }).message, 'Optic ID cancelado')
})

test('an iPhone with Face ID, and an app too old to say, keep Face ID', async () => {
  const iphone = await start({ os: 'ios', userAgent: IPHONE, plugins: answers('faceID') })
  assert.equal(iphone.approvalProof(), 'Face ID')
  assert.equal(iphone.biometricError({ code: 'USER_CANCEL' }).message, 'Face ID cancelado')
  const older = await start({ os: 'ios', userAgent: IPHONE, plugins: { FaroSecure: { biometry: async () => { throw Object.assign(new Error('not implemented'), { code: 'UNIMPLEMENTED' }) } } } })
  assert.equal(older.approvalProof(), 'Face ID')
  const oldest = await start({ os: 'ios', userAgent: IPHONE, plugins: { FaroSecure: {} } })
  assert.equal(oldest.noticeProof(), 'Face ID')
})

test('Android names its own confirmation, never Face ID, and is not asked for a biometry it does not report', async () => {
  let asked = false
  const android = await start({ os: 'android', userAgent: ANDROID, plugins: { FaroSecure: { biometry: async () => { asked = true; return { kind: 'faceID' } } } } })
  assert.equal(android.approvalProof(), 'Confirmación del dispositivo')
  assert.equal(android.noticeProof(), 'confirmación del dispositivo')
  assert.equal(android.biometricError({ code: 'USER_CANCEL' }).message, 'Confirmación cancelada.')
  assert.equal(android.t('chat.cuentaSinFaceId'), 'No se confirmó en este Android, así que no guardé nada. Escribe la contraseña otra vez.')
  assert.equal(asked, false)
})

test('the Mac names Touch ID or its password; the Linux window and a browser send the person to a paired phone', async () => {
  const said = async (window?: Record<string, unknown>) => {
    const host = await start({ os: 'web', window })
    return [host.approvalProof(), host.noticeProof()]
  }
  assert.deepEqual(await said({ faroDesktop: { strongProof: 'touchid' } }), ['Touch ID', 'Touch ID'])
  assert.deepEqual(await said({ faroDesktop: { strongProof: 'password' } }), ['Tu contraseña', 'la contraseña de tu Mac'])
  assert.deepEqual(await said({ faroLinux: { baseUrl: 'http://127.0.0.1:1', token: 'inventado' } }), ['En un móvil vinculado', ''])
  assert.deepEqual(await said(), ['En un móvil vinculado', ''])
})
