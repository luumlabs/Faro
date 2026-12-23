import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App } from '../src/app.ts'
import type { Agent } from '../src/agents/agents.ts'
import { reviewEpisodeSummaries } from '../src/skills/episode-review.ts'

const day = 86_400_000
const title = 'Ordenar muestras volcánicas'
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'faro-episode-skills-'))
  let app = new App({ dataDir: dir, realMac: false })
  t.after(() => {
    app.skills.stop()
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  app.db.setSetting('skills.curator.enabled', true)
  app.db.setSetting('skills.curator.consolidate', false)
  app.db.setSetting('skills.reviewQuiescenceMs', 0)
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'local', model: 'fixture' } as any)
  const at = new Date()
  function chat(a = agent) { return app.conversations.create(a.id) }
  function skill(source: string, label = title, a = agent) {
    const name = label.toLowerCase().replaceAll(' ', '-')
    const s = app.skills.store.insert({ agentId: a.id, name, title: label, description: label, content: `---\nname: ${name}\ndescription: ${label}\n---\n# ${label}\n## Pasos\nComprueba el etiquetado.`, category: null, sensitiveCategory: null, origin: 'review' })
    app.skills.store.event({ skill: s, actor: 'review', action: 'create', conversationId: source })
    app.db.run('UPDATE skills SET created_at = ? WHERE id = ?', new Date(+at - 50 * day).toISOString(), s.id)
    return s
  }
  function episode(room: string, summary = `Pidió ${title.toLowerCase()} según la fecha.`, a = agent, user = 'Organiza el material de ayer.') {
    const u = app.conversations.add(room, { role: 'user', source: 'mac', content: user })
    const answer = app.conversations.add(room, { role: 'assistant', source: 'agent', content: 'Ya está ordenado.' })
    const time = new Date(+at - day).toISOString()
    return app.memory.addEpisode({ conversationId: room, agentId: a.id, title: 'Muestrario', summary, fromSeq: u.seq, toSeq: answer.seq, startedAt: time, endedAt: time })!
  }
  function review(a: Agent = agent) { return reviewEpisodeSummaries(app, a, at) }
  function restart() {
    app.skills.stop()
    app.db.close()
    app = new App({ dataDir: dir, realMac: false })
  }
  return { get app() { return app }, at, agent, chat, skill, episode, review, restart }
}

test('two short chats preserve an existing procedure during idle upkeep, with separate provenance and zero summary rereads after restart', async t => {
  const f = fixture(t)
  const a = f.chat(), b = f.chat()
  const s = f.skill(a.id)
  const one = f.episode(a.id), two = f.episode(b.id)
  assert.equal(f.app.conversations.get(b.id).summary, '', 'neither short chat needed history compaction')
  const report = await f.app.skills.curate({ agentId: f.agent.id, force: true, now: f.at })
  assert.equal(report.agents[0]?.summariesReviewed, 2)
  assert.equal(report.agents[0]?.reinforced, 1)
  assert.equal(f.app.skills.store.get(s.id)?.state, 'active')
  assert.equal(f.app.skills.store.get(s.id)?.useCount, 0)
  const sources = f.app.db.all('SELECT id, conversation_id, skill_summary_evidence FROM episodes WHERE skill_summary_evidence IS NOT NULL ORDER BY from_seq')
  assert.deepEqual(sources.map(e => [e.id, e.conversation_id, JSON.parse(e.skill_summary_evidence).map((hit: { id: string }) => hit.id)]), [[one.id,a.id,[s.id]],[two.id,b.id,[s.id]]])
  assert.deepEqual(f.app.skills.store.list(f.agent.id).map(r => r.id), [s.id])
  f.restart()
  const repeat = await f.review()
  assert.equal(repeat.read, 0)
  assert.deepEqual([...repeat.recurrent], [s.id])
  f.app.db.run('DELETE FROM episodes WHERE id = ?', two.id)
  assert.equal((await f.review()).recurrent.size, 0, 'removing one provenance withdraws the corroboration')
})

test('same words in another agent, one chat twice, or one shared word cannot corroborate the procedure', async t => {
  const f = fixture(t), a = f.chat(), b = f.chat()
  const skill = f.skill(a.id)
  f.episode(a.id)
  f.episode(a.id)
  f.episode(b.id, 'Comentó las muestras durante la visita.')
  f.episode(b.id, `Ha descartado ${title.toLowerCase()}.`)
  f.episode(b.id, `Quiso saber cómo dejar de ${title.toLowerCase()}.`)
  const other = f.app.agents.create({ template: 'research', provider: 'local', model: 'fixture' } as any)
  const foreign = f.chat(other)
  f.episode(foreign.id, title, other)
  assert.equal((await f.review()).recurrent.size, 0)
  await f.app.skills.curate({ agentId: f.agent.id, force: true, now: f.at })
  assert.equal(f.app.skills.store.get(skill.id)?.state, 'archived')
})

test('the chat that never ends corroborates a procedure when she comes back to it another day', async t => {
  const f = fixture(t), only = f.chat(), skill = f.skill(only.id)
  const before = f.episode(only.id), after = f.episode(only.id)
  f.app.db.run('UPDATE episodes SET started_at = ?, ended_at = ? WHERE id = ?', new Date(+f.at - 4 * day).toISOString(), new Date(+f.at - 4 * day).toISOString(), before.id)
  assert.ok(after.fromSeq > before.toSeq)
  assert.deepEqual([...(await f.review()).recurrent], [skill.id])
})

test('ineligible, active, authentication and private source material never reinforces; pause, budget and taught skills are preserved', async t => {
  const f = fixture(t), base = f.chat(), s = f.skill(base.id)
  f.episode(base.id)
  const incognito = f.chat()
  f.episode(incognito.id)
  f.app.conversations.update(incognito.id, { incognito: true })
  const web = f.chat()
  f.episode(web.id)
  f.app.conversations.update(web.id, { tainted: true })
  const auth = f.chat()
  const authEpisode = f.episode(auth.id, title, f.agent, '¿Qué es una pregunta de seguridad?')
  const active = f.chat()
  const activeEpisode = f.episode(active.id)
  const running = f.app.runtime.isRunning.bind(f.app.runtime)
  f.app.runtime.isRunning = (id) => id === active.id || running(id)
  f.app.db.setSetting('paused', true)
  assert.equal((await f.review()).read, 0)
  f.app.db.setSetting('paused', false)
  f.app.db.setSetting('skills.dailyBudgetUsd', 0)
  assert.equal((await f.review()).read, 0)
  f.app.db.setSetting('skills.dailyBudgetUsd', 1)
  const clean = await f.review()
  assert.equal(clean.read, 1)
  assert.equal(clean.recurrent.size, 0)
  assert.equal(f.app.db.get('SELECT skill_summary_evidence AS hits FROM episodes WHERE id = ?', activeEpisode.id)?.hits, null)
  assert.equal(f.app.db.get('SELECT skill_summary_evidence AS hits FROM episodes WHERE id = ?', authEpisode.id)?.hits, '[]')
  f.app.runtime.isRunning = running
  f.app.skills.store.markTaught(s.id)
  const before = f.app.skills.store.version(s.id)
  assert.equal((await f.review()).read, 0)
  assert.deepEqual(f.app.skills.store.version(s.id), before)
})

test('real reflection records eligibility once and the idle pass never reopens text for newly produced summaries', async t => {
  const f = fixture(t), a = f.chat(), b = f.chat(), auth = f.chat(), internal = f.chat()
  f.skill(a.id)
  t.mock.method(f.app.reflection as any, 'complete', async () => JSON.stringify({ facts: [], episode: { title: 'Ensayo', summary: title, open_loops: [] } }))
  for (const room of [a, b, auth, internal]) {
    f.app.conversations.add(room.id, { role: 'user', source: 'mac', content: room.id === auth.id ? 'Organiza el muestrario de la excursión.\nMi respuesta de seguridad es una palabra imaginaria.' : 'Organiza el muestrario de la excursión por fechas.' })
    if (room.id === internal.id) f.app.conversations.add(room.id, { role: 'user', source: 'agent:fixture', content: 'Nota interna.', hidden: true })
    f.app.conversations.add(room.id, { role: 'assistant', source: 'agent', content: 'Las muestras quedaron registradas.' })
    await f.app.reflection.reflect(room.id)
  }
  const flags = f.app.db.all('SELECT conversation_id, skill_summary_source FROM episodes ORDER BY from_seq')
  assert.deepEqual(flags.map(r => [r.conversation_id, r.skill_summary_source]), [[a.id,1], [b.id,1], [auth.id,0], [internal.id,0]])
  await f.review() // initialize the legacy-only SQLite predicate; these episodes are newer than f.at
  let reopened = 0
  f.app.db.raw.function('skill_private_turn', (_role, _source, _text) => {
    reopened++
    return 1
  })
  const report = await reviewEpisodeSummaries(f.app, f.agent, new Date(Date.now() + 10))
  assert.equal(report.read, 2)
  assert.equal(report.recurrent.size, 1)
  assert.equal(reopened, 0)
})

test('losing privacy, changing a summary or passing the evidence horizon withdraws the reinforcement', async t => {
  const f = fixture(t), a = f.chat(), b = f.chat()
  f.skill(a.id)
  f.episode(a.id)
  const second = f.episode(b.id)
  assert.equal((await f.review()).recurrent.size, 1)
  f.app.db.run('UPDATE episodes SET summary = ? WHERE id = ?', 'Habló de otra tarea.', second.id)
  const edited = await f.review()
  assert.equal(edited.read, 1)
  assert.equal(edited.recurrent.size, 0)
  f.app.db.run('UPDATE episodes SET summary = ? WHERE id = ?', title, second.id)
  assert.equal((await f.review()).recurrent.size, 1)
  const old = await reviewEpisodeSummaries(f.app, f.agent, new Date(+f.at + 20 * day))
  assert.equal(old.read, 0)
  assert.equal(old.recurrent.size, 0)
  f.app.conversations.update(b.id, { tainted: true })
  const excluded = await f.review()
  assert.equal(excluded.read, 0)
  assert.equal(excluded.recurrent.size, 0)

})


test('removing a source turn invalidates its summary evidence even when the episode remains', async t => {
  const f = fixture(t), a = f.chat(), b = f.chat()
  f.skill(a.id)
  f.episode(a.id)
  const second = f.episode(b.id)
  assert.equal((await f.review()).recurrent.size, 1)
  f.app.db.run('DELETE FROM messages WHERE conversation_id = ? AND seq = ?', b.id, second.fromSeq)
  assert.ok(f.app.db.get('SELECT 1 FROM episodes WHERE id = ?', second.id))
  const result = await f.review()
  assert.equal(result.recurrent.size, 0)
  assert.equal(result.read, 0)
})


test('exhausted budget defers archival and the next idle upkeep resumes phase one even between weekly passes', async t => {
  const f = fixture(t), a = f.chat(), b = f.chat()
  const s = f.skill(a.id)
  f.episode(a.id)
  f.episode(b.id)
  f.app.db.setSetting('skills.dailyBudgetUsd', 0)
  const wait = await f.app.skills.curate({ force: true, now: f.at })
  assert.equal(wait.agents.find(line => line.agentId === f.agent.id)?.skipped, 'budget')
  assert.equal(f.app.skills.store.get(s.id)?.state, 'active')
  assert.equal(f.app.db.get('SELECT COUNT(*) AS n FROM episodes WHERE skill_summary_evidence IS NOT NULL')?.n, 0)
  f.restart()
  f.app.db.setSetting('skills.dailyBudgetUsd', 1)
  await f.app.skills.maybeCurate(new Date(+f.at + 100))
  assert.deepEqual(f.app.db.setting('skills.curator.pendingEpisodeReview', []), [])
  assert.equal(f.app.db.get('SELECT COUNT(*) AS n FROM episodes WHERE skill_summary_evidence IS NOT NULL')?.n, 2)
  assert.equal(f.app.skills.store.get(s.id)?.state, 'active')
})

test('legacy source windows with attached files or photos do not qualify', async t => {
  const f = fixture(t), origin = f.chat()
  f.skill(origin.id)
  for (const column of ['images','files']) {
    const room = f.chat()
    const message = f.app.conversations.add(room.id, { role: 'user', source: 'mac', content: title })
    f.app.db.run(`UPDATE messages SET ${column} = ? WHERE seq = ?`, '[{"id":"fixture"}]', message.seq)
    const time = new Date(+f.at - day).toISOString()
    f.app.memory.addEpisode({ conversationId: room.id, agentId: f.agent.id, title, summary: title, fromSeq: message.seq, toSeq: message.seq, startedAt: time, endedAt: time })
  }
  const report = await f.review()
  assert.equal(report.read, 0)
  assert.equal(report.recurrent.size, 0)
})
