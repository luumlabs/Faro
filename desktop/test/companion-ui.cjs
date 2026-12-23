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

// Run the same scenarios against the signed app's renderer and preload before distribution.
const root = join(__dirname, '../..')
const resources = process.env.FARO_TEST_MAC_APP && join(process.env.FARO_TEST_MAC_APP, 'Contents/Resources')
const preload = resources ? join(resources, 'app.asar/dist/preload.cjs') : join(root, 'desktop/dist/preload.cjs')
const page = resources ? join(resources, 'ui/index.html') : join(root, 'ui/dist/index.html')
const profile = mkdtempSync(join(tmpdir(), 'faro-panel-test-'))
app.setPath('userData', profile)
app.dock?.hide()
app.commandLine.appendSwitch('lang', 'en-US')
let id = 'cmp_demo'
const agentId = 'agent_test'
const state = { settings: { lang: 'en', locale: 'en-US' }, agents: [{ id: agentId, role: 'main', name: 'Faro' }], running: [], approvals: [], providers: [], asks: [] }
// A playable, silent 16-kHz WAV exercises Chromium decoding without using an audio device.
const replies = []
const wav = Buffer.alloc(44 + 19200)
wav.write('RIFF')
wav.writeUInt32LE(wav.length - 8, 4)
wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20)
wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(16000, 24)
wav.writeUInt32LE(32000, 28)
wav.writeUInt16LE(2, 32)
wav.writeUInt16LE(16, 34)
wav.write('data', 36)
wav.writeUInt32LE(wav.length - 44, 40)
const base = createServer((req, res) => {
  if (req.url === '/api/voice/speak' && req.method === 'POST') {
    let body = ''
    req.on('data', bytes => { body += bytes })
    req.on('end', () => {
      replies.push(JSON.parse(body))
      res.writeHead(200, { 'content-type': 'audio/wav', 'access-control-allow-origin': '*' })
      if (replies.length < 3) return res.end(wav)
      const long = Buffer.concat([wav, Buffer.alloc(48_000)])
      long.writeUInt32LE(long.length - 8, 4)
      long.writeUInt32LE(long.length - 44, 40)
      res.end(long)
    })
    return
  }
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
  let historyReads = 0, forgets = 0, closes = 0, archived = [], failRead = false
  let releaseHistory
  let voiceEntry = false, entryChecks = 0
  let stops = 0, starts = 0, ended = 0, micKey, interrupted = 0, packets = 0, claims = 0
  ipcMain.handle('faro:claimVoice', (e, ...args) => {
    assert.equal(e.sender, wc)
    assert.deepEqual(args, [], 'no audio or identifiers in the focus signal')
    claims++
    return true
  })
  ipcMain.handle('faro:askMicrophone', () => true)
  ipcMain.on('faro:bootstrap', e => { e.returnValue = { locale: 'en-US' } })
  ipcMain.handle('faro:connection', () => ({ baseUrl: serverUrl, token: 'fixture' }))
  ipcMain.handle('faro:companion', (_e, name, data) => {
    if (name === 'voiceEntry') {
      entryChecks++
      return voiceEntry
    }
    if (name === 'close') closes++
    if (name === 'history') {
      historyReads++
      if (historyReads === 1) return new Promise(resolve => { releaseHistory = resolve })
      if (failRead) { failRead = false; throw new Error('Fixture unavailable') }
      return { messages: archived }
    }
    if (name === 'forgetHistory') {
      if (++forgets === 1) throw new Error('Fixture unavailable')
      archived = []
      return
    }
    if (name === 'models' && id !== 'cmp_demo') return { compatible: true }
    if (name === 'models') return { provider: 'local', model: 'text-only', compatible: false, alternatives: [{ provider: 'test', model: 'tools' }] }
    if (name === 'start') {
      assert.deepEqual(data, id === 'cmp_demo' ? { provider: 'test', model: 'tools' } : undefined)
      return id
    }
    if (name === 'mediaOffer') return { vision: false, selected: 1, choices: [{ id: 1, label: 'Desk' }, { id: 2, label: 'Studio' }], provider: 'test', model: 'Text' }
    if (name === 'video') {
      starts++
      assert.equal(data.remote, false)
      assert.equal(data.display, 2)
      wc.send('faro:companionMedia', { key: data.key, video: 'ready' })
    }
    if (name === 'voice') {
      micKey = data.key
      wc.send('faro:companionMedia', { key: micKey, voice: 'ready' })
    }
    if (name === 'interrupt') interrupted++
    if (name === 'pcm') {
      assert.equal(data.key, micKey)
      assert.ok(data.samples instanceof Uint8Array)
      assert.ok(data.samples.length >= 1280 && data.samples.length <= 6 * 1280 && data.samples.length % 1280 === 0)
      packets++
      return true
    }
    if (name === 'mediaEnd') ended++
    if (name === 'access') return { accessibility: true, screenRecording: true }
    if (name === 'resize') {
      const width = !data.compact ? 396 : !data.beacon ? 200 : data.caption ? 324 : 124
      pane.setSize(width, Math.ceil(data.height))
    }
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
    show: false, width: 396, height: 138, frame: false, transparent: true, backgroundColor: '#00000000',
    webPreferences: {
      offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true,
      nodeIntegration: false, preload,
    },
  })
  const wc = pane.webContents
  wc.setAudioMuted(true)
  // Even if auto-start races the fixture, Chromium must never ask for a real input device.
  wc.session.setPermissionRequestHandler((_wc, _permission, answer) => answer(false))
  wc.session.setPermissionCheckHandler(() => false)
  const js = code => wc.executeJavaScript(code)
  const syntheticMic = (missing = false) => js(`{
    Object.defineProperty(document,'hidden',{value:false,configurable:true})
    const tone = new AudioContext(), oscillator = tone.createOscillator(), output = tone.createMediaStreamDestination()
    oscillator.connect(output); oscillator.start()
    window.fixtureCaptures = 0
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      window.fixtureCaptures++
      if (${missing}) throw new DOMException('No test input', 'NotFoundError')
      const stream = output.stream.clone()
      window.fixtureTrack = stream.getAudioTracks()[0]
      return stream
    } })
    void (window.shortcut = () => window.dispatchEvent(new KeyboardEvent('keydown', { key:'d', metaKey:true, bubbles:true, cancelable:true })))
  }`)
  const until = async check => {
    for (let i = 0; i < 150; i++) {
      if (await check()) return
      await wait(25)
    }
    throw new Error('Panel did not reach expected state: ' + await js('document.body.innerText.slice(0, 300)'))
  }
  // React can commit the compact DOM before the ResizeObserver's IPC reaches
  // BrowserWindow. Wait for the native frame too, including after a reload.
  const compactFrame = (w = 200, h = 40) => until(() => {
    const [width, height] = pane.getSize()
    return width === w && height === h
  })
  const beaconFrame = () => compactFrame(124, 66)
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
  await pane.loadFile(page, { hash: 'companion' })
  await until(() => js('!!document.querySelector(".os-models button")'))
  assert.match(await js('document.querySelector(".os-models").innerText'), /text-only/)
  assert.equal(await js('document.querySelector(".os-mic").disabled'), true)
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const history = () => click('.os-history-toggle')
  assert.equal(historyReads, 0, 'history is only fetched on request')
  await history()
  await until(() => !!releaseHistory)
  await history()
  releaseHistory({ messages: [{ role: 'assistant', text: 'Late result' }] })
  await until(() => js('!!document.querySelector(".os-models button")'))
  assert.equal(await js('document.body.innerText.includes("Late result")'), false)
  await click('.os-models button')
  await until(() => js('!!document.querySelector(".os-mic:enabled")'))
  wc.send('faro:companion', 'toggle')
  await compactFrame()
  assert.equal(await js('document.activeElement === document.querySelector("input")'), true)
  assert.equal(await js('typeof window.faroDesktop.dictation'), 'undefined')
  assert.equal(await js('typeof window.faroDesktop.onDictation'), 'undefined')
  assert.equal(starts + packets + sends.length, 0)
  await wc.insertText('¿Árbol?')
  await until(() => pane.getSize()[0] === 396 && pane.getSize()[1] > 40)
  assert.equal(await js('document.activeElement.value'), '¿Árbol?', 'the first IME or paste input survives opening')
  await js('document.querySelector("input").value = ""')
  await js('document.querySelector("input").dispatchEvent(new Event("input", { bubbles:true }))')
  wc.send('faro:companion', 'toggle')
  await compactFrame()
  await js('document.querySelector("input").click()')
  await until(() => pane.getSize()[0] === 396)
  assert.equal(sends.length, 0)
  await ask('Where can I change the chart type?')
  assert.equal(sends[0].companion, 'guide')
  await until(() => js('!!document.querySelector(".os-stop")'))
  wc.send('faro:companion', 'toggle')
  await until(() => js('document.querySelector(".os-summary")?.innerText === "Working" && document.querySelector(".onscreen").offsetHeight === 40'))
  await compactFrame()
  wc.send('faro:companion', 'toggle')
  await until(() => pane.getSize()[0] === 396)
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
  await history()
  await until(() => js('document.querySelectorAll(".os-transcript article").length === 2'))
  assert.deepEqual(await js('[...document.querySelectorAll(".os-transcript article")].map(el => el.innerText.trim())'),
    [sends[0].text, 'Choose Chart type in the right sidebar.'])
  assert.equal(await js('!!document.querySelector(".os-answer")'), false)
  nativeTheme.themeSource = 'dark'
  await js('document.querySelectorAll(".os-mode button")[1].click()')
  await ask('Make it a bar chart.')
  assert.equal(sends[1].companion, 'act')
  assert.equal(await js('!!document.querySelector(".os-history")'), false, 'sending returns to the live turn')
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
  await compactFrame()
  wc.send('faro:companion', 'toggle')
  await until(() => pane.getSize()[1] > 40)
  await js('document.querySelector(".os-live").click()')
  await until(() => js('!!document.querySelector(".os-consent")'))
  assert.equal(await js('document.querySelector(".os-live").getAttribute("aria-pressed")'), 'false')
  await js('{const picker=document.querySelector(".os-consent select"); picker.value="2"; picker.dispatchEvent(new Event("change", {bubbles:true}))}')
  assert.equal(starts, 0, 'choosing a display is not consent')
  await js('document.querySelector(".os-consent button").click()')
  await until(() => js('!!document.querySelector(".os-indicator")'))
  assert.equal(starts, 1)
  assert.equal(await js('!!document.querySelector(".os-history-toggle")'), false, 'do not expose history while sharing')
  assert.match(await js('document.querySelector(".os-indicator").innerText'), /Studio/)
  assert.equal(await js('document.querySelector(".os-live").getAttribute("aria-pressed")'), 'true')
  assert.equal(micKey, undefined)
  await js('document.querySelector(".os-live").click()')
  await until(() => ended === 1)
  assert.equal(await js('!!document.querySelector(".os-indicator")'), false)
  await syntheticMic()
  await js('window.shortcut()')
  await until(() => packets >= 2)
  assert.equal(claims, 1)
  const before = sends.length
  const last = { conversationId: id, agentId, runId: 'run_voice' }
  emit({type:'run.started', ...last})
  await until(() => js('document.querySelector("input").placeholder.includes("direction") || document.querySelector("input").placeholder.includes("change")'))
  wc.send('faro:companionMedia', {key:micKey, partial:'Move the legend'})
  await until(() => interrupted === 1)
  assert.equal(await js('document.querySelector(".os-caption")?.innerText'), 'Move the legend')
  assert.equal(sends.length, before)
  wc.send('faro:companionMedia', {key:micKey, final:'Move the legend to the left.'})
  await until(() => sends.length === before+1)
  assert.match(sends.at(-1).text,/legend to the left/)
  wc.send('faro:companionMedia', {key:micKey, final:'Stop.'})
  await until(() => sends.length === before+2)
  assert.equal(interrupted, 2)
  assert.equal(sends.at(-1).text, 'Stop.')
  assert.equal(replies.length, 0, 'typed replies and interrupted runs stay silent')
  wc.send('faro:companion', 'toggle')
  await beaconFrame()
  assert.ok(await js('document.querySelector("header .os-talkback") && document.querySelector("header").scrollWidth <= document.body.clientWidth'))
  message('user', 4, sends.at(-1).text)
  message('assistant', 5, 'Stopped. Anything else?')
  emit({type:'run.finished', ...last})
  await until(() => js('!!document.querySelector(".os-beacon[data-speaking]") && !window.fixtureTrack.enabled'))
  assert.deepEqual(replies, [{ conversationId:id, onDevice:true, text:'Stopped. Anything else?' }])
  await beaconFrame()
  await until(() => js('window.fixtureTrack.enabled && !document.querySelector(".os-beacon[data-speaking]")'))
  assert.equal(replies.length, 1)
  wc.send('faro:companionMedia', {key:micKey, final:'Read the chart.'})
  await until(() => sends.length === before+3)
  message('user', 6, sends.at(-1).text)
  message('assistant', 7, 'The line is rising.')
  await until(() => js('!!document.querySelector(".os-beacon[data-speaking]")'))
  await js('window.shortcut()')
  await until(() => js('window.fixtureTrack.enabled && !document.querySelector(".os-beacon[data-speaking]")'))
  await beaconFrame()
  await js('document.querySelector(".os-talkback").click()')
  wc.send('faro:companionMedia', {key:micKey, final:'And now?'})
  await until(() => sends.length === before+4)
  message('user', 8, sends.at(-1).text)
  message('assistant', 9, 'It is steady.')
  await wait(170)
  assert.equal(replies.length, 2)
  console.log('PASS: selected model, compact conversation, one reading per spoken turn, echo gate, resume and silence')
  const oldKey = micKey
  wc.send('faro:voiceTaken')
  await until(() => js('window.fixtureTrack.readyState === "ended" && !document.querySelector(".os-talkback")'))
  wc.send('faro:companionMedia', { key:oldKey, final:'Discarded after switching to chat.' })
  await wait(90)
  assert.equal(claims, 1, 'the old microphone stays off until the next explicit start')
  await js('window.shortcut()')
  await until(async () => claims === 2 && micKey !== oldKey && await js('window.fixtureTrack.readyState === "live"'))
  wc.send('faro:companionMedia', { key:oldKey, final:'Discarded after restart.' })
  console.log('PASS: another window releases the microphone and a new shortcut starts a fresh capture')
  // Emulate a route with WebRTC echo cancellation. The synthetic oscillator is
  // independent of the muted player, so it continues even during the echo check.
  await js(`{
    window.fixtureTrack.getSettings = () => ({ echoCancellation: true })
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() { window.player = this; return play.call(this) }
    document.querySelector('.os-talkback').click()
  }`)
  wc.send('faro:companionMedia', { key:micKey, final:'Tell me about the trend.' })
  await until(() => sends.length === before + 5)
  message('user', 10, sends.at(-1).text)
  message('assistant', 11, 'The line is rising again.')
  await until(() => js('window.fixtureTrack.enabled && !!document.querySelector(".os-beacon[data-speaking]")'))
  await until(() => js('window.player?.paused && !document.querySelector(".os-beacon[data-speaking]")'))
  assert.ok(await js('!window.player.ended && window.player.currentTime < 1.5 && window.fixtureTrack.readyState === "live"'))
  assert.equal(replies.length, 3)
  console.log('PASS: speech interrupts a local reply without muting or restarting an echo-cancelled microphone')
  await js('document.querySelector(".os-mic").click()')
  wc.send('faro:companionMedia', {key:micKey, final:'Ignore this late instruction.'})
  await wait(130)
  assert.equal(sends.length,before+5)
  wc.send('faro:companion', 'destinationChanged')
  await until(() => js('document.querySelector(".os-mic")?.disabled && document.body.innerText.includes("Close and reopen")'))
  assert.equal(await js('!!document.querySelector(".os-answer")'), false)
  console.log('PASS: opt-in display, PCM packets, partial interruption, final only and muted input')
  console.log('PASS: guide, mark, act, correction, stop, reject late mark, collapse and reopen')
  assert.equal(await js('!!document.querySelector(".os-history-toggle")'), false)

  // A new capture room can read the same transcript. Old text never replays as work or speech.
  const activity = () => [starts, packets, claims, marks.length, sends.length, replies.length]
  const beforeReopen = activity()
  archived = Array.from({ length: 16 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', at: new Date().toISOString(), text: 'Prior message ' + i,
  }))
  id = 'cmp_reopened'
  await pane.loadFile(page, { hash: 'companion', query: { reopen: '1' } })
  await until(() => js('!!document.querySelector(".os-mic:enabled")'))
  await compactFrame()
  assert.equal(historyReads, 2)
  await click('input')
  await until(() => pane.getSize()[0] === 396)
  assert.ok(await js('!document.querySelector(".os-answer") && !document.body.innerText.includes("Prior message")'))
  failRead = true
  await history()
  await until(() => js('!!document.querySelector(".os-history [role=status] button")'))
  await click('.os-history [role=status] button')
  await until(() => js('document.querySelectorAll(".os-transcript article").length === 16'))
  assert.ok(await js(`(() => {
    const box = document.querySelector('.os-transcript')
    return box.scrollTop > 0 && box.scrollHeight - box.clientHeight - box.scrollTop < 2 &&
      box.lastChild.innerText.includes('Prior message 15') && !box.closest('[aria-live]')
  })()`))
  assert.ok(pane.getSize()[1] <= 352)
  wc.send('faro:companion', 'toggle')
  await compactFrame()
  await click('input')
  await until(() => pane.getSize()[0] === 396)
  assert.equal(await js('!!document.querySelector(".os-history")'), false)
  await history()
  await until(() => js('!!document.querySelector(".os-transcript article")'))
  const trigger = await js('document.querySelector(".os-history-actions button").getBoundingClientRect().left')
  await click('.os-history-actions button')
  assert.ok(await js('document.querySelector(".os-forget").getBoundingClientRect().right') < trigger,
    'a double-click must never confirm deletion')
  await click('.os-history-actions button')
  assert.equal(forgets, 0, 'cancelling kept the transcript')
  await click('.os-history-actions button')
  await click('.os-forget')
  await until(() => js('!!document.querySelector(".os-history [role=alert]")'))
  assert.equal(archived.length, 16)
  assert.equal(closes, 0)
  await click('.os-history-actions button')
  await click('.os-forget')
  await until(() => forgets === 2 && closes === 1)
  assert.equal(archived.length, 0)
  assert.deepEqual(activity(), beforeReopen)
  console.log('PASS: on-demand history across openings, collapse, retry, cancel and confirmed deletion without replay')

  // Only the native show acknowledgement may arm a fresh, visible panel. Keep that
  // IPC pending until the renderer has a synthetic source (or no device at all).
  const openVoice = async (missing = false) => {
    id = missing ? 'cmp_missing' : 'cmp_voice'
    const before = claims, checks = entryChecks
    let shown
    voiceEntry = new Promise(resolve => { shown = resolve })
    await pane.loadFile(page, { hash: 'companion', query: { reopen: id } })
    await syntheticMic(missing)
    await until(() => entryChecks > checks)
    assert.equal(claims, before, 'no microphone claim before the panel is shown')
    await js("void Object.defineProperty(document, 'hidden', {value:true, configurable:true})")
    shown(true)
    await wait(40)
    assert.equal(claims, before, 'wait for the renderer to be visible')
    await js("void Object.defineProperty(document, 'hidden', {value:false, configurable:true});document.dispatchEvent(new Event('visibilitychange'))")
    await until(() => js('window.fixtureCaptures === 1'))
    assert.equal(claims, before + 1)
  }
  const expanded = () => until(() => pane.getSize()[0] === 396)
  const collapse = async () => {
    wc.send('faro:companion', 'toggle')
    await beaconFrame()
    await until(() => js('document.activeElement === document.querySelector("input")'))
  }
  const clearDraft = () => js(`{
    const el = document.querySelector('input')
    el.value = ''
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }`)
  const initialPackets = packets, initialClaims = claims, initialStarts = starts, initialSends = sends.length
  const beaconPosition = () => js(`(() => {
    const box = document.querySelector('.os-beacon').getBoundingClientRect()
    return [box.left + box.width/2 - innerWidth/2, box.top + box.height/2]
  })()`)
  await openVoice()
  await until(() => packets > initialPackets)
  await beaconFrame()
  await js("window.dispatchEvent(new Event('blur'))")
  assert.equal(await js("!!document.elementFromPoint(innerWidth/2,33)?.closest('.os-beacon')"), true)
  assert.equal(await js("document.documentElement.hasAttribute('data-away')"), false)
  const lamp = () => js("document.querySelector('[data-light]').getAttribute('transform')")
  const firstExposure = await lamp()
  if (!await js("matchMedia('(prefers-reduced-motion: reduce)').matches")) {
    await until(async () => (await lamp()) !== firstExposure)
  }
  const liveKey = micKey
  assert.ok(await js('!!document.querySelector(".onscreen[data-compact][data-beacon] .os-beacon")'))
  assert.equal(await js('document.activeElement === document.querySelector("input")'), true)
  assert.deepEqual(await beaconPosition(), [0, 33])
  assert.ok(await js('!!document.querySelector(".os-mic[aria-pressed=true]") && !!document.querySelector(".os-talkback")'))
  assert.equal(starts, initialStarts, 'opening a microphone never starts display sharing')
  wc.send('faro:companionMedia', { key: liveKey, partial: 'Show me where to change the chart type' })
  await compactFrame(324, 122)
  await until(() => js('document.querySelector(".onscreen[data-beacon] .os-dictation")?.innerText.includes("change the chart type")'))
  assert.deepEqual(await beaconPosition(), [0, 33], 'dictation must not shift the beacon')
  assert.equal(sends.length, initialSends, 'partial captions are not instructions')
  wc.send('faro:companionMedia', { key: liveKey, partial: '' })
  await beaconFrame()
  await click('.os-beacon')
  await expanded()
  assert.equal(await js('window.fixtureTrack.readyState'), 'live')
  await collapse()
  await wc.insertText('¿Árbol?')
  await expanded()
  assert.equal(await js('document.activeElement.value'), '¿Árbol?')
  await clearDraft()
  await collapse()
  await js('document.activeElement.dispatchEvent(new CompositionEvent("compositionstart", {bubbles:true}))')
  await expanded()
  await wc.insertText('京都')
  await js('document.activeElement.dispatchEvent(new CompositionEvent("compositionend", {bubbles:true, data:"京都"}))')
  assert.equal(await js('document.activeElement.value'), '京都')
  await clearDraft()
  await collapse()
  assert.ok(await js('!!document.querySelector(".os-talkback") && !!document.querySelector(".os-mic[aria-pressed=true]")'))
  assert.equal(await js('window.fixtureTrack.readyState'), 'live')
  assert.equal(micKey, liveKey, 'typing and collapsing keep the same input session')
  assert.equal(await js('window.fixtureCaptures'), 1)
  assert.equal(claims, initialClaims + 1)
  assert.equal(sends.length, initialSends)
  wc.send('faro:voiceTaken')
  await until(() => js('window.fixtureTrack.readyState === "ended" && !document.querySelector(".os-talkback")'))
  wc.send('faro:companion', 'focus')
  wc.send('faro:companionMedia', { key: liveKey, final: 'Do not send this.' })
  await wait(100)
  assert.equal(claims, initialClaims + 1, 'refocusing cannot reactivate an input taken by another window')
  assert.equal(sends.length, initialSends)
  console.log('PASS: one voice entry, live compact caption, click, paste, IME, collapse and microphone transfer')

  const quiet = packets
  await openVoice(true)
  await expanded()
  await until(() => js('document.activeElement === document.querySelector("input") && !document.querySelector(".os-talkback")'))
  assert.equal(await js('!!document.querySelector(".onscreen[data-beacon]")'), false)
  await wc.insertText('Use the keyboard instead.')
  assert.equal(await js('document.activeElement.value'), 'Use the keyboard instead.')
  assert.equal(await js('window.fixtureCaptures'), 1, 'a missing microphone must not trigger another claim')
  assert.equal(packets, quiet)
  assert.equal(starts, initialStarts)
  assert.equal(sends.length, initialSends)
  console.log('PASS: missing audio input opens the chat without sending anything or retrying')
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
