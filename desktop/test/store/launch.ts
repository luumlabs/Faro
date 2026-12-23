// Imported only by the signed, disposable test bundle. Observe two real launches
// using the same test container, without covering windows or taking shortcuts.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, BrowserWindow, dialog, globalShortcut, safeStorage } from 'electron'

const { FARO_CHECK_ID: run, FARO_CHECK_PHASE: phase } = process.env
assert.ok(process.mas && app.isPackaged && run && /^[a-f0-9]{32}$/.test(run))
const container = app.getPath('appData')
assert.ok(container.includes('/Library/Containers/com.luumlabs.faro.sandboxcheck/Data/'))
const root = join(container, 'faro-mas-' + run)
const profile = join(root, 'Faro sandboxcheck')
const sealed = join(root, 'sealed')
const log = (line: string) => console.log('Faro MAS · ' + phase + ' · ' + line)
const fail = (error: unknown) => {
  console.error(error)
  app.exit(1)
}
process.on('unhandledRejection', fail)
process.on('uncaughtException', fail)

function verifyQuit(count: number) {
  const history = readFileSync(join(profile, 'logs/quit.log'), 'utf8')
  assert.equal(history.split('will-quit').length - 1, count)
  assert.doesNotMatch(history, /forced exit|stop failed|watchdog unavailable/)
  assert.ok(!existsSync(join(profile, 'server.pid')))
  assert.ok(!existsSync(join(profile, 'stay-running')))
  assert.ok(!existsSync(join(profile, 'login-item-default')))
}

async function check() {
  await app.whenReady()
  assert.equal(app.getPath('userData'), profile)
  assert.equal(app.getName(), 'Faro sandboxcheck')
  const main = () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/ui/index.html'))
  for (let i = 0; i < 200; i++) {
    const win = main()
    if (win && !win.webContents.isLoading() && await win.webContents.executeJavaScript(
      '!!document.querySelector("button.wl-go")?.getBoundingClientRect().height')) break
    await sleep(100)
  }
  const win = main()
  assert.ok(win, 'Main window did not open')
  assert.ok(await win.webContents.executeJavaScript(`(async () => {
    const entry = document.querySelector('button.writing-entry')
    if (!entry || !['ready', 'unavailable'].includes(await window.faroDesktop.writing(null))) return false
    entry.click()
    await new Promise(resolve => setTimeout(resolve, 120))
    const pad = document.querySelector('dialog.writing-pad[open]')
    const area = pad?.querySelector('textarea')
    if (!area) return false
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, 'Proofread\\nSend draft')
    area.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 30))
    pad.querySelector('.writing-row button').click()
    await new Promise(resolve => setTimeout(resolve, 30))
    if (pad.querySelectorAll('input[type=checkbox]').length !== 2) return false
    const pause = () => new Promise(resolve => setTimeout(resolve, 50))
    pad.querySelector('.pad-sessions button').click()
    await pause()
    if (pad.querySelector('textarea').value) return false
    pad.querySelectorAll('.pad-tabs button')[2].click()
    await pause()
    const rows = pad.querySelectorAll('input[type=checkbox]')
    if (rows.length !== 2) return false
    rows[1].click()
    await pause()
    const select = pad.querySelector('select')
    select.value = '1'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await pause()
    if (!pad.querySelectorAll('input[type=checkbox]')[1]?.checked) return false
    pad.querySelectorAll('.pad-tabs button')[1].click()
    await pause()
    const search = pad.querySelector('.writing-row .link')
    if (search) { search.click(); await pause() }
    const request = pad.querySelector('#writing-request')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(request, 'Proofread')
    request.dispatchEvent(new Event('input', { bubbles: true }))
    await pause()
    pad.querySelector('form button').click()
    await pause()
    if (!pad.querySelector('.writing-answer')?.textContent.includes('Proofread')) return false
    pad.querySelector('header button').click()
    await new Promise(resolve => setTimeout(resolve, 30))
    pad.querySelector('[role=alert] button:last-child').click()
    await new Promise(resolve => setTimeout(resolve, 30))
    if (document.querySelector('dialog.writing-pad')) return false
    entry.click()
    await pause()
    const clean = document.querySelector('dialog.writing-pad')
    if (clean.querySelector('textarea').value || clean.querySelectorAll('option').length !== 1) return false
    clean.querySelector('header button').click()
    await pause()
    return !document.querySelector('dialog.writing-pad')
  })()`), 'Account-free writing unavailable')
  log('account-free writing and local checklist')

  assert.ok(await win.webContents.executeJavaScript(`(async () => {
    const b = window.faroDesktop
    const c = await b?.connection()
    if (!document.querySelector('.wl-title')?.textContent || !c?.token || b.updates ||
        b.macAccess || b.protectedSetup || b.openPrivacyPane || b.repairPrivacyPane ||
        b.getLoginItem || b.setLoginItem || b.claudeLogin ||
        new URL(c.baseUrl).port !== '47822') return false
    const r = await fetch(c.baseUrl + '/api/state', { headers: { Authorization: 'Bearer ' + c.token } })
    return r.ok && (await r.json()).me?.kind === 'desktop'
  })()`), 'Main window lacks its authenticated connection')
  const quickReady = async () => {
    const quick = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#quick'))
    return quick && !quick.webContents.isLoading() && await quick.webContents.executeJavaScript(
      '!!document.querySelector(".quick-panel .quick-field")?.getBoundingClientRect().height')
  }
  for (let i = 0; i < 100 && !await quickReady(); i++) await sleep(100)
  assert.ok(await quickReady(), 'Quick panel input did not render')
  assert.ok(existsSync(join(profile, 'faro.db')))
  assert.ok(!existsSync(join(profile, 'stay-running')))
  assert.ok(!existsSync(join(profile, 'login-item-default')))
  log('welcome, quick panel and signed-in desktop API')
  assert.ok(await safeStorage.isAsyncEncryptionAvailable(), 'Keychain unavailable')
  if (phase === 'first') {
    const marker = randomBytes(32).toString('hex')
    const encrypted = await safeStorage.encryptStringAsync(marker)
    assert.ok(!encrypted.includes(marker))
    writeFileSync(sealed, encrypted, { flag: 'wx', mode: 0o600 })
    writeFileSync(sealed + '.sha', createHash('sha256').update(marker).digest(), { flag: 'wx', mode: 0o600 })
    log('encrypted an isolated test value')
  } else {
    const { result } = await safeStorage.decryptStringAsync(readFileSync(sealed))
    assert.ok(createHash('sha256').update(result).digest().equals(readFileSync(sealed + '.sha')))
    log('recovered the encrypted test value')
  }
  app.quit()
}

if (phase === 'verify' || phase === 'cleanup') {
  if (phase === 'verify') verifyQuit(2)
  rmSync(root, { recursive: true })
  if (phase === 'verify') log('two clean exits')
  app.exit(0)
} else {
  assert.ok(phase === 'first' || phase === 'again')
  if (phase === 'first') {
    mkdirSync(root, { mode: 0o700 })
    mkdirSync(profile, { mode: 0o700 })
  } else verifyQuit(1)
  app.setPath('appData', root)
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.dock?.hide()
  if (app.dock) app.dock.show = async () => {}
  globalShortcut.register = () => false
  app.on('browser-window-created', (_, win) => { win.show = () => {} })
  dialog.showErrorBox = () => { throw new Error('Unexpected error dialog during launch') }
  dialog.showMessageBox = async () => { throw new Error('Unexpected confirmation during launch') }
  require('./main.cjs')
  void check().catch(fail)
}
