import assert from 'node:assert/strict'
import test from 'node:test'

process.env.FARO_DEMO_LANG = 'es'
const { startDemo } = await import('../../scripts/demo/base.ts')
const { SCENES } = await import('../../scripts/demo/scenes.ts')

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

  const { chat } = await says('Necesito una mochila')
  await says('Sí, la Alisio', chat)
  const [asked, ...more] = app.approvals.list('pending')
  assert.equal(more.length, 0)
  assert.match(asked!.title, /64,90|64\.90/)
  assert.equal(app.vault.ledger().filter((entry) => entry.status === 'authorized').length, 0)

  await assert.rejects(fetch('https://faro.example/'), /asks nothing of faro\.example/)
})
