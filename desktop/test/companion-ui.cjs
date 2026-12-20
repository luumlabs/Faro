// Run with Electron after building desktop and ui. A disposable profile, a loopback fixture and an
// offscreen renderer exercise the shipped preload and React panel without a Mac driver, mic or model.
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron')
const { join } = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { createServer } = require('node:http')
const { WebSocketServer } = require('ws')
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')

const root = join(__dirname, '../..')
const profile = mkdtempSync(join(tmpdir(), 'faro-panel-test-'))
app.setPath('userData', profile)
app.dock?.hide()
app.commandLine.appendSwitch('lang', 'en-US')
const id = 'cmp_demo'
const agentId = 'agent_test'
const state = { settings: { lang: 'en', locale: 'en-US' }, agents: [{ id: agentId, role: 'main', name: 'Faro' }], running: [], approvals: [], providers: [], asks: [] }
const base = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type' })
  res.end(JSON.stringify(req.url === '/api/state' ? state : []))
})
const sockets = new WebSocketServer({ server: base })
let ws
const emit = event => ws.send(JSON.stringify(event))
sockets.on('connection', socket => {
  ws = socket
  socket.on('message', raw => {
    if (JSON.parse(raw).type === 'auth') emit({ type: 'ready', running: [] })
  })
})

async function run() {
  await new Promise(resolve => base.listen(0, '127.0.0.1', resolve))
  const serverUrl = 'http://127.0.0.1:' + base.address().port
  const sends = [], marks = []
  let stops = 0
  ipcMain.on('faro:bootstrap', e => { e.returnValue = { serverUrl, token: 'fixture', locale: 'en-US' } })
  ipcMain.handle('faro:companion', (_e, name, data) => {
    if (name === 'start') return id
    if (name === 'access') return { accessibility: true, screenRecording: true }
    if (name === 'resize') pane.setSize(516, Math.ceil(data))
    if (name === 'send') sends.push(data)
    if (name === 'point') { marks.push(data); return true }
    if (name === 'stop') {
      stops++
      wc.send('faro:companion', 'stopping')
      wc.send('faro:companion', 'stopped')
    }
  })
  nativeTheme.themeSource = 'light'
  const pane = new BrowserWindow({
    show: false, width: 516, height: 138, frame: false,
    webPreferences: {
      offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true,
      nodeIntegration: false, preload: join(root, 'desktop/dist/preload.cjs'),
    },
  })
  const wc = pane.webContents
  const js = code => wc.executeJavaScript(code)
  const until = async check => {
    for (let i = 0; i < 150; i++) {
      if (await check()) return
      await wait(25)
    }
    throw new Error('Panel did not reach expected state: ' + await js('document.body.innerText.slice(0, 300)'))
  }
  const ask = async text => {
    const expected = sends.length + 1
    await js(`{
      const el = document.querySelector('input')
      el.value = ${JSON.stringify(text)}
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.form.requestSubmit()
    }`)
    await until(() => sends.length === expected)
  }
  const message = (role, seq, content) => emit({ type: 'message.created', message: {
    role, seq, content, id: 'm' + seq, conversationId: id, agentId, createdAt: new Date().toISOString(),
    source: role === 'user' ? 'mac' : 'agent', reasoning: '', hidden: false,
    ...(role === 'user' ? { requestId: sends.at(-1).requestId } : {}),
  } })
  await pane.loadFile(join(root, 'ui/dist/index.html'), { hash: 'companion' })
  await until(() => js('!!document.querySelector(".os-mic:enabled")'))
  await ask('Where can I change the chart type?')
  assert.equal(sends[0].companion, 'guide')
  const run = { conversationId: id, agentId, runId: 'run_1' }
  emit({ type: 'run.started', ...run })
  message('user', 1, sends[0].text)
  const point = { type: 'companion.point', ...run, x: 120, y: 220, kind: 'circle', label: 'Chart type' }
  emit({ ...point, conversationId: 'cmp_other' })
  emit(point)
  message('assistant', 2, 'Choose **Chart type** in the right sidebar.')
  emit({ type: 'run.finished', ...run })
  await until(() => js('document.querySelector(".os-answer")?.innerText.includes("Chart type")'))
  assert.equal(marks.length, 1)
  nativeTheme.themeSource = 'dark'
  await js('document.querySelectorAll(".os-mode button")[1].click()')
  await ask('Make it a bar chart.')
  assert.equal(sends[1].companion, 'act')
  run.runId = 'run_2'
  emit({ type: 'run.started', ...run })
  message('user', 3, sends[1].text)
  await until(() => js('!!document.querySelector(".os-stop")'))
  await ask('Keep the legend on the right.')
  assert.equal(sends.length, 3)
  await js('document.querySelector(".os-stop").click()')
  await until(() => js('document.body.innerText.includes("Stopped")'))
  emit({ ...point, ...run })
  emit({ type: 'run.finished', ...run, stopped: true })
  await until(() => js('!document.querySelector(".os-stop")'))
  assert.equal(stops, 1)
  assert.equal(marks.length, 1)
  wc.send('faro:companion', 'toggle')
  await until(() => pane.getSize()[1] === 48)
  wc.send('faro:companion', 'toggle')
  await until(() => pane.getSize()[1] > 48)
  console.log('PASS: guide, mark, act, correction, stop, reject late mark, collapse and reopen')
  pane.destroy()
}

function finish(code) {
  for (const socket of sockets.clients) socket.terminate()
  base.close()
  rmSync(profile, { recursive: true, force: true })
  app.exit(code)
}
app.whenReady().then(run).then(() => finish(0), error => { console.error(error); finish(1) })
setTimeout(() => finish(2), 30000)
