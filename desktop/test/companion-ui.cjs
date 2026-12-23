// Run with Electron after building desktop and ui: the panel as it ships (its page and its preload), offscreen, with a
// disposable profile, a base on this machine only, a made microphone and no Mac helper. Nothing is shown nor heard.
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron')
const { join } = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { createServer } = require('node:http')
const { WebSocketServer } = require('ws')
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')

// The same checks run against the signed app's page and preload before it is handed out.
const root = join(__dirname, '../..')
const resources = process.env.FARO_TEST_MAC_APP && join(process.env.FARO_TEST_MAC_APP, 'Contents/Resources')
const preload = resources ? join(resources, 'app.asar/dist/preload.cjs') : join(root, 'desktop/dist/preload.cjs')
const page = resources ? join(resources, 'ui/index.html') : join(root, 'ui/dist/index.html')
const profile = mkdtempSync(join(tmpdir(), 'faro-panel-test-'))
app.setPath('userData', profile)
app.dock?.hide()
app.commandLine.appendSwitch('lang', 'en-US')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

const chat = 'conv_demo', agentId = 'agent_test'
const HEAD = { x: 138, y: 6, w: 164, h: 72 }
const now = () => new Date().toISOString()
/** Two silent seconds that Chromium can play. */
const wav = Buffer.alloc(44 + 64_000)
wav.write('RIFF')
wav.writeUInt32LE(wav.length - 8, 4)
wav.write('WAVEfmt ', 8)
for (const [at, n] of [[16, 16], [24, 16_000], [28, 32_000], [40, 64_000]]) wav.writeUInt32LE(n, at)
for (const [at, n] of [[20, 1], [22, 1], [32, 2], [34, 16]]) wav.writeUInt16LE(n, at)
wav.write('data', 36)

// ── The base ──

const f = { state: undefined, token: 'fixture', messages: [], seq: 0, replies: [], answers: [], sockets: 0, commands: [], pcm: 0, voiced: 0, claims: 0, main: [] }
const base = createServer((req, res) => {
  let body = ''
  req.on('data', bytes => { body += bytes })
  req.on('end', () => {
    const head = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': '*' }
    const path = req.url.split('?')[0]
    if (req.method === 'OPTIONS') return res.writeHead(204, head).end()
    if (req.headers.authorization !== `Bearer ${f.token}`) return res.writeHead(401, head).end()
    if (path === '/api/voice/speak') {
      f.replies.push(JSON.parse(body))
      return res.writeHead(200, { ...head, 'content-type': 'audio/wav' }).end(wav)
    }
    if (req.method === 'POST') f.answers.push([path, body && JSON.parse(body)])
    res.writeHead(200, { ...head, 'content-type': 'application/json' })
    res.end(JSON.stringify(path === '/api/state' ? f.state : path === `/api/conversations/${chat}/messages` ? f.messages : req.method === 'POST' ? {} : []))
  })
})
let ws
new WebSocketServer({ server: base }).on('connection', socket => {
  ws = socket
  f.sockets++
  socket.on('close', () => { f.sockets-- })
  socket.on('message', raw => {
    const { type, token } = JSON.parse(raw)
    if (type !== 'auth') return
    if (token === f.token) emit({ type: 'ready', running: [] })
    else socket.close(4401, 'unknown')
  })
})
const emit = event => ws.send(JSON.stringify(event))
const message = (role, content, more = {}) => {
  const seq = ++f.seq, m = { id: 'm' + seq, seq, conversationId: chat, agentId, role, content, reasoning: '', source: role === 'user' ? 'mac' : 'agent', hidden: false, createdAt: now(), ...more }
  f.messages.push(m)
  if (f.sockets) emit({ type: 'message.created', message: m })
}

async function run() {
  await new Promise(done => base.listen(0, '127.0.0.1', done))
  const serverUrl = 'http://127.0.0.1:' + base.address().port
  ipcMain.handle('faro:claimVoice', (_e, ...data) => {
    assert.deepEqual(data, [], 'nothing of what is said goes with it')
    f.claims++
    return true
  })
  ipcMain.handle('faro:askMicrophone', () => true)
  ipcMain.on('faro:openMain', (_e, target) => { f.main.push(target) })
  ipcMain.on('faro:bootstrap', e => { e.returnValue = { locale: 'en-US' } })
  ipcMain.handle('faro:connection', () => ({ baseUrl: serverUrl, token: f.token }))
  ipcMain.handle('faro:companion', (_e, name, data) => {
    if (name === 'ready') return { open: false, write: false }
    if (name !== 'pcm') return void f.commands.push([name, data])
    assert.ok(data.samples instanceof Uint8Array && data.samples.length >= 1280 && data.samples.length % 1280 === 0)
    assert.equal(data.key, last('listen'), 'under the key it was opened with')
    f.pcm++
    if (data.samples.some(byte => byte)) f.voiced++
    return true
  })
  nativeTheme.themeSource = 'light'
  const pane = new BrowserWindow({
    show: false, width: 440, height: 400, frame: false, transparent: true, backgroundColor: '#00000000',
    webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false, preload },
  })
  const wc = pane.webContents
  wc.setAudioMuted(true)
  // Whatever goes wrong here, Chromium never asks for a real input.
  wc.session.setPermissionRequestHandler((_wc, _permission, answer) => answer(false))
  wc.session.setPermissionCheckHandler(() => false)
  const js = code => wc.executeJavaScript(code)
  const tell = event => wc.send('faro:companion', event)
  const last = name => f.commands.findLast(c => c[0] === name)?.[1]
  const times = name => f.commands.filter(c => c[0] === name).length
  const until = async (what, check) => {
    for (let i = 0; i < 160; i++) {
      if (await check()) return
      await wait(25)
    }
    throw new Error(`Never got there: ${what}\n${await js('document.body.innerText.slice(0, 300)')}\n${JSON.stringify(f.commands.slice(-6))}`)
  }
  const glass = () => js('document.querySelector(".os-glass:not([data-empty])")?.innerText.replace(/\\s+/g, " ").trim() ?? ""')
  const says = words => until(`the glass says «${words}»`, async () => (await glass()).includes(words))
  /** Nothing of what it says is cut by its sides. */
  const whole = () => until('the glass is as wide as what it says', () => js(`(() => {
    const glass = document.querySelector('.os-glass').getBoundingClientRect(), range = document.createRange()
    const texts = document.createTreeWalker(document.querySelector('.os-shown'), NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      if (texts.currentNode.parentElement.closest('.sr')) continue
      range.selectNodeContents(texts.currentNode)
      if ([...range.getClientRects()].some(at => at.width && (at.left < glass.left || at.right > glass.right))) return false
    }
    return true
  })()`))
  const press = words => js(`[...document.querySelectorAll('.os-word')].find(b => b.innerText === ${JSON.stringify(words)}).click()`)
  const sounds = () => js('!!window.player && !window.player.paused')
  const mic = () => js('window.track?.readyState ?? "none"')
  const field = () => js('document.activeElement === document.querySelector("textarea") && document.activeElement.value')

  /** A page as the Mac app leaves it once made: drawn, hidden and with nothing in hand. */
  const load = async (more = {}) => {
    f.state = { settings: { lang: 'en', locale: 'en-US' }, agents: [{ id: agentId, role: 'main', name: 'Faro' }], running: [], approvals: [], providers: [], asks: [], ...more }
    f.messages = []
    await wc.loadURL('about:blank')
    f.commands = []
    await pane.loadFile(page, { hash: 'companion' })
    await js(`{
      const tone = new AudioContext(), oscillator = tone.createOscillator(), gain = tone.createGain(), output = tone.createMediaStreamDestination()
      gain.gain.value = 0
      oscillator.connect(gain).connect(output)
      oscillator.start()
      window.voice = gain.gain
      navigator.mediaDevices.getUserMedia = async () => {
        if (window.missing) throw new DOMException('', window.missing)
        window.track = output.stream.clone().getAudioTracks()[0]
        window.track.getSettings = () => ({ echoCancellation: window.cancels !== false })
        return new MediaStream([window.track])
      }
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () { window.player = this; return play.call(this) }
      void 0
    }`)
    await until('the page is drawn', () => js('!!document.querySelector(".os")'))
  }
  const open = async (more = {}) => {
    tell({ open: true, ...more })
    tell({ chat, running: false })
    tell({ eyes: 'open' })
    await until('it has its line with the base', () => f.sockets === 1)
  }
  let asked = 0
  const said = (text, spoken = true) => {
    const id = 'req' + ++asked
    tell({ said: text, id, spoken })
    message('user', text, { requestId: id })
    emit({ type: 'run.started', conversationId: chat, agentId, startedAt: now() })
    tell({ chat, running: true })
    tell({ arrived: id })
  }
  const ends = () => {
    emit({ type: 'run.finished', conversationId: chat, agentId })
    tell({ chat, running: false })
  }

  // ── Made ahead, and from the key ──
  await load()
  await wait(200)
  assert.deepEqual([f.sockets, await mic(), f.claims, times('listen')], [0, 'none', 0, 0], 'hidden, it has no line and no microphone')
  assert.ok(await js('document.documentElement.hasAttribute("data-away") && getComputedStyle(document.querySelector(".os")).opacity === "0"'))
  tell({ open: true })
  await until('its sound arrives', () => f.pcm > 0)
  assert.equal(f.claims, 1)
  tell({ chat, running: false })
  tell({ eyes: 'open' })
  await until('only the lighthouse stops the pointer', () => JSON.stringify(last('shapes')) === JSON.stringify([HEAD]))
  assert.ok(await js('!document.documentElement.hasAttribute("data-away") && !!document.querySelector(".os-light[data-lit]")'))
  assert.equal(await field(), '', 'the first key she presses would already be in its field')
  console.log('PASS: hidden it touches nothing; from the key, its microphone and its lantern')

  // ── One request, from her words to its voice ──
  tell({ hearing: true })
  tell({ partial: 'Where do I change' })
  await says('Where do I change')
  assert.equal(times('say'), 0, 'half a sentence is asked of nobody')
  const [head, box] = last('shapes')
  assert.deepEqual(head, HEAD)
  assert.ok(box.x >= 0 && box.x + box.w <= 440 && Math.abs(box.x + box.w / 2 - 220) <= 1 && box.y === 86, 'the glass hangs in the middle')
  said('Where do I change the chart type?')
  await says('Where do I change the chart type?')
  const spot = { x: 700, y: 420, w: 60, h: 24 }
  emit({ type: 'companion.light', at: spot, passing: false })
  await until('the panel knows what the light is on', () => last('light')?.x === 700)
  for (const words of ['It is in the Format menu. ', 'Press it ', 'and I will ', 'do the rest.']) {
    emit({ type: 'message.delta', conversationId: chat, agentId, messageId: 'm' + (f.seq + 1), kind: 'text', delta: words })
    await wait(30)
  }
  await until('it speaks from its first sentence', () => f.replies.length === 1)
  assert.deepEqual(f.replies[0], { text: 'It is in the Format menu.', conversationId: chat, onDevice: true })
  message('assistant', 'It is in the Format menu. Press it and I will do the rest.')
  ends()
  await until('and goes on with the rest', () => f.replies.length === 2)
  assert.equal(f.replies[1].text, 'Press it and I will do the rest.')
  await says('Press it and I will do the rest.')
  await until('it sounds', sounds)
  assert.equal(last('telling'), true)
  emit({ type: 'companion.light', passing: false })
  await until('the light has gone', () => last('light') === undefined)
  console.log('PASS: her words, the light and an answer that is said from its first sentence')

  // ── She speaks over it ──
  assert.equal(f.voiced, 0)
  await js('window.voice.value = .3')
  await until('it goes quiet', async () => !await sounds())
  await until('what she says over it is heard', () => f.voiced > 0)
  tell({ hearing: true })
  await js('window.voice.value = 0')
  const at = await js('(window.cut = window.player).currentTime')
  tell({ hearing: false })
  await until('it was nothing: it goes on', sounds)
  assert.ok(await js('window.player === window.cut && window.player.currentTime') >= at - .5, 'from the word it was at')
  tell({ hearing: true })
  await until('quiet again', async () => !await sounds())
  tell({ partial: 'No, the other one' })
  await says('No, the other one')
  said('No, the other one.')
  const player = await js('window.player.currentTime')
  await wait(200)
  assert.ok(!await sounds() && await js('window.player.currentTime') === player && f.replies.length === 2, 'what was left to say is not said')
  assert.equal(last('telling'), false)
  message('assistant', 'Now it is on the legend.')
  ends()
  await until('and it answers that', () => f.replies.length === 3)
  tell({ stopping: true })
  await until('stopping is silence too', async () => !await sounds())
  console.log('PASS: speaking over it hushes it, a cough lets it go on and words let go of the rest')

  // Without a microphone that cancels what it plays, its own voice is not taken for hers.
  await load()
  await js('window.cancels = false')
  await open()
  await until('its sound arrives', () => times('listen') === 1)
  said('Read it to me.')
  message('assistant', 'The line is rising.')
  ends()
  await until('it sounds', sounds)
  f.voiced = 0
  await js('window.voice.value = .3')
  await wait(500)
  assert.ok(await sounds())
  assert.equal(f.voiced, 0, 'nothing of it goes to the recogniser')
  await js('window.voice.value = 0')
  console.log('PASS: its own voice in the room is not hers')

  // ── What it needs from her ──
  message('user', 'Send it.', { requestId: 'req' + ++asked })
  const approval = { id: 'ap1', agentId, conversationId: chat, tool: 'mail_send', category: 'mail', tier: 2, title: 'Send an email to Marta', details: { Para: 'marta@example.org', Cuerpo: 'Hi Marta, I booked the usual place by the river for Friday at nine.' }, action: {}, actionHash: 'hash', tainted: false, status: 'pending', expiresAt: new Date(Date.now() + 9e5).toISOString(), createdAt: now() }
  emit({ type: 'approval.created', approval })
  await says('May I send this email?')
  await until('with who it is for', () => js('document.querySelector(".os-detail").innerText.startsWith("To marta@example.org")'))
  await press('Yes, send it')
  assert.equal(f.answers.length, 0, 'a click meant for something else answers nothing')
  assert.equal(last('asks'), undefined, 'and neither does a yes she had begun to say')
  const next = { ...approval, id: 'ap2', tool: 'browser_click', category: 'browser_submit', title: 'Book the table for two', details: { Sitio: 'riverside.example', Elemento: 'Reserve' }, createdAt: now() }
  emit({ type: 'approval.created', approval: next })
  await until('its answers can be pressed', () => js('!!document.querySelector(".os-word[data-main]:enabled")'))
  await until('and said', () => last('asks')?.approval === 'ap1')
  assert.deepEqual(last('asks').words, ['Send an email to Marta', 'Yes, send it'])
  tell({ hearing: true })
  tell({ hearing: false })
  await says('May I send this email?')
  assert.equal(last('asks').approval, 'ap1', 'a cough does not take it away')
  await whole()
  await press('Yes, send it')
  await until('her yes gets there', () => f.answers.length === 1)
  assert.equal(f.answers[0][0], '/api/approvals/ap1/decide')
  assert.equal(f.answers[0][1].decision, 'approve')
  emit({ type: 'approval.decided', approval: { ...approval, status: 'approved' } })
  await says('May I book the table for two? Reserve · riverside.example')
  await press('Yes, send it')
  assert.equal(f.answers.length, 1, 'pressed twice, the second is not for the one after')
  emit({ type: 'approval.decided', approval: { ...next, status: 'approved' } })
  await until('a yes is to nothing now', () => last('asks') === undefined)
  const money = { ...approval, id: 'ap3', tool: 'purchase', category: 'purchase', tier: 3, title: 'Buy 2 tickets', action: { amountCents: 4800, currency: 'EUR', merchant: 'Theatre' }, createdAt: now() }
  emit({ type: 'approval.created', approval: money })
  await says('May I buy 2 tickets?')
  await whole()
  assert.deepEqual(await js('[...document.querySelectorAll(".os-word")].map(b => b.innerText)'), ['See it in Faro'], 'money is not given from here')
  await press('See it in Faro')
  await until('Faro opens there', () => f.main.length === 1)
  assert.deepEqual(f.main[0], { agentId, conversationId: chat })
  console.log('PASS: a yes on the panel, and money only in Faro’s own window')

  // What still waits for a yes does not keep her from being answered, and comes back then.
  said('Is it the early show?')
  await until('a yes would be to something else', () => last('asks') === undefined)
  message('assistant', 'No, the one at nine.')
  ends()
  await says('No, the one at nine.')
  await until('it says so', sounds)
  await until('and has said it', async () => !await sounds())
  await says('May I buy 2 tickets?')
  await until('out loud too', () => f.replies.at(-1).text === 'May I buy 2 tickets?')
  await until('a yes would be to it again', () => last('asks')?.approval === 'ap3')
  // One it asks for afterwards takes its place for good.
  said('Then make it three')
  const three = { ...money, id: 'ap4', title: 'Buy 3 tickets', createdAt: now() }
  emit({ type: 'approval.created', approval: three })
  await says('May I buy 3 tickets?')
  emit({ type: 'approval.decided', approval: { ...three, status: 'approved' } })
  message('assistant', 'Bought.')
  ends()
  await says('Bought.')
  await wait(2000)
  assert.equal(await glass(), 'Bought.')
  console.log('PASS: leave for a step gives way to what she says, and comes back unless it asked again')

  // ── Her keyboard ──
  await load()
  await open()
  await until('its microphone is open', async () => await mic() === 'live')
  await wc.insertText('¿Á')
  await until('the first letter opens it to write', () => times('write') === 1)
  assert.equal(await field(), '¿Á')
  assert.equal(last('typing'), true)
  tell({ write: true })
  await until('it does not hear while she writes', async () => await mic() === 'ended')
  await wc.insertText('rbol?')
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
  await until('it is sent', () => last('say') === '¿Árbol?')
  assert.equal(await field(), '')
  said('¿Árbol?', false)
  const replies = f.replies.length
  message('assistant', 'Yes, a **tree**.')
  ends()
  await says('Yes, a tree.')
  await whole()
  await wait(200)
  assert.equal(f.replies.length, replies, 'what she writes is answered in writing')
  // What it says can be selected and copied, and then the keyboard is hers to write again.
  const word = await js(`(() => { const r = document.querySelector('.os-answer strong').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y + r.height / 2), w: Math.round(r.width) } })()`)
  const mouse = (type, x, y) => wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [] })
  mouse('mouseDown', word.x, word.y)
  mouse('mouseMove', word.x + word.w / 2, word.y)
  mouse('mouseMove', word.x + word.w, word.y)
  mouse('mouseUp', word.x + word.w, word.y)
  await until('it can be selected', () => last('choosing') === true)
  assert.equal(await js('getSelection().toString()'), 'tree')
  assert.equal(times('grab'), 0, 'and the panel does not come along')
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'A' })
  wc.sendInputEvent({ type: 'char', keyCode: 'a' })
  await until('a letter over it is hers', async () => await field() === 'a')
  await until('it is no longer selected', () => last('choosing') === false)
  console.log('PASS: her first letter is kept, what she writes is answered in writing, and what it says can be copied')

  // ── What can fail ──
  await load()
  await js("window.missing = 'NotFoundError'")
  await open()
  await says('can’t find a microphone')
  await wc.insertText('By hand')
  assert.equal(await field(), 'By hand')
  await load()
  await open()
  await until('its microphone is open', async () => await mic() === 'live')
  const key = last('listen')
  await js("window.track.dispatchEvent(new Event('ended'))")
  await until('one that goes is opened again', async () => await mic() === 'live' && f.pcm)
  assert.equal(last('listen'), key, 'in the same sentence')
  f.token = 'another'
  ws.close()
  await until('its line has gone', () => f.sockets === 0)
  said('Is it sorted?', false)
  message('assistant', 'It is sorted.')
  ends()
  await until('a base that starts again is reached with its new keys', () => f.sockets === 1)
  await says('It is sorted.')
  tell({ said: 'Sort the list', id: 'x', spoken: true })
  tell({ away: true, text: 'Sort the list' })
  await until('words that did not get there are hers again', async () => await js('document.querySelector("textarea").value') === 'Sort the list')
  wc.send('faro:voiceTaken')
  await until('another window of Faro takes the microphone', async () => await mic() === 'ended' && times('mute') > 0)
  console.log('PASS: no microphone, one that goes, a base that is not there or starts again, and another window that listens')

  // ── Its going ──
  await load()
  f.messages = []
  message('user', 'An old question', { requestId: 'old' })
  message('assistant', 'An old answer')
  await open()
  await wait(400)
  assert.equal(await glass(), '', 'what was there before is in the chat')
  said('Sort the list by section')
  const step = (id, para_que) => message('assistant', '', { toolCalls: [{ id, name: 'mac_press', arguments: JSON.stringify({ app: 'Notes', para_que }) }] })
  step('t1', 'Open the Format menu and choose Table')
  await says('Opening the Format menu and choosing Table')
  await until('the glass is no wider than its two lines', () => last('shapes')[1]?.w < 300)
  message('tool', 'Done.', { toolCallId: 't1', toolName: 'mac_press' })
  step('t2', 'Write each one of the sections of the list in the first row of the table')
  await says('Writing each one of the sections')
  await until('it opens for the two of the next step', () => last('shapes')[1]?.w > 300)
  await whole()
  tell({ open: false })
  await says('I’ll tell you when it’s done')
  assert.equal(await mic(), 'ended')
  await until('it draws itself away', () => times('gone') === 1)
  await until('and lets go of its line', () => f.sockets === 0)
  assert.ok(await js('document.documentElement.hasAttribute("data-away")'))
  message('assistant', 'Sorted by section.')
  tell({ open: true })
  tell({ chat, running: false })
  await says('Sorted by section.')
  assert.equal(f.replies.length, replies, 'what ended meanwhile is read, and not said to the room')
  console.log('PASS: it says that it goes on, leaves nothing behind, and shows how it ended')

  // ── Another language ──
  tell({ open: false })
  await until('it is out of sight', () => js('document.documentElement.hasAttribute("data-away")'))
  await js("void dispatchEvent(new StorageEvent('storage', { key: 'faro.lang', newValue: 'es' }))")
  await until('it waits in the one she chose in another window', () => js('document.documentElement.lang === "es" && !!document.querySelector(".os")'))
  console.log('PASS: another language does not wait for the opening after the next')
  pane.destroy()
}

function finish(code) {
  base.close()
  rmSync(profile, { recursive: true, force: true })
  app.exit(code)
}
app.whenReady().then(run).then(() => finish(0), error => { console.error(error); finish(1) })
setTimeout(() => { console.error('It took too long'); finish(2) }, 90_000)
