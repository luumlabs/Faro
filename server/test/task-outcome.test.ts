import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { cleanupVisualApps, visualApp } from './support/visual-app.ts'
import { connectionFailure } from '../src/services/task-outcome.ts'
import { isVaultSecretText } from '../../shared/vault-chat.ts'

afterEach(cleanupVisualApps)

function setup() {
  const { app, agent, ctx, chat } = visualApp()
  const tasks = app.tasks
  const task = tasks.create({agentId: agent.id, title: 'Resumen', instructions: 'Resume el proyecto',
    schedule: {type:'once',at:new Date(Date.now()+60_000).toISOString()},createdBy:'user',originConversationId:chat.id})
  return { app, tasks, task, ctx, chat }
}

test('bounded retries are stored, cannot be duplicated and end in a single completion', () => {
  const {tasks, task, chat} = setup()
  for(const delay of [60_000,300_000,900_000]) {
    const before = tasks.get(task.id)
    const now = Date.now()
    assert.ok(tasks.retryOnce(before, 'fetch failed'))
    assert.equal(tasks.retryOnce(before, 'fetch failed'),false)
    const after = tasks.get(task.id)
    assert.equal(after.lastOutcome, 'retrying')
    assert.ok(Date.parse(after.nextRunAt!) >= now + delay)
  }
  assert.equal(tasks.retryOnce(tasks.get(task.id), 'fetch failed'), false)
  tasks.ran(task.id,'Listo',chat.id)
  assert.equal(tasks.get(task.id).lastOutcome,'completed')
  assert.equal(tasks.get(task.id).enabled,false)
  assert.ok(!tasks.live().some(t => t.id === task.id))
})

test('a failed one-off is discoverable, with no misleading completion label', async () => {
  const {tasks,task,chat,ctx}=setup()
  tasks.ran(task.id,'Falló: fetch failed',chat.id)
  const { coreTools } = await import('../src/tools/core.ts')
  const list = coreTools.find(t=>t.name==='task_list')! as import('../src/tools/types.ts').Tool
  const answer = (await list.run({},ctx)).content
  assert.match(answer,/fallida/)
  assert.doesNotMatch(answer,/hecha el/)
  assert.equal(tasks.retryOnce(task,'fetch failed'),false)
  assert.ok(connectionFailure(new TypeError('fetch failed')))
  assert.ok(!connectionFailure(new Error('invalid response')))
})

test('mentioning a field or the subject of a search is different from providing a credential',()=>{
  for(const text of ['Actualiza el campo de contraseña en Aula','Revisa mis correos sobre contraseñas.','Update the password field in Aula'])
    assert.equal(isVaultSecretText(text),false,text)
  for(const text of ['Actualiza el campo de contraseña en Aula. Mi contraseña es FakeOnly123!', 'Contraseña: DemoValue2026!','Revisa mis correos sobre contraseñas. Clave: Demo123!'])
    assert.ok(isVaultSecretText(text),text)
})

test('an old attempt cannot overwrite a one-off whose instructions changed', () => {
  const { tasks, task } = setup()
  tasks.update(task.id, { instructions: 'Compara los dos proyectos' })
  assert.equal(tasks.currentOnce(task), false)
  assert.equal(tasks.retryOnce(task, 'fetch failed'), false)
  const replacement = tasks.get(task.id)
  assert.equal(replacement.enabled, true)
  assert.equal(replacement.lastOutcome, null)
  assert.equal(tasks.currentOnce(replacement), true)
})
