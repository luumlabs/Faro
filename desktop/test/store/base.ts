// Run only from scripts/test-store-mac.sh, inside its signed, throwaway MAS bundle.
// Use the shipping child process, proof protocol, preload, UI and SQLite store.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { testAttachment } from './attachment.ts'
import { testMobile } from './mobile.ts'
import { ServerProcess, systemLocale } from '../../src/server'
import { paths } from '../../src/paths'
import { permissionFrom, type MacSettings } from '../../src/notifications-core'

const model = process.env.FARO_MAS_MODEL
const bundle = 'com.luumlabs.faro.sandboxcheck'
const data = app.getPath('appData')
assert.equal(process.mas, true, 'Expected the MAS build of Electron')
assert.equal(app.isPackaged, true)
assert.ok(data.includes('/Library/Containers/' + bundle + '/Data/'), 'Expected the dedicated App Sandbox container')
const root = mkdtempSync(join(data, 'faro-qa-'))
app.setPath('userData', root)
app.setPath('sessionData', root)
app.dock?.hide()
app.on('window-all-closed', () => {})

// Test credentials must never reach a real Keychain or a real account.
const vault = new Map<string, string>()
const secrets = {
  get: async (key: string) => vault.get(key),
  set: async (key: string, value: string) => { vault.set(key, value) },
  delete: async (key: string) => { vault.delete(key) },
}
const stage = (name: string) => console.log('Faro MAS · ' + name)

// A loopback endpoint with no API key. Use a private ephemeral port, never
// impersonate a real model server on a port the installed Faro might use.
async function localFixture() {
  const model = 'faro-sandbox-test'
  const marker = 'QA-' + randomBytes(16).toString('hex')
  const endpoint = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: model, object: 'model' }] }))
      return
    }
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') {
      res.writeHead(404).end()
      return
    }
    let text = ''
    for await (const chunk of req) text += chunk
    const probe = process.env.FARO_CHECK_MESSAGE
    const content = text.includes('19 × 23') ? '437'
      : probe && text.includes(probe) ? 'Faro QA reply'
      : text.includes(marker) ? 'Faro QA document' : '{}'
    const frame = JSON.stringify({ model, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + frame + '\n\ndata: [DONE]\n\n')
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  const address = endpoint.address()
  assert.ok(address && typeof address === 'object')
  return { model, marker, baseUrl: 'http://127.0.0.1:' + address.port + '/v1', close() {
    endpoint.close()
    endpoint.closeAllConnections()
  } }
}

async function run() {
  await app.whenReady()
  // Check both processes against a known file in this test's private
  // staging directory. Missing files and missing runtimes must fail.
  const outside = join(process.resourcesPath, '../../..', 'outside.txt')
  assert.throws(() => readFileSync(outside), { code: 'EPERM' })
  const result = execFileSync(join(process.resourcesPath, 'node/bin/node'), ['-e', `
    try { require('node:fs').readFileSync(process.argv[1]) }
    catch (error) { console.log(error.code) }
  `, outside], { encoding: 'utf8', env: {}, timeout: 8_000 })
  assert.equal(result.trim(), 'EPERM')
  stage('sandbox denied the test file to Electron and the child runtime')
  const server = new ServerProcess(secrets)
  assert.notEqual(server.port, 47820, 'Never share the installed base port')
  const fixture = model ? undefined : await localFixture()
  const configureFixture = async (id: string) => {
    assert.ok(fixture)
    await server.call('PUT', '/api/providers/local', { baseUrl: fixture.baseUrl, enabled: true }, true)
    await server.call('PATCH', '/api/agents/' + id, { provider: 'local', model: fixture.model })
  }
  let room: string
  const label = 'Aula · Sandbox'
  const answered = async (base: ServerProcess) => {
    const messages = await base.call('GET', room + '/messages')
    return messages.some((m: { role: string; content: string }) => m.role === 'assistant' && m.content.trim() === '437')
  }
  try {
    await server.start()
    const state = await server.call('GET', '/api/state')
    assert.equal(state.me.kind, 'desktop')
    const groups: { group: string; enabled: boolean }[] = await server.call('GET', '/api/capabilities')
    const offered = new Set(groups.filter(g => g.enabled).map(g => g.group))
    for (const group of ['browser', 'web', 'apps', 'payments', 'plugins']) assert.ok(offered.has(group), group)
    for (const group of ['mac', 'files', 'shell', 'mail', 'contacts', 'notes', 'shortcuts', 'messages']) {
      assert.ok(!groups.some(g => g.group === group), group)
    }
    assert.equal((await server.call('GET', '/api/mac/access')).available, false)
    stage('advertised sandbox capabilities without host controls')
    assert.ok(existsSync(join(root, 'faro.db')))
    const main = state.agents.find((agent: { role: string }) => agent.role === 'main')
    if (process.env.FARO_CHECK_CONTROL) {
      await configureFixture(main.id)
      await testMobile(server, main.id, root)
      return
    }
    const chat = await server.call('POST', '/api/agents/' + main.id + '/conversations', {})
    room = '/api/conversations/' + chat.id
    await server.call('PATCH', room, { title: label })
    stage('server, authenticated IPC, local network and SQLite')
    const window = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(__dirname, 'preload.cjs') },
    })
    const url = pathToFileURL(paths.ui()).href
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', event => event.preventDefault())
    const addon = require(paths.noticesAddon()) as { settings(): Promise<MacSettings> }
    const settings = await addon.settings()
    assert.equal(settings.bundleId, bundle)
    const status = permissionFrom(settings, { state: 'unknown' })
    assert.equal(status.source, 'macos')
    stage('read notification status without requesting access')
    ipcMain.handle('faro:notifyStatus', e => {
      if (e.sender !== window.webContents || e.senderFrame !== window.webContents.mainFrame || e.senderFrame.url !== url) throw new Error('Wrong frame')
      return status
    })
    const local = (e: IpcMainEvent | IpcMainInvokeEvent) => e.sender === window.webContents && e.senderFrame === window.webContents.mainFrame && e.senderFrame.url === url
    ipcMain.on('faro:bootstrap', e => {
      e.returnValue = local(e) ? { managedByStore: true, strongProof: 'password', locale: systemLocale() } : null
    })
    ipcMain.handle('faro:connection', async e => {
      if (!local(e)) throw new Error('Wrong frame')
      await server.whenUp()
      return { baseUrl: server.url, token: server.adminToken }
    })
    try {
      await window.loadURL(url)
      const ready = () => window.webContents.executeJavaScript(
        `Boolean(document.querySelector('.wl-title')?.textContent && document.querySelector('button.wl-go')?.getBoundingClientRect().height)`)
      for (let attempt = 0; attempt < 100 && !await ready(); attempt++) await sleep(150)
      assert.ok(await ready(), 'The welcome screen did not load from the packaged UI')
      assert.equal(await window.webContents.executeJavaScript('typeof window.faroDesktop.updates'), 'undefined')
      stage('isolated renderer, welcome screen and no direct update bridge')
      if (fixture) {
        await configureFixture(main.id)
        await testAttachment(window.webContents, server, root, fixture.marker)
        stage('offline privacy policy, local onboarding without host access, document preview, delivery and answer in chat')
      }
    } finally {
      ipcMain.removeAllListeners('faro:bootstrap')
      ipcMain.removeHandler('faro:connection')
      ipcMain.removeHandler('faro:notifyStatus')
      window.destroy()
    }
    // Optional live round trip through the base's normal model selector on
    // loopback port 8000. The runner never receives a token or private data.
    if (!fixture) {
      const picked = await server.call('POST', '/api/providers/local/select', { server: 'omlx', model })
      assert.equal(picked.provider, 'local')
      assert.equal(picked.model, model)
    }
    await server.call('POST', room + '/messages', { text: 'Sin usar herramientas, calcula 19 × 23. Contesta solo con los dígitos del resultado.' })
    for (let attempt = 0; attempt < (fixture ? 40 : 180) && !await answered(server); attempt++) await sleep(250)
    assert.ok(await answered(server), 'Missing expected model reply')
    assert.equal((await server.call('GET', '/api/state')).approvals.length, 0)
    stage((fixture ? 'test provider' : 'local model') + ' replied via the real chat API without a pending approval')
  } catch (error) {
    console.error(server.tail(6))
    throw error
  } finally {
    await server.stop()
    fixture?.close()
  }
  const second = new ServerProcess(secrets)
  try {
    await second.start()
    assert.notEqual(server.adminToken, second.adminToken)
    assert.equal((await second.call('GET', room)).title, label)
    assert.ok(await answered(second), 'Reply missing after restarting the base')
    await second.call('DELETE', room)
    stage('new credentials and persistent conversation after restart')
  } finally {
    await second.stop()
  }
}

run().finally(() => rmSync(root, { recursive: true, force: true })).then(() => {
  stage('passed')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
