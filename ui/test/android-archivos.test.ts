import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

/*
 * Android, where nothing Faro handed over could leave the app: its web view has neither a share sheet nor downloads.
 * Keeping a file now asks first where it goes, with the system's own «save as», and the app then fetches it straight
 * there (mobile/android/app/src/main/java/com/faro/mobile/FaroFilesPlugin.java, src/api/keep-file.ts). A picture on
 * screen and the copy of everything go the same way; the iPhone keeps its share sheet. Invented data only.
 */

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
/** What crossed from the module's own context, as plain data. */
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x))

type Call = [string, Record<string, unknown>]

/** A refusal of the app as Capacitor hands it to the page: the app's English sentence, its code, its data. */
const refusal = (o: { code: string; data?: Record<string, unknown> }) => Object.assign(new Error('Could not keep the file.'), o)

/** keep-file.ts on a phone of `kind`, with FaroFiles and the client as stand-ins that write down what they are asked. */
function phone(kind: 'android' | 'ios', answers: { picked?: string; refuse?: boolean; fail?: { code: string; data?: Record<string, unknown> }; busy?: boolean } = {}) {
  const calls: Call[] = []
  const parts: number[] = []
  /** Whether the screen is kept on, as the app is asked for the file and as it is done with it. */
  const lit: boolean[] = []
  let on = 0
  const listening: ((e: { id: string; part: number }) => void)[] = []
  const files = {
    pick: async (o: Record<string, unknown>) => {
      calls.push(['pick', plain(o)])
      if (answers.busy) throw refusal({ code: 'BUSY' })
      return answers.picked === undefined ? {} : { id: answers.picked }
    },
    download: async (o: { id: string }) => {
      calls.push(['download', plain(o)])
      lit.push(on > 0)
      for (const hear of [...listening]) {
        for (const part of [0.5, 1]) {
          hear({ id: o.id, part })
          hear({ id: 'another', part: 0.9 })
        }
      }
      if (answers.fail) throw refusal(answers.fail)
    },
    write: async (o: Record<string, unknown>) => {
      calls.push(['write', plain(o)])
      if (answers.fail) throw refusal(answers.fail)
    },
    forget: async (o: Record<string, unknown>) => void calls.push(['forget', plain(o)]),
    share: async (o: { id: string }) => {
      calls.push(['share', plain(o)])
      lit.push(on > 0)
      if (answers.fail) throw refusal(answers.fail)
      for (const hear of [...listening]) hear({ id: o.id, part: 1 })
      lit.push(on > 0)
      return { completed: true }
    },
    addListener: async (_: string, hear: (e: { id: string; part: number }) => void) => {
      listening.push(hear)
      return { remove: async () => void listening.splice(listening.indexOf(hear), 1) }
    },
  }
  const client = {
    fileRequest: async (path: string) => (calls.push(['fileRequest', { path }]), { url: `http://127.0.0.1:4321${path}`, authorization: 'Bearer token-de-prueba' }),
    signedFileRequest: async (path: string, reason: string) => {
      calls.push(['signedFileRequest', { path, reason }])
      if (answers.refuse) throw new Error('La huella no se reconoció.')
      return { url: `http://127.0.0.1:4321${path}`, headers: { authorization: 'Bearer token-de-prueba', 'x-faro-proof': 'prueba-inventada' } }
    },
  }
  const dependencies: Record<string, unknown> = {
    '@capacitor/core': { Capacitor: { isNativePlatform: () => true, isPluginAvailable: (name: string) => name === 'FaroFiles', getPlatform: () => kind }, registerPlugin: () => files },
    './screen-on.ts': {
      keepScreenOn: () => {
        on++
        let held = true
        return () => {
          if (held) on--
          held = false
        }
      },
    },
  }
  const module = { exports: {} as Record<string, any> }
  const code = transformSync(read('../src/api/keep-file.ts'), { loader: 'ts', format: 'cjs' }).code
  runInNewContext(code, { module, exports: module.exports, btoa, require: (name: string) => dependencies[name] ?? assert.fail(`keep-file.ts imports ${name}`) })
  return { keep: module.exports, client, calls, parts, lit, on: () => on, listening, onProgress: (part: number) => void parts.push(part) }
}

test('on Android a file is kept where the person picks: «save as» first, then the app fetches it straight there with the device’s token', async () => {
  const p = phone('android', { picked: 'sitio-1' })
  assert.equal(p.keep.nativeKeep(), true)
  assert.equal(p.keep.nativeSaves(), true)
  await p.keep.keepNatively(() => p.client.fileRequest('/api/files/fil_1'), 'informe.pdf', p.onProgress)
  assert.deepEqual(p.calls, [
    ['pick', { name: 'informe.pdf' }],
    ['fileRequest', { path: '/api/files/fil_1' }],
    ['download', { id: 'sitio-1', url: 'http://127.0.0.1:4321/api/files/fil_1', headers: { authorization: 'Bearer token-de-prueba' } }],
  ])
  assert.deepEqual(p.parts, [0.5, 1], 'only its own download is heard')
  assert.equal(p.listening.length, 0, 'and no longer once it is done')
})

test('on Android closing the «save as» is not a failure and nothing is fetched; a download that fails says so', async () => {
  const closed = phone('android')
  await closed.keep.keepNatively(() => closed.client.fileRequest('/api/files/fil_1'), 'informe.pdf', closed.onProgress)
  assert.deepEqual(closed.calls, [['pick', { name: 'informe.pdf' }]])
  const broken = phone('android', { picked: 'sitio-2', fail: { code: 'CUT' } })
  await assert.rejects(() => broken.keep.keepNatively(() => broken.client.fileRequest('/api/files/fil_2'), 'video.mp4', broken.onProgress), (e: any) => e.name === 'KeepFailed' && e.code === 'CUT')
  assert.equal(broken.listening.length, 0)
})

test('on Android a refusal reaches the page as a code, with the base’s own answer, and never as the app’s English sentence', async () => {
  const answer = JSON.stringify({ error: 'Esa prueba ya no vale: vuelve a pedirla.', code: 'proof' })
  const refused = phone('android', { picked: 'sitio-6', fail: { code: 'REFUSED', data: { status: 403, body: answer } } })
  const seen = await refused.keep.keepSignedNatively(() => refused.client.signedFileRequest('/api/export', 'Exportar'), 'faro-2026-03-01.json', 'application/json').catch((e: any) => e)
  assert.deepEqual({ name: seen.name, code: seen.code, status: seen.status, body: seen.body, message: seen.message }, { name: 'KeepFailed', code: 'REFUSED', status: 403, body: answer, message: '' })
  const busy = phone('android', { busy: true })
  await assert.rejects(() => busy.keep.keepBytesNatively(new Blob([new Uint8Array(3)], { type: 'image/png' }), 'foto.png'), (e: any) => e.code === 'BUSY' && e.message === '')
  assert.deepEqual(busy.calls.map(([name]) => name), ['pick'], 'a second «save as» while one is open writes nowhere')
  const full = phone('android', { picked: 'sitio-7', fail: { code: 'UNWRITABLE' } })
  await assert.rejects(() => full.keep.keepBytesNatively(new Blob([new Uint8Array(3)], { type: 'image/png' }), 'foto.png'), (e: any) => e.code === 'UNWRITABLE' && e.status === undefined)
})

test('on Android the copy of everything goes with the person’s proof, and a refused fingerprint gives the picked place up', async () => {
  const p = phone('android', { picked: 'sitio-3' })
  await p.keep.keepSignedNatively(() => p.client.signedFileRequest('/api/export', 'Exportar todos tus datos de Faro'), 'faro-2026-03-01.json', 'application/json')
  assert.deepEqual(p.calls, [
    ['pick', { name: 'faro-2026-03-01.json', mime: 'application/json' }],
    ['signedFileRequest', { path: '/api/export', reason: 'Exportar todos tus datos de Faro' }],
    ['download', { id: 'sitio-3', url: 'http://127.0.0.1:4321/api/export', headers: { authorization: 'Bearer token-de-prueba', 'x-faro-proof': 'prueba-inventada' } }],
  ])
  const refused = phone('android', { picked: 'sitio-4', refuse: true })
  await assert.rejects(() => refused.keep.keepSignedNatively(() => refused.client.signedFileRequest('/api/export', 'Exportar'), 'faro-2026-03-01.json', 'application/json'), /huella/)
  assert.deepEqual(refused.calls.map(([name]) => name), ['pick', 'signedFileRequest', 'forget'])
  assert.deepEqual(refused.calls[2], ['forget', { id: 'sitio-4' }])
})

test('on Android a picture on screen is written where the person picks, its bytes whole', async () => {
  const p = phone('android', { picked: 'sitio-5' })
  const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256)
  await p.keep.keepBytesNatively(new Blob([bytes], { type: 'image/png' }), 'foto.png')
  assert.deepEqual(p.calls[0], ['pick', { name: 'foto.png', mime: 'image/png' }])
  assert.equal(p.calls[1]![0], 'write')
  assert.deepEqual(new Uint8Array(Buffer.from(String(p.calls[1]![1].data), 'base64')), bytes)
})

test('the screen stays on while the file comes, and only then: not while the share sheet waits, nor after it failed', async () => {
  const iphone = phone('ios')
  await iphone.keep.keepNatively(() => iphone.client.fileRequest('/api/files/fil_1'), 'video.mp4', iphone.onProgress)
  assert.deepEqual([iphone.lit, iphone.on()], [[true, false], 0])
  const android = phone('android', { picked: 'sitio-8' })
  await android.keep.keepNatively(() => android.client.fileRequest('/api/files/fil_1'), 'video.mp4', android.onProgress)
  assert.deepEqual([android.lit, android.on()], [[true], 0])
  for (const kind of ['ios', 'android'] as const) {
    const cut = phone(kind, { picked: 'sitio-9', fail: { code: 'CUT' } })
    await assert.rejects(() => cut.keep.keepNatively(() => cut.client.fileRequest('/api/files/fil_2'), 'video.mp4', cut.onProgress))
    assert.deepEqual([cut.lit, cut.on()], [[true], 0], kind)
  }
})

test('on the iPhone and the iPad keeping still opens the share sheet on the downloaded file', async () => {
  const p = phone('ios')
  assert.equal(p.keep.nativeSaves(), false)
  await p.keep.keepNatively(() => p.client.fileRequest('/api/files/fil_1'), 'video.mp4', p.onProgress)
  assert.deepEqual(p.calls.map(([name]) => name), ['fileRequest', 'share'])
  assert.deepEqual({ ...p.calls[1]![1], id: 'x' }, { id: 'x', url: 'http://127.0.0.1:4321/api/files/fil_1', authorization: 'Bearer token-de-prueba', name: 'video.mp4' })
  assert.deepEqual(p.parts, [1])
})

test('the chat, the picture viewer and Ajustes keep through it on Android, and the app has the plugin', () => {
  const media = read('../src/chat/Media.tsx')
  assert.match(media, /if \(nativeSaves\(\)\) return keepBytesNatively\(blob, name\)/)
  assert.match(media, /\{\(shares \|\| platform !== 'mobile' \|\| nativeSaves\(\)\) && \(/)
  // A picture that could not be kept (another «save as» open, a place that cannot be written) says so on its button.
  assert.doesNotMatch(media, /sendOut\([^)]*\)\.catch\(\(\) => undefined\)/, 'a failure is never swallowed')
  assert.match(media, /sendPicture\(url, shown\?\.name\)\.then\(\(\) => setUnsent\(undefined\), \(\) => setUnsent\(index\)\)/)
  assert.match(media, /\{unsent === index \? t\(shares \? 'chat\.imagenNoCompartida' : 'chat\.imagenNoGuardada'\) : t\(shares \? 'chat\.compartirImagen' : 'chat\.guardarImagen'\)\}/)
  assert.match(media, /if \(unsent !== undefined && unsent !== index\) setUnsent\(undefined\)/, 'and only for the picture it was')
  assert.match(media, /const shares = \(nativeKeep\(\) && !nativeSaves\(\)\) \|\| sharesFiles\(\)\n\s*const leaves = shares \|\| nativeKeep\(\) \|\| platform !== 'mobile'/)
  assert.match(read('../src/ajustes/acts.ts'), /if \(nativeSaves\(\)\) \{\n\s*await keepSignedNatively\(\(\) => api\(\)\.signedFileRequest\('\/api\/export', t\('ajustes\.motivoExportar'\)\), name, 'application\/json'\)\.catch\(\(e\) => \{\n\s*throw keptCopyError\(e\)/)
  assert.match(read('../../mobile/android/app/src/main/java/com/faro/mobile/MainActivity.java'), /registerPlugin\(FaroFilesPlugin\.class\);/)
  const plugin = read('../../mobile/android/app/src/main/java/com/faro/mobile/FaroFilesPlugin.java')
  assert.match(plugin, /@CapacitorPlugin\(name = "FaroFiles"\)/)
  for (const method of ['pick', 'download', 'write', 'forget']) assert.match(plugin, new RegExp(`@PluginMethod public void ${method}\\(PluginCall call\\)`))
  assert.match(plugin, /new Intent\(Intent\.ACTION_CREATE_DOCUMENT\)/)
  assert.match(plugin, /connection\.setInstanceFollowRedirects\(false\);/)
  assert.match(plugin, /int status = connection\.getResponseCode\(\);\n\s*if \(status != 200\) throw refused\(status, connection\);/)
  assert.match(plugin, /url\.openConnection\(Proxy\.NO_PROXY\)/, 'straight to the base, never through a proxy the network sets')
  assert.match(plugin, /if \(!picking\.compareAndSet\(false, true\)\) \{\n\s*call\.reject\("[^"]+", "BUSY"\);/, 'one «save as» at a time')
  assert.match(plugin, /\} catch \(ActivityNotFoundException e\) \{/, 'no «save as» on the device is a refusal, not a crash')
  assert.match(plugin, /if \(chosen\.made \|\| opened\) remove\(chosen\.place\);/, 'a file chosen to be replaced goes only once it was cut open')
  assert.match(
    plugin,
    /out = getContext\(\)\.getContentResolver\(\)\.openOutputStream\(chosen\.place, "wt"\);[\s\S]{0,200}?if \(out == null\) throw new Failed\("UNWRITABLE", [^\n]+\n\s*opened = true;\n\s*note\(id, chosen, true, true\);\n\s*return out;/,
    'written down as cut open once it is, before its first byte: never a whole file taken for a cut one',
  )
  assert.match(plugin, /if \(into != null && System\.currentTimeMillis\(\) - touched >= TOUCH_MS\) \{\n\s*touched = System\.currentTimeMillis\(\);\n\s*into\.touch\(\);/, 'its note says when it was last written to')
  assert.match(
    plugin,
    /if \(note\.unfinished\(\)\) \{\n\s*Long\[\] state = state\(place\);\n\s*if \(KeptFiles\.stale\(note, state\[0\], state\[1\]\)\) remove\(place\);/,
    'what an earlier run left unfinished goes at the next start, unless something was written there since (KeptFilesTest)',
  )
  assert.match(plugin, /if \(note == null \|\| !RUN\.equals\(note\.run\)\) notes\.put\(/, 'what this run has in the works is never taken for what an earlier one left')
  assert.match(plugin, /Picked chosen = new Picked\(place, KeptFiles\.made\(state\[0\], state\[1\], since\)\);/)
  assert.match(
    plugin,
    /work\.run\(filling\);\n\s*\} catch \(Exception e\) \{\n\s*drop\(id, chosen, filling\.opened\);\n[^\n]+\n[^\n]+\n\s*return;\n\s*\}\n[^\n]+\n\s*done\(id, chosen\.place\);\n\s*call\.resolve\(\);/,
    'a file that came whole is never given up afterwards',
  )
  assert.match(
    plugin,
    /PluginCall\.CALLBACK_ID_DANGLING\.equals\(call\.getCallbackId\(\)\) \|\| getBridge\(\)\.getSavedCall\(call\.getCallbackId\(\)\) == null;\n[^\n]+\n\s*if \(call != null\) getBridge\(\)\.releaseCall\(call\);/,
    'a place picked for a page that is gone (the app closed, or the page started again) is not left behind',
  )
  // Watched from the plugin's start: the bridge, once built, keeps only the listeners it was built with, so one added
  // from load() (inside its building) would never hear a page start.
  const loading = plugin.slice(plugin.indexOf('@Override public void load()'), plugin.indexOf('@Override protected void handleOnStart()'))
  assert.ok(loading.includes('pending.getAll()'))
  assert.doesNotMatch(loading, /addWebViewListener/)
  assert.match(
    plugin,
    /@Override protected void handleOnStart\(\) \{\n\s*super\.handleOnStart\(\);\n(?:\s*\/\/[^\n]*\n)*\s*if \(watching\) return;\n\s*watching = true;\n\s*getBridge\(\)\.addWebViewListener\(new WebViewListener\(\) \{\n\s*@Override public void onPageStarted\(WebView view\) \{\n\s*for \(String id : places\.keySet\(\)\) give\(id\);/,
    'a page that starts again gives up what the one before picked',
  )
  assert.match(plugin, /handleOnDestroy\(\) \{\n(?:\s*\/\/[^\n]*\n)*\s*for \(String id : places\.keySet\(\)\) give\(id\);\n\s*timers\.shutdownNow\(\);\n\s*workers\.shutdown\(\);/, 'an activity that ends gives up what it picked')
  assert.match(plugin, /getBridge\(\)\.execute\(\(\) -> \{\n\s*try \{\n\s*notifyListeners\("progress", event\);/, 'progress is told on the plugin’s own thread, never failing a download')
  assert.match(plugin, /DocumentsContract\.deleteDocument\(/, 'a place that was not filled whole is removed')
  assert.doesNotMatch(plugin, /readAllBytes|ByteArrayOutputStream|toByteArray/, 'never the whole file in memory')
  assert.doesNotMatch(plugin, /Log\.|printStackTrace|System\.(out|err)/, 'nothing it carries is logged')
})
