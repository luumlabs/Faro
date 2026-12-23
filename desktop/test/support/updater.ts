import { createRequire } from 'node:module'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { MANIFEST_NAME, manifestMessage, SIGNATURE_NAME, siblings, updateDownloadDir, type InstallJournal, type Release } from '../../src/update-core.ts'
import { updateFiles, updateStateDir } from '../../src/update-state.ts'

/*
 * The real updater.ts, with a stand-in Electron, an app and a data folder of its own, and a GitHub in memory that
 * publishes one signed release. The whole test file runs as that app: one per file.
 */

type Updater = typeof import('../../src/updater.ts')

/** The app on disk, and what GitHub says to it: all there is before its updater runs. */
export interface Installed {
  /** The update state on disk, as update-state.ts lays it out. */
  files: ReturnType<typeof updateFiles>
  /** Faro.app and the folders beside it. */
  app: string
  beside: ReturnType<typeof siblings>
  /** The journal an update from `from` to `to` leaves for this app. */
  journal(from: Release, to: Release): InstallJournal
  /** Whether GitHub answers. */
  online: boolean
  /** What GitHub answers to who asks for the zip (`range`: only a part of it); nothing published there by default. */
  download(zip: Buffer, range?: string): Response
  /** Where the zip is brought to. */
  downloads: string
}

export interface Copy extends Installed {
  updater: Updater
}

/** A Faro `here`, installed, that GitHub offers `offers`; `before` writes what an earlier run left. */
export async function installedFaro(t: { after(fn: () => void): void }, here: Release, offers: Release, before: (copy: Installed) => void = () => {}): Promise<Copy> {
  const root = mkdtempSync(join(tmpdir(), 'faro-updater-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = join(root, 'Faro.app')
  const resources = join(app, 'Contents/Resources/app')
  const data = join(root, 'data')
  for (const dir of [join(app, 'Contents/MacOS'), resources, data]) mkdirSync(dir, { recursive: true })
  const executable = join(app, 'Contents/MacOS/Faro')
  writeFileSync(executable, '')
  const own = process.execPath
  process.execPath = executable
  t.after(() => (process.execPath = own))

  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  writeFileSync(join(resources, 'package.json'), JSON.stringify({ faro: { build: here.build, updates: { repos: ['owner/repo'], publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') } } }))
  const zip = Buffer.from('zip')
  const name = `Faro-${offers.version}-mac.zip`
  const from = `https://github.com/owner/repo/releases/download/v${offers.version}`
  const manifest = Buffer.from(JSON.stringify({ schema: 1, product: 'faro-mac', bundleId: 'com.faro.desktop', ...offers, notes: 'Arreglos.', url: `${from}/${name}`, name, sha256: createHash('sha256').update(zip).digest('hex'), size: zip.length, minimumSystemVersion: '13.0', arch: [process.arch], publishedAt: '2026-11-03T10:00:00.000Z' }))
  const answers: Record<string, BodyInit> = {
    'https://api.github.com/repos/owner/repo/releases/latest': JSON.stringify({ tag_name: `v${offers.version}`, draft: false, prerelease: false, html_url: '', assets: [MANIFEST_NAME, SIGNATURE_NAME, name].map((asset) => ({ name: asset, browser_download_url: `${from}/${asset}` })) }),
    [`${from}/${MANIFEST_NAME}`]: manifest,
    [`${from}/${SIGNATURE_NAME}`]: sign(null, manifestMessage(manifest), privateKey).toString('base64'),
  }

  const beside = siblings(app)
  const copy: Installed = {
    files: updateFiles(updateStateDir(data)), app, beside, online: true, downloads: updateDownloadDir(data),
    download: () => new Response('none', { status: 404 }),
    journal: (was: Release, to: Release): InstallJournal => ({ from: was, to, target: app, backup: beside.backup, stageDir: beside.stageDir, at: new Date().toISOString() }),
  }
  mkdirSync(copy.files.dir, { recursive: true })
  const electron = {
    app: { isPackaged: true, getVersion: () => here.version, getAppPath: () => resources, getPath: () => data, once() {}, quit() {} },
    net: { fetch: async (url: string, init?: { headers?: Record<string, string> }) => {
      if (!copy.online) throw new Error('net::ERR_INTERNET_DISCONNECTED')
      if (url === `${from}/${name}`) return copy.download(zip, init?.headers?.Range)
      return new Response(answers[url] ?? 'none', { status: answers[url] ? 200 : 404 })
    } },
    powerMonitor: { on() {} },
  }
  ;(process as { getSystemVersion?: () => string }).getSystemVersion = () => '26.1.0'
  const bundle = await build({
    entryPoints: [new URL('../../src/updater.ts', import.meta.url).pathname], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'error', external: ['electron'],
  })
  before(copy)
  const real = createRequire(import.meta.url)
  const { execFile, ...system } = real('node:child_process') as typeof import('node:child_process')
  // codesign says a developer signed this Faro; everything else the system does is real.
  const signer = 'Identifier=com.faro.desktop\nTeamIdentifier=ABCDE12345\ndesignated => identifier "com.faro.desktop"\n'
  const signing = (cmd: string, args: string[], o: object, done: (e: Error | null, out: string, err: string) => void) =>
    cmd === '/usr/bin/codesign' && args.at(-1) === app ? done(null, '', signer) : execFile(cmd, args, o, done as never)
  const given: Record<string, unknown> = { electron, 'node:child_process': { ...system, execFile: signing } }
  const module = { exports: {} as Updater }
  new Function('module', 'exports', 'require', '__dirname', bundle.outputFiles[0]!.text)(module, module.exports, (id: string) => given[id] ?? real(id), resources)
  return Object.assign(copy, { updater: module.exports })
}
