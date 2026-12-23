import type { App } from '../app.ts'
import { folderView, noteView, type Folder, type FolderStatus } from '../memory/folders.ts'
import { matterView, resting, type Matter } from '../memory/matters.ts'
import { say } from '../i18n/index.ts'
import { UserError } from '../util.ts'
import { canLook } from './means.ts'
import { goesRound, hersAlone, isNext, lookNow, nextLook } from './round.ts'
import { opensIn } from './today.ts'
import { deleteCheck, listChecks, type Check } from './vigia.ts'

/*
 * What Faro does by itself, as the app shows it: how much it looks after, what it takes up next, what it keeps an eye
 * on, and the notebook of each thing (memory/folders.ts) with all it has found out. From there she has it looked at
 * now, says to leave it, or that it is of no interest to her. What it is on at this moment goes with what is alive
 * (services/pass.ts ownWorkNow: `/api/state`, and `own.work` as it changes).
 */

/** It goes round by itself: her proactivity is on «Autónomo», and nobody has paused it. */
const goes = (app: App) => goesRound(app) && !app.runtime.isPaused()

export function ownView(app: App, at = new Date()) {
  const agent = app.agents.main()
  if (!agent) return undefined
  const watched = app.folders.all(agent.id, 'watch').filter((f) => f.status !== 'no')
  const latest = app.folders.latest(watched.map((f) => f.id))
  const on = goes(app)
  const inHand = app.matters.open(agent.id, { all: true, at: at.getTime() })
    .filter((m) => !hersAlone(m) && !resting(m, at.getTime()) && (app.folders.of(m.id)?.status ?? 'on') === 'on')
  return {
    on,
    things: inHand.length + watched.filter((f) => f.status === 'on').length,
    next: on ? nextLook(app, at) : undefined,
    promised: promised(app, agent.id, at),
    watched: watched.map((f) => folderView(f, latest.get(f.id))).sort((a, b) => Number(a.resting) - Number(b.resting) || (b.note?.at ?? '').localeCompare(a.note?.at ?? '')),
  }
}

/** The one thing in hand a planned look is about, and no other. */
function aboutOne(app: App, c: Check): string | undefined {
  const about = app.matters.about(c.agentId, [c.what, c.reason])
  return about.length === 1 ? about[0]!.id : undefined
}

/** What she was told that Faro would look at, the nearest first. What is about one thing in hand is in that one's notebook. */
const promised = (app: App, agentId: string, at: Date) =>
  listChecks(app, { agentId }, at)
    .filter((c) => !c.private && !c.bank && !aboutOne(app, c))
    .map((c) => ({ id: c.id, title: c.reason, what: c.what, dueAt: c.dueAt, repeat: c.repeat, ...(c.source ? { source: c.source } : {}), ...opensIn(app, c.conversationId) }))

/** By the name of something in hand, whether or not it has been looked at yet, or of a folder. */
function named(app: App, ref: string): { matter?: Matter; folder?: Folder } {
  const matter = app.matters.find(ref)
  const folder = matter ? app.folders.of(matter.id) : app.folders.find(ref)
  if (!matter && !folder) throw new UserError(say('ownWork.yaNoEsta'), 404)
  return { matter: matter ?? (folder!.matterId ? app.matters.find(folder!.matterId) : undefined), folder }
}

/** The looks planned for one thing in hand, and for nothing else, the nearest first. */
const planned = (app: App, m: Matter) => listChecks(app, { agentId: m.agentId }).filter((c) => aboutOne(app, c) === m.id)

/** The notebook of one thing, the newest first. */
export function notebook(app: App, ref: string) {
  const { matter, folder } = named(app, ref)
  return {
    on: goes(app),
    ...(folder ? { folder: folderView(folder), seen: folder.seen } : {}),
    ...(matter ? { matter: { ...matterView(matter), ...opensIn(app, matter.conversationId), ...(hersAlone(matter) ? { hersAlone: true } : {}) } } : {}),
    notes: folder ? app.folders.notes(folder.id, 30).reverse().map(noteView) : [],
    planned: matter ? planned(app, matter).map((c) => ({ id: c.id, at: c.dueAt, what: c.reason })) : [],
    ...(folder && isNext(app, folder.id) ? { waiting: true } : {}),
  }
}

/** What she says of it from there: how far she has read, and whether Faro goes on with it by itself. */
export function tellNotebook(app: App, ref: string, said: { status?: unknown; seen?: unknown }) {
  const { matter, folder } = named(app, ref)
  if (folder && Number.isSafeInteger(said.seen)) app.folders.read(folder.id, said.seen as number)
  if (said.status !== undefined) {
    app.folders.set((folder ?? app.folders.begin(matter!)).id, said.status as FolderStatus)
    // What it had planned by itself about it goes with it; what she was told it would look at, stays.
    if (said.status !== 'on' && matter) for (const c of planned(app, matter)) if (c.private) deleteCheck(app, c.id, { her: true })
  }
  return notebook(app, ref)
}

/** «Míralo ya»: at once, or as soon as what Faro is on ends. */
export function lookFromNotebook(app: App, ref: string) {
  const { matter, folder } = named(app, ref)
  if (app.runtime.isPaused()) throw new UserError(say('ownWork.enPausa'))
  if (!canLook(app, app.agents.main())) throw new UserError(say('ownWork.sinHerramientas'))
  if (matter && hersAlone(matter)) throw new UserError(say('ownWork.contigo'))
  void lookNow(app, folder ?? app.folders.begin(matter!))
  return notebook(app, ref)
}
