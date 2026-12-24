import assert from 'node:assert/strict'
import test from 'node:test'
import type { Message } from '../src/agents/conversations.ts'
import { until } from './support/wait.ts'

process.env.FARO_DEMO_LANG = 'es'
const { startDemo } = await import('../../scripts/demo/base.ts')
const { SCENES } = await import('../../scripts/demo/scenes.ts')
const { SERVED_AT } = await import('../../scripts/demo/model.ts')
const { bus } = await import('../src/bus.ts')

// `npm run demo` is Faro as it is today with an invented model and an invented web behind it: what it offers to do is
// done by the tools Faro has, with the arguments they take.
test('the demo does everything it says it can do, and stops before paying', async (t) => {
  const demo = await startDemo({ pace: 0 })
  t.after(() => demo.close())
  const { app } = demo, faro = app.agents.main()!
  const says = async (text: string, chat = app.conversations.create(faro.id, 'chat')) => {
    await app.runtime.turn(chat.id, { source: 'mac', text }, { depth: 0 })
    return { chat, messages: app.conversations.messages(chat.id, { limit: 40 }) }
  }

  for (const { ask, steps, say } of SCENES) {
    if (!ask) continue
    const { messages } = await says(ask)
    const done = messages.filter((message) => message.role === 'tool')
    assert.deepEqual(done.map((message) => message.toolName), steps.map((step) => step.tool), ask)
    for (const { content, meta } of done) assert.ok(!meta?.outcome && !/^(?:Error|No pude)/.test(content), content)
    assert.equal(messages.at(-1)!.content, say)
  }

  // She may write twice. While it works, the new thing is answered first and then it ends what it was doing; before it
  // has begun, both have one answer.
  const on = (word: string) => SCENES.find((one) => one.on.test(word))!
  const [car, light] = [on('teleférico'), on('luz')]
  const heard = async (inTheMiddle: boolean) => {
    const { id } = app.conversations.create(faro.id, 'chat')
    const write = (scene: typeof car) => app.runtime.send(id, { source: 'mac', text: scene.ask! })
    const off = bus.subscribe((event) => {
      const kept = event.type === 'message.created' ? event.message as Message : undefined
      if (!inTheMiddle || kept?.conversationId !== id || kept.role !== 'tool') return
      off()
      write(light)
    })
    write(car)
    if (!inTheMiddle) write(light)
    await until(() => !app.runtime.isRunning(id), 10_000, 'the end of the work')
    off()
    return app.conversations.messages(id).filter((message) => message.role === 'assistant' && message.content && !message.hidden).map((message) => message.content)
  }
  assert.deepEqual(await heard(true), [car.steps[0]!.first, light.say, car.say])
  assert.deepEqual(await heard(false), [car.steps[0]!.first, `${car.say}\n\n${light.say}`])

  const { chat } = await says('Necesito una mochila')
  await says('Sí, la Alisio', chat)
  const [asked, ...more] = app.approvals.list('pending')
  assert.equal(more.length, 0)
  assert.match(asked!.title, /64,90|64\.90/)
  assert.equal(app.vault.ledger().filter((entry) => entry.status === 'authorized').length, 0)

  // A chat read before she writes in it asks for one word, and her message does not wait for more.
  const read = await fetch(`${SERVED_AT}/chat/completions`, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: '…' }], tools: [{}], max_tokens: 1 }) })
  assert.equal((await read.text()).match(/"content"/g)?.length, 1)

  await assert.rejects(fetch('https://faro.example/'), /asks nothing of faro\.example/)
})
