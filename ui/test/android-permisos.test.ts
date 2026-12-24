import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/*
 * Dictation on Android asks for the microphone through Capacitor's WebView (BridgeWebChromeClient), which only grants
 * it if Android gives it every permission it asks for that capture. A permission the app does not declare in its
 * manifest always comes back denied: each one Capacitor asks for has to be declared.
 */

const require = createRequire(import.meta.url)
const manifest = readFileSync(new URL('../../mobile/android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8')
const capacitor = join(dirname(require.resolve('@capacitor/android/package.json')), 'capacitor/src/main/java/com/getcapacitor/BridgeWebChromeClient.java')
const client = readFileSync(capacitor, 'utf8')

const declared = new Set([...manifest.matchAll(/<uses-permission\s+android:name="android\.permission\.([A-Z_]+)"/g)].map((m) => m[1]!))

/** The permissions Capacitor asks Android for when a page captures audio or video (onPermissionRequest). */
function asked(resource: string): string[] {
  const at = client.indexOf(`"android.webkit.resource.${resource}"`)
  assert.ok(at > 0, `Capacitor still asks for ${resource}`)
  const block = client.slice(at, client.indexOf('}', at))
  return [...block.matchAll(/Manifest\.permission\.([A-Z_]+)/g)].map((m) => m[1]!)
}

test('every permission Capacitor asks for the microphone and the camera is declared, so dictation and the QR camera are not refused', () => {
  const audio = asked('AUDIO_CAPTURE')
  const video = asked('VIDEO_CAPTURE')
  // What is read is Capacitor's request itself: at least the permission each capture is named after.
  assert.ok(audio.includes('RECORD_AUDIO') && video.includes('CAMERA'), [...audio, ...video].join(', '))
  for (const permission of [...audio, ...video]) assert.ok(declared.has(permission), `${permission} is declared in AndroidManifest.xml`)
})
