/*
 * The worker's protocol without llama.cpp: «ready», then one answer per request, in order. A text decides what it does:
 * «crash» ends the process, «hang» is never answered, «boom» is answered with an error, «slow» takes 400 ms, «net:PORT»
 * tries to reach this Mac's PORT and says whether it could. Each vector has a 1 at a place the text decides and, at 1000,
 * how many texts its request carried. The model file can say «FATAL» (it cannot start) or «NEVER READY».
 */
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
const args = {}
for (let i = 2; i + 1 < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]
const say = (m, then) => process.stdout.write(JSON.stringify(m) + '\n', then)
const model = readFileSync(args.model, 'utf8')
const unit = (at, n) => {
  const v = new Float32Array(1024)
  v[at] = 1
  v[1000] = n
  return Buffer.from(v.buffer).toString('base64')
}
const place = (text) => [...text].reduce((h, c) => (h * 31 + c.codePointAt(0)) % 997, 7)
if (model.includes('FATAL')) say({ fatal: 'no Metal device' }, () => process.exit(1))
else {
  let idle
  const rest = () => {
    clearTimeout(idle)
    idle = setTimeout(() => process.exit(0), Number(args['idle-ms']))
  }
  const reply = async ({ id, texts }) => {
    if (texts.includes('crash')) process.exit(3)
    if (texts.includes('hang')) return
    if (texts.includes('boom')) return say({ id, error: 'boom' })
    if (texts.includes('slow')) await new Promise((r) => setTimeout(r, 400))
    const net = texts.find((t) => t.startsWith('net:'))
    if (net) {
      const reached = await new Promise((r) => {
        const s = connect(Number(net.slice(4)), '127.0.0.1')
        s.on('connect', () => (s.destroy(), r(true)))
        s.on('error', () => r(false))
      })
      return say({ id, vectors: [unit(reached ? 1 : 2, 1)] })
    }
    say({ id, vectors: texts.map((t) => (t ? unit(place(t), texts.length) : null)) })
  }
  if (!model.includes('NEVER READY')) setTimeout(() => say({ ready: { dimensions: 1024, context: Number(args.context) } }), 20)
  let turn = Promise.resolve()
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      rest()
      turn = turn.then(() => reply(JSON.parse(line)))
    })
    .on('close', () => turn.then(() => process.exit(0)))
  rest()
}
