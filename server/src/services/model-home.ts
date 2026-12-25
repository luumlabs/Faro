import { execFile } from 'node:child_process'
import { connect } from 'node:net'
import type { App } from '../app.ts'
import { say } from '../i18n/index.ts'
import { ENGINE_NAMES } from '../providers/local-engines.ts'
import type { ModelInfo } from '../providers/types.ts'
import { sleep } from '../util.ts'
import { isOnThisComputer } from './side-providers.ts'

/*
 * The program that serves a model of hers. It is no service that is always there: she closes it, it updates, the
 * computer it runs on sleeps or starts again. Faro says which one it is, opens it itself when it is an app of this Mac
 * and something she asked for is waiting, and goes on as soon as it takes connections again.
 */

type Engine = NonNullable<ModelInfo['localEngine']>

export interface ModelHome {
  url: string
  /** Its address as she reads it. */
  where: string
  /** On the computer this base runs on. */
  here: boolean
  engine?: Engine
  /** What it is called, or «the program that serves it». */
  program: string
}

/** The port each one listens on when nobody says otherwise. */
const PORTS: Record<string, Engine> = { 11434: 'ollama', 1234: 'lmstudio', 9931: 'llamacpp' }
/** The ones that are an app of the Mac and serve again by being opened: LM Studio, if it was serving when it closed. */
const APPS = new Set<Engine | undefined>(['ollama', 'lmstudio'])

/** Where a model of hers lives. Undefined for one that a service on the internet answers with. */
export function modelHome(app: Pick<App, 'providers'>, m: { provider: string; model: string }, baseUrl: string | undefined): ModelHome | undefined {
  if (m.provider !== 'local' || !baseUrl) return undefined
  const url = URL.parse(baseUrl)
  if (!url) return undefined
  const engine = app.providers.known('local', m.model)?.localEngine ?? PORTS[url.port]
  return { url: baseUrl, where: url.host, here: isOnThisComputer(baseUrl), engine, program: engine ? ENGINE_NAMES[engine] : say('runtime.modelItsProgram') }
}

/** Why it cannot be reached, as she reads it, and what puts it right. `waits`: Faro goes on by itself once it is back. */
export function unreachable(home: ModelHome, label: string, waits = false): string {
  const words = { label, program: home.program, where: home.where }
  return home.here
    ? `${say('runtime.modelClosed', words)} ${say(waits ? 'runtime.modelClosedWaits' : 'runtime.modelClosedFix')}`
    : `${say('runtime.modelFar', words)} ${say(waits ? 'runtime.modelFarWaits' : 'runtime.modelFarFix')}`
}

/** Whether anything takes a connection there. Nothing is asked: an engine that is reading keeps to its work. */
export function listens(baseUrl: string, withinMs = 1500): Promise<boolean> {
  const url = URL.parse(baseUrl)
  if (!url) return Promise.resolve(false)
  return new Promise((resolve) => {
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80) })
    const answer = (open: boolean) => {
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(withinMs, () => answer(false))
    socket.once('connect', () => answer(true))
    socket.once('error', () => answer(false))
  })
}

/** Looks at its door as often as it pays: every couple of seconds at first, once a minute when it has been long. */
export function doorOf(baseUrl: string): () => Promise<boolean> {
  const began = Date.now()
  let next = 0
  return async () => {
    if (Date.now() < next) return false
    const open = await listens(baseUrl)
    const waited = Date.now() - began
    next = Date.now() + (waited < 5 * 60_000 ? 2_000 : waited < 3_600_000 ? 10_000 : 60_000)
    return open
  }
}

/** Opening an app of this Mac, behind what she is doing and without its window. Tests put theirs here. */
export const macApps = {
  can: (app: Pick<App, 'realMac'>): boolean => app.realMac && process.platform === 'darwin',
  open: (name: string): Promise<boolean> => new Promise((resolve) => execFile('/usr/bin/open', ['-g', '-j', '-a', name], { timeout: 10_000 }, (error) => resolve(!error))),
}

/** One that was just opened takes a while to answer: it is not opened again meanwhile. */
const OPENING_MS = 60_000
const opened = new Map<string, number>()

/**
 * Opens the app that serves her model when it is one of this Mac and nothing answers at its door. True when it was
 * opened, now or a moment ago. Only for something she asked for: one she closed on purpose stays closed while Faro
 * works by itself.
 */
export async function openProgram(app: Pick<App, 'realMac'>, home: ModelHome | undefined): Promise<boolean> {
  if (!home?.here || !APPS.has(home.engine) || !macApps.can(app)) return false
  if (Date.now() - (opened.get(home.url) ?? 0) < OPENING_MS) return true
  if (await listens(home.url)) return false
  if (!(await macApps.open(home.program))) return false
  opened.set(home.url, Date.now())
  return true
}

/** At login both may be starting: her model's program gets this long to come up by itself. */
const STARTS_MS = 20_000

/**
 * As Faro starts, so does the program of the model it thinks with, and then what that model can do is asked: known
 * before anything runs by itself with it (services/means.ts canLook).
 */
export async function wakeModel(app: App, startsMs = STARTS_MS): Promise<void> {
  const main = app.agents.main()
  if (!main) return
  if (await app.providers.modelInfo(main.provider, main.model) || app.runtime.isClosing()) return
  const home = modelHome(app, main, app.providers.list().find((p) => p.id === main.provider)?.baseUrl)
  if (!home?.here || !macApps.can(app)) return
  await sleep(startsMs)
  if (app.runtime.isClosing() || (!(await listens(home.url)) && !(await openProgram(app, home)))) return
  const door = doorOf(home.url)
  for (const until = Date.now() + OPENING_MS; Date.now() < until && !app.runtime.isClosing(); await sleep(1_000)) {
    if (await door()) return void (await app.providers.models(main.provider, true).catch(() => undefined))
  }
}
