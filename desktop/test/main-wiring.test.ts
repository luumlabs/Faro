import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

/*
 * main.ts needs Electron and no test loads it, so what stands between the page and the main process is checked in its
 * text: every IPC door asks who is calling before it acts, the windows keep their sandbox, and a window never leaves
 * Faro's own page. trustedSender itself is tested (launch-guard.test.ts); this is that it is used. Removing a sender
 * check, setting `sandbox: false` or widening a permission handler turns this red.
 */

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')

/** The code lines of an IPC door's body (comments left out), from the line after its header up to the next door. */
function doors() {
  const found: { channel: string; code: string[] }[] = []
  const re = /ipcMain\.(?:handle|on|once)\('([^']+)'[^\n]*\n/g
  const heads = [...main.matchAll(re)]
  heads.forEach((m, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index! : main.length
    const code = main
      .slice(m.index! + m[0].length, end)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('//'))
    found.push({ channel: m[1], code })
  })
  return found
}

test('every IPC door of main.ts asks who is calling in its first lines', () => {
  const all = doors()
  assert.ok(all.length >= 30, `found ${all.length} doors`)
  for (const { channel, code } of all) {
    const first = code.slice(0, 3).join('\n')
    assert.match(first, /\b(isAppWindow|isQuickPanel|isFaroPage)\(e\)/, `${channel} acts before checking its sender`)
  }
})

test('the doors that change Faro or the Mac take only the main window, the page doors may also take the panel', () => {
  const mainWindowOnly = ['faro:decideStrong', 'faro:setAutonomyStrong', 'faro:deleteRulesStrong', 'faro:tailnetLogin', 'faro:tailnetLogout', 'faro:macAccess', 'faro:protectedSetup', 'faro:openPrivacyPane', 'faro:repairPrivacyPane', 'faro:confirm', 'faro:updates:check', 'faro:updates:install', 'faro:updates:rollback', 'faro:setLoginItem', 'faro:getLoginItem']
  const byChannel = new Map(doors().map((d) => [d.channel, d.code.slice(0, 3).join('\n')]))
  for (const channel of mainWindowOnly) {
    const first = byChannel.get(channel)
    assert.ok(first, channel)
    assert.match(first, /isAppWindow\(e\)/, channel)
    assert.doesNotMatch(first, /isQuickPanel|isFaroPage/, `${channel} must not open to the quick panel`)
  }
})

test('the windows keep their sandbox: context isolation on, no Node in the page, nothing that loosens the web', () => {
  const companion = readFileSync(new URL('../src/companion-window.ts', import.meta.url), 'utf8')
  const blocks = [...(main + companion).matchAll(/webPreferences: \{([^}]*)\}/g)].map((m) => m[1])
  const withPreload = blocks.filter((b) => /preload/.test(b))
  assert.equal(withPreload.length, 3, 'only main, quick and the screen panel have a bridge')
  for (const b of blocks.filter((b) => !/offscreen/.test(b))) {
    assert.match(b, /contextIsolation: true/)
    assert.match(b, /sandbox: true/)
    assert.match(b, /nodeIntegration: false/)
  }
  assert.doesNotMatch(main, /sandbox: false|nodeIntegration: true|contextIsolation: false|webSecurity: false|allowRunningInsecureContent|enableRemoteModule|nodeIntegrationInSubFrames|webviewTag: true/)
})

test('a window never leaves Faro\'s own page: windows and navigations are denied, links go out only through opensOutside', () => {
  const at = main.indexOf('function lockToUi(')
  const body = main.slice(at, main.indexOf('\n}\n', at))
  assert.match(body, /setWindowOpenHandler\(\(\{ url \}\) => \{\s*if \(opensOutside\(url\)\) void shell\.openExternal\(url\)\s*return \{ action: 'deny' \}/)
  assert.match(body, /will-navigate', \(e, url\) => \{\s*if \(allowed\(url\)\) return\s*e\.preventDefault\(\)/)
  assert.match(body, /will-redirect', \(e, url\) => \{\s*if \(!allowed\(url\)\) e\.preventDefault\(\)/)
  assert.match(main, /will-attach-webview', \(ev\) => ev\.preventDefault\(\)/)
  // Every window of Faro's own page is locked, and every shell.openExternal goes through the same filter.
  assert.equal((main.match(/lockToUi\(/g) ?? []).length, 4, 'its definition, the main window and both panels')
  const outside = main.split('\n').filter((l) => l.includes('shell.openExternal('))
  assert.equal(outside.length, 4, 'the two window handlers, the faro:openExternal door and the Tailscale sign-in link')
  for (const line of outside) assert.match(line, /opensOutside\(url\)/, line)
})

test('the windows may use the microphone and nothing else; the Tailscale sign-in is in her browser, not a window of Faro', () => {
  assert.match(main, /setPermissionRequestHandler\(\(_wc, permission, cb, details: any\) => cb\(permission === 'media' && \(details\?\.mediaTypes \?\? \['audio'\]\)\.every\(\(t: string\) => t === 'audio'\)\)\)/)
  assert.match(main, /setPermissionCheckHandler\(\(_wc, permission, _origin, details: any\) => permission === 'media' && \(!details\?\.mediaType \|\| details\.mediaType === 'audio'\)\)/)
  assert.doesNotMatch(main, /loginWin/)
})

test('a refusal records the executable Faro opened with, not whatever is at the path then', () => {
  assert.match(main, /const launchedExec = \(app\.isPackaged \? inodeOf\(process\.execPath\) : undefined\) \?\? null/)
  assert.match(main, /markRefused\(paths\.data\(\), r\.mismatches\.length, process\.pid, launchedExec\)/)
})

test('the window opens before the server starts, once the app\'s files are checked', () => {
  const launch = main.slice(main.indexOf('app.whenReady().then('))
  const at = (what: string) => {
    const found = launch.indexOf(what)
    assert.ok(found > 0, what)
    return found
  }
  assert.ok(at('filesIntact = true') < at('    showWindow()\n'))
  assert.ok(at('    showWindow()\n') < at('server.start()') && at('server.start()') < at('await ready'))
  assert.ok(at('server.onRestart(') < at('server.start()'), 'a restart while the rest of starting goes on is not missed')
})

test('a page of Faro gets the address and the token once the server is up, whenever it asked; nothing else gets them', async () => {
  const door = main.match(/ipcMain\.handle\('faro:connection', (async \(e\) => \{[\s\S]*?\n  \})\)/)![1]!
  const server = { url: 'http://127.0.0.1:47820', adminToken: 'of the start before', up: () => {}, whenUp: () => new Promise<void>((resolve) => (server.up = resolve)) }
  const ask = runInNewContext(transformSync(`(${door})`, { loader: 'ts' }).code, { server, isFaroPage: (e: { own: boolean }) => e.own }) as (e: { own: boolean }) => Promise<unknown>
  assert.equal(await ask({ own: false }), null)
  let given: unknown
  const asked = ask({ own: true }).then((c) => (given = c))
  await new Promise((r) => setImmediate(r))
  assert.equal(given, undefined, 'nothing while the port may be anybody\'s')
  server.adminToken = 'of this one'
  server.up()
  await asked
  assert.deepEqual({ ...(given as object) }, { baseUrl: 'http://127.0.0.1:47820', token: 'of this one' })
})

test('every helper main launches from the bundle asks whether the bundle is still the one Faro opened from (X3)', () => {
  const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
  assert.match(main, /watchPlaceForLaunches\(\(\) => place\.same\(\), \(\) => files\.changedNow\(\)\)/)
  // macctl in Ajustes › Estado: the status and the request for Screen Recording.
  const access = read('mac-access.ts')
  assert.equal((access.match(/paths\.macctl\(\)/g) ?? []).length, 2)
  assert.equal((access.match(/!placeIntact\(\)/g) ?? []).length, 2)
  // The protected-access setup: the administrator copy, macctl, and the validation app it opens.
  const setup = read('protected-setup.ts')
  assert.equal((setup.match(/placeIntact\(\)/g) ?? []).length, 3, 'one check before each of the three launches')
  const at = (needle: string) => setup.indexOf(needle)
  assert.ok(at('if (!placeIntact())') > 0 && at('if (!placeIntact())') < at('const stage = join('), 'before the administrator copy')
  assert.ok(setup.indexOf('placeIntact()', at('constructor()')) < at("spawn(paths.macctl()"), 'before macctl')
  assert.ok(setup.indexOf('placeIntact()', at("components(), 'Faro Validation.app'")) < at("spawn(join(fixture"), 'before the validation app')
})

test('Quick can stay on blur without stealing focus or coming back after an explicit dismissal', () => {
  const channels = new Map(doors().map(d => [d.channel, d.code.join('\n')]))
  assert.match(channels.get('faro:quickWorking')!, /if \(isQuickPanel\(e\) && typeof working === 'boolean'\) quickWorking = working/)
  assert.doesNotMatch(channels.get('faro:quickWorking')!, /\.(show|focus)\(|showQuick\(/)
  const quick = main.slice(main.indexOf('function createQuick('), main.indexOf('function showQuick('))
  assert.match(quick, /on\('blur', \(\) => \{\s*if \(!quickWorking && quickMicrophonePrompt !== q && !q.webContents.isDevToolsOpened\(\)\) q.hide\(\)/)
  assert.match(channels.get('faro:quickHide')!, /if \(isQuickPanel\(e\)\) quick\?\.hide\(\)/)
  assert.match(main, /function toggleQuick\(\) \{\s*if \(quick && !quick.isDestroyed\(\) && quick.isVisible\(\)\) quick.hide\(\)/)
})

test('voice focus belongs to visible Faro windows and only peers receive a payload-free cancellation', () => {
  const focus = doors().find(d => d.channel === 'faro:claimVoice')?.code.join('\n')
  assert.ok(focus)
  assert.match(focus, /if \(!isFaroPage\(e\) \|\| quitting \|\| !BrowserWindow\.fromWebContents\(e\.sender\)\?\.isVisible\(\)\) return false/)
  assert.match(focus, /if \(!isAppWindow\(e\)\) dictation\?\.close\(\)/)
  assert.match(focus, /e\.sender !== companion\.contents\) void companion\.command\('mute'\)/)
  assert.match(focus, /peer !== e\.sender && !peer\.isDestroyed\(\)\) peer\.send\('faro:voiceTaken'\)/)
})
