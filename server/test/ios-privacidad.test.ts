import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/*
 * What the iPhone app declares to iOS and to App Store Connect: a share sheet that offers «Guardar imagen» needs the
 * photo-library purpose string (without it iOS ends the app), and the Go runtime inside TailscaleKit uses two
 * «required reason» APIs that the app's manifest and the framework's own must name (ITMS-91053).
 */

const root = join(import.meta.dirname, '..', '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')
const app = 'mobile/ios/App/App'

test('the app says why it adds pictures to Photos, in the plist and in both languages', () => {
  for (const p of [`${app}/Info.plist`, `${app}/es.lproj/InfoPlist.strings`, `${app}/en.lproj/InfoPlist.strings`]) {
    assert.match(read(p), /NSPhotoLibraryAddUsageDescription/, p)
  }
})

test('the camera and local network reasons name her base: the phone cannot know whether it is a Mac app or a Faro Server base', () => {
  const plist = read(`${app}/Info.plist`)
  assert.match(plist, /<key>NSCameraUsageDescription<\/key>\s*<string>Para escanear el código de tu base y para tomar las fotos que le mandas a Faro\.<\/string>/)
  assert.match(plist, /<key>NSLocalNetworkUsageDescription<\/key>\s*<string>Faro se conecta directamente con tu base en esta red para ir más rápido y en privado\.<\/string>/)
  const es = read(`${app}/es.lproj/InfoPlist.strings`)
  assert.ok(es.includes('"NSCameraUsageDescription" = "Para escanear el código de tu base y para tomar las fotos que le mandas a Faro.";'))
  assert.ok(es.includes('"NSLocalNetworkUsageDescription" = "Faro se conecta directamente con tu base en esta red para ir más rápido y en privado.";'))
  const en = read(`${app}/en.lproj/InfoPlist.strings`)
  assert.ok(en.includes('"NSCameraUsageDescription" = "To scan your base’s code and to take the photos you send to Faro.";'))
  assert.ok(en.includes('"NSLocalNetworkUsageDescription" = "Faro connects straight to your base on this network to be faster and private.";'))
  for (const text of [plist, es, en]) assert.doesNotMatch(text, /\bMac\b/)
})

test('the app and the TailscaleKit framework declare the boot clock and file timestamps, with their reasons', () => {
  for (const p of [`${app}/PrivacyInfo.xcprivacy`, 'native/ios/TailscaleKit.PrivacyInfo.xcprivacy']) {
    const s = read(p)
    assert.match(s, /NSPrivacyAccessedAPICategorySystemBootTime<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>\s*<string>35F9\.1/, p)
    assert.match(s, /NSPrivacyAccessedAPICategoryFileTimestamp<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>\s*<string>C617\.1/, p)
  }
  assert.match(read(`${app}/PrivacyInfo.xcprivacy`), /NSPrivacyAccessedAPICategoryUserDefaults/)
})

test('the framework build copies its manifest into every slice', () => {
  assert.match(read('native/ios/build-tailscalekit.sh'), /TailscaleKit\.PrivacyInfo\.xcprivacy" "\$d\/PrivacyInfo\.xcprivacy"/)
})
