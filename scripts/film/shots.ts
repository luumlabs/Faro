// Capturas de la app para el corto y sus imágenes auxiliares, con datos inventados (demo/server.ts) y un
// modelo con guion (demo/model.mjs). Todo en ventanas OCULTAS de Electron: nada aparece en pantalla ni suena.
//   node scripts/film/shots.ts --lang es        → scripts/film/work/assets/es/*.png + meta.json   (para el corto)
//   node scripts/film/shots.ts --lang en        → scripts/film/work/assets/en/…
//   …  --readme    capturas auxiliares de la Mac a 1280×800 → work/assets/readme-<idioma>/
//                  (sin ella va a 1100×688: la misma app en una ventana más recogida, que en el corto se lee mejor)
//   …  --work dir  guarda los recursos en dir/assets (también disponible en render.ts)
//   …  --only a,b  solo esos pasos (ver shots/capture.mjs: bitacora, ajustes, vacio, vivo, regalo, macchat, archivos,
//                  pregunta, compra, codigo, encargo, significado, articulos, grafica, aparte, laminas, prueba, iphone,
//                  manana; con --readme también correo, modelo, oscuro)
// Levanta su propio Faro y modelo en puertos locales libres y el navegador de los agentes, y los apaga al acabar.
// La «Mac» del rodaje es una carpeta temporal con lo que pinta el propio corto (render.ts --demo-media): una
// acuarela del Teide, guardada en HEIC como las fotos de un iPhone, y el haz del faro en vídeo. No puede estar dentro de
// una carpeta oculta: Faro no enseña archivos de ellas (server/src/tools/browser.ts agentFile).
// Empaqueta con rolldown (el que trae vite): esbuild recorre las carpetas de arriba y se queda colgado si listar una
// de ellas falla (puede pasar con las carpetas protegidas de macOS, como el Escritorio).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'rolldown'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const require = createRequire(import.meta.url)
const args = process.argv.slice(2)
const opt = (name: string): string | null => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
const lang = opt('--lang') === 'es' ? 'es' : 'en'
const readme = args.includes('--readme')
const WORK = resolve(opt('--work') ?? join(HERE, 'work'))
mkdirSync(WORK, { recursive: true })
const session = mkdtempSync(join(WORK, 'shoot-'))
const MAC_FILES = join(session, 'mac')
const MEDIA = join(WORK, 'assets', 'demo-media')
const env = { ...process.env, FILM_LANG: lang, FILM_WORK: session, FILM_MAC: MAC_FILES, FILM_MEDIA: MEDIA, PACE: opt('--pace') ?? '5000' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const kids = new Set<ChildProcess>()
function run(cmd: string, args: string[], cwd: string, name: string, extra: Record<string, string> = {}, ipc = false) {
  const child = spawn(cmd, args, { cwd, env: { ...env, ...extra }, stdio: ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'] })
  const say = (b: Buffer) => process.stdout.write(b.toString().split('\n').filter(Boolean).map((l) => `[${name}] ${l}\n`).join(''))
  child.stdout!.on('data', say)
  child.stderr!.on('data', say)
  kids.add(child)
  child.once('close', () => kids.delete(child))
  return child
}

async function done(child: ChildProcess, name: string) {
  const [code, signal] = await once(child, 'exit')
  if (code !== 0) throw new Error(`${name}: ${signal ?? code}`)
}

// Solo aceptamos puertos asignados por el sistema a nuestros propios procesos. Si uno no
// arranca, no se manda el trabajo a otro Faro ni a un modelo que ya estuviera escuchando.
async function service(file: string, cwd: string, name: string, extra: Record<string, string> = {}) {
  const child = run(process.execPath, [join(HERE, 'demo', file)], cwd, name, { ...extra, PORT: '0' }, true)
  const [message] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(45_000) }),
    once(child, 'exit').then(() => { throw new Error(`No arrancó ${name}`) }),
  ])
  if (!Number.isInteger(message?.port) || message.port < 1 || message.port > 65535) throw new Error(`Puerto incorrecto de ${name}`)
  return String(message.port)
}
const kill = (signal: NodeJS.Signals) => { for (const child of kids) child.kill(signal) }
process.on('exit', () => {
  kill('SIGKILL')
  rmSync(session, { recursive: true, force: true, maxRetries: 3 })
})
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => process.exit(1))

try {
  // El rodaje siempre usa la interfaz actual. El perfil, las credenciales, la interfaz y la Mac
  // ficticia viven en una carpeta privada nueva, nunca en una carpeta que hubiese antes.
  const ui = join(session, 'ui')
  await done(run(join(ROOT, 'node_modules/.bin/vite'), ['build', '--outDir', ui], join(ROOT, 'ui'), 'ui'), 'vite build')
  const files = ['teide.png', 'anaga.png', 'faro.mp4', 'mochila-alisio.png', 'mochila-brezo.png', 'mochila-roque.png', `paso-1-${lang}.png`, `paso-2-${lang}.png`]
  if (files.some((f) => !existsSync(join(MEDIA, f)))) {
    await done(run(process.execPath, [join(HERE, 'render.ts'), '--demo-media', '--work', WORK], ROOT, 'medios'), 'render.ts --demo-media')
  }
  mkdirSync(MAC_FILES)
  const named = lang === 'en' ? { photo: 'Teide at dawn.heic', video: 'Teide climb.mp4' } : { photo: 'Teide al amanecer.heic', video: 'Subida al Teide.mp4' }
  execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', join(MEDIA, 'teide.png'), '--out', join(MAC_FILES, named.photo)], { stdio: 'ignore' })
  copyFileSync(join(MEDIA, 'faro.mp4'), join(MAC_FILES, named.video))

  const browser = join(session, 'browser.cjs')
  await build({ input: join(HERE, 'shots/browser.ts'), platform: 'node', external: ['electron', /^node:/], output: { file: browser, format: 'cjs' }, logLevel: 'warn' })
  const electron = require('electron') as unknown as string
  const token = randomUUID(), strong = randomUUID(), bridge = randomUUID()
  const model = await service('model.mjs', HERE, 'modelo')
  const port = await service('server.ts', join(ROOT, 'server'), 'faro', { TMPDIR: session, MODEL_PORT: model, FILM_TOKEN: token, FILM_STRONG: strong, FILM_BRIDGE: bridge })
  run(electron, [browser], session, 'navegador', { FILM_PORT: port, FILM_BRIDGE: bridge })
  const job = join(session, 'job.json')
  writeFileSync(job, JSON.stringify({
    lang, readme, out: join(WORK, 'assets', readme ? `readme-${lang}` : lang),
    mac: readme ? { w: 1280, h: 800 } : { w: 1100, h: 688 }, ui: join(ui, 'index.html'),
    server: `http://127.0.0.1:${port}`, token, strong, pace: Number(env.PACE),
    only: opt('--only')?.split(',') ?? null, profile: join(session, 'capture-profile'),
  }), { mode: 0o600 })
  await done(run(electron, [join(HERE, 'shots/capture.mjs'), '--job', job], session, 'capturas'), 'capturas')
} finally {
  const stopped = Promise.allSettled([...kids].map(child => once(child, 'close')))
  kill('SIGTERM')
  await Promise.race([stopped, sleep(1500)])
  kill('SIGKILL')
}
