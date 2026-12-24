import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, model } from './support/faro.ts'
import type { ChatRequest } from '../src/providers/types.ts'

const { asksToForget, identityKey, onlyAsksToForget, retracts, sameWho } = await import('../src/memory/sensitive.ts')
const { chunkTranscript, planReflection, takenBack } = await import('../src/memory/reflect.ts')
const { corrections } = await import('../src/memory/snapshot.ts')
const { hashedTerms } = await import('../src/memory/memory.ts')
const { beginnings, stem } = await import('../src/memory/roots.ts')

/*
 * What Faro learns from a talk, what she takes back, and what she asks to forget: decided in code, by what a sentence
 * says and about whom, never by one word in it. People and facts here are fictitious.
 */

const reading = (req: ChatRequest) => /módulo de memoria/.test(req.system ?? '')
const asked = (req: ChatRequest | undefined) => String(req?.messages.at(-1)?.content ?? '')

test('a request to forget is one that says so, not any sentence with «no lo guardes» in it', () => {
  for (const t of [
    'Olvida lo del tiroides y la medicación. No quiero que quede guardado en ningún sitio.', 'Olvídalo, no lo guardes', 'Bórralo de tu memoria, por favor', 'No quiero que recuerdes lo de mi tratamiento',
    "Don't save this in your memory", 'Olvida lo de la levotiroxina, no quiero que lo guardes', 'Esto no lo guardes', 'No quiero que guardes lo de la cena con Laura', 'Que no quede en ningún sitio', 'Lo de la terapia no lo apuntes, por favor',
    'Forget that forever', "don't keep that", 'no guardes nada de eso en tu memoria', 'No apuntes nada de lo que te conté del médico', 'Oye, y no guardes lo del embarazo, que aún no lo sabe nadie', 'I do not want you to remember that', 'Quita lo del médico de tus notas', 'Me han diagnosticado diabetes. No lo guardes.',
  ]) assert.ok(asksToForget(t), t)
  for (const t of [
    'Descarga la captura y mándamela, pero no la guardes en el escritorio', 'No lo apuntes en el calendario todavía, primero dime a qué hora es', 'Renombra los archivos y que no quede ninguno sin fecha', 'No anotes a Marta en la lista de invitados', "Don't save it as a PDF, send me the link",
    'No apuntes la cita del psicólogo en el calendario compartido, ponla en el mío', 'No guardes el recibo de la hipoteca en Descargas, ponlo en Documentos', 'Vale. Ordena las recetas en una carpeta y que no quede ninguna repetida', 'Olvida lo de las pastillas, ya las compré yo', 'No te olvides de la cita del médico', 'Olvídate de comprar el pan',
    'No anotes lo del médico en la agenda compartida', 'Pide cita con el psicólogo y no lo apuntes', 'Descárgala y no la guardes', 'Borra los archivos de la memoria USB', 'No me recuerdes lo del médico hasta mañana', 'Siempre se me olvida regar las plantas', 'Abre el informe del psicólogo, cambia la fecha y no guardes los cambios', "Don't forget to call mom",
  ]) assert.ok(!asksToForget(t), t)
  // With nothing delicate named, what it is about is what she had just said: only when that is all she says.
  for (const t of ['Olvídalo, no lo guardes', 'Esto no lo guardes', "don't keep that", 'No quiero que se quede guardado']) assert.ok(onlyAsksToForget(t), t)
  for (const t of ['Abre el informe, cambia la fecha, no lo guardes', 'Mándame la foto. No la guardes.']) assert.ok(!onlyAsksToForget(t), t)
  for (const [t, how] of [['olvídalo, voy en metro', 'maybe'], ['nevermind, found it', 'maybe'], ['no quiero que guardes eso', 'asked'], ['Siempre se me olvida regar las plantas', undefined], ['Ah, y soy celíaca, que no se te olvide.', undefined]] as const) assert.equal(retracts(t), how, t)
})

test('who she is has one value at a time, and only a sentence that gives the value replaces it', async (t) => {
  const { app } = await boot(t)
  for (const [t1, key] of [['Se llama Lucía', 'nombre'], ['Vive en San Cristóbal de La Laguna', 'ciudad'], ['Tiene 34 años', 'edad'], ['Su cumpleaños es el 3 de mayo', 'cumple'], ['Vive en un piso con dos gatos', undefined], ['Tiene 10 años de experiencia como profesora', undefined], ['Su pareja es vegetariana', undefined], ['Se llama a las reuniones con antelación', undefined]] as const) assert.equal(identityKey(t1), key, t1)
  for (const content of ['Vive en Valencia', 'Vive en un piso con dos gatos', 'Tiene 34 años', 'Tiene 10 años de experiencia como profesora']) app.memory.remember({ content, origin: 'stated' })
  assert.equal(app.memory.list().length, 4)
  app.memory.remember({ content: 'Vive en Lima', origin: 'stated' })
  assert.ok(!app.memory.list().some((m) => m.content === 'Vive en Valencia'))
})

test('forgetting somebody else’s thing keeps hers, and the other way round', async (t) => {
  assert.ok(sameWho('Olvida lo de la alergia de mi madre', 'Su madre es alérgica a los mariscos'))
  assert.ok(!sameWho('Olvida lo de la alergia de mi madre', 'Es alérgica a la penicilina'))
  assert.ok(!sameWho('Olvida lo de mi alergia', 'Su madre es alérgica a los mariscos'))
  const { app, chat } = await boot(t)
  const c = chat('Alergias', ['Soy alérgica a la penicilina', 'Lo tengo en cuenta.', 'Mi madre es alérgica a los mariscos', 'Anotado.'])
  app.memory.remember({ content: 'Es alérgica a la penicilina', kind: 'health', origin: 'stated' })
  app.memory.remember({ content: 'Es alérgica a los mariscos', kind: 'health', origin: 'stated', subject: { relation: 'madre', kind: 'person' } })
  const done = app.memory.forgetAsked(c, 'Olvida lo de la alergia de mi madre, no quiero que lo guardes')
  assert.ok(done)
  assert.deepEqual(app.memory.list().map((m) => m.content), ['Es alérgica a la penicilina'])
})

test('«olvídalo, no lo guardes» takes what she had just told, not what Faro knew from before, and says so', async (t) => {
  const { app, chat, age } = await boot(t)
  const old = app.memory.remember({ content: 'Va a terapia los lunes a las siete', kind: 'health', origin: 'stated' })
  app.db.run('UPDATE memories SET created_at = ? WHERE id = ?', new Date(Date.now() - 20 * 86_400_000).toISOString(), old.id)
  const before = chat('Otra cosa', ['Mi terapia va bien', 'Me alegro.'])
  age(before, 9)
  const c = chat('Hoy', ['¿Qué tiempo hace?', 'Sol.', 'En terapia hemos hablado de mi padre', 'Gracias por contármelo.'])
  const now = app.memory.remember({ content: 'En terapia habla de su padre', kind: 'health', origin: 'stated' })
  const done = app.memory.forgetAsked(c, 'Olvídalo, no lo guardes')!
  assert.ok(done.note.some((l) => /ya tenías un recuerdo/.test(l)), done.note.join('\n'))
  assert.throws(() => app.memory.get(now.id))
  assert.equal(app.memory.get(old.id).content, 'Va a terapia los lunes a las siete')
  // With nothing delicate before it, the agent sees to it.
  const plain = chat('Recados', ['Baja el volumen', 'Hecho.'])
  assert.equal(app.memory.forgetAsked(plain, 'Olvídalo, no lo guardes'), undefined)
})

test('what she forgot does not come back in other words, by a shorter line, nor by the sentence it was learned from', async (t) => {
  const { app } = await boot(t)
  const m = app.memory.remember({ content: 'Trabaja en Editorial Nogal como correctora', kind: 'work', origin: 'stated', evidence: 'trabajo en Editorial Nogal como correctora' })
  app.memory.forget(m.id)
  const again = (content: string, more = {}) => app.memory.remember({ content, origin: 'inferred', ...more })
  for (const said of ['Es correctora en la Editorial Nogal', 'Trabajo en Editorial Nogal', 'Su trabajo: correctora, Editorial Nogal']) assert.throws(() => again(said), /pidió olvidar/, said)
  assert.throws(() => again('Revisa textos para una casa de libros', { evidence: 'trabajo en Editorial Nogal como correctora' }), /pidió olvidar/)
  // Said again by her afterwards, it is hers to keep; and what only shares a word with it was never forgotten.
  assert.ok(again('Trabaja en Editorial Nogal', { saidAt: new Date(Date.now() + 1000).toISOString() }))
  assert.ok(again('Trabaja los sábados en el huerto'))
  // A row kept before the words were compared by their stem still holds.
  app.db.run('DELETE FROM memory_tombstones')
  const { createHash } = await import('node:crypto')
  const old = ['prefiere', 'llamen', 'domingos'].map((w) => createHash('sha256').update(`faro-term:${w}`).digest('hex').slice(0, 16))
  app.db.run('INSERT INTO memory_tombstones (hash, created_at, terms) VALUES (?, ?, ?)', 'x', new Date().toISOString(), JSON.stringify(old))
  assert.ok(app.memory.tombstoned('Prefiere que no la llamen los domingos'))
  assert.ok(!hashedTerms('domingo').some((h) => old.includes(h)))
})

test('«no lo guardes» reaches what she names or had just said, not everything before it', () => {
  const ctx = (texts: string[]) => ({ conversationId: 'cnv_x', kind: 'chat' as const, tainted: false, personTexts: texts, existing: new Map(), taskTitles: [] })
  const fact = (content: string, evidence: string, more = {}) => ({ op: 'add', content, evidence, kind: 'fact', importance: 3, ...more })
  const texts = ['Mi hermana Ana vive en Lima', 'Prefiero el té verde', 'Se va a divorciar', 'No guardes lo de mi hermana']
  const kept = planReflection({ facts: [fact('Su hermana Ana vive en Lima', texts[0]!), fact('Prefiere el té verde', texts[1]!), fact('Su hermana se divorcia', texts[2]!, { sensitive: true })] }, ctx(texts))
  assert.deepEqual(kept.facts.map((f) => (f as any).input.content), ['Prefiere el té verde'])
  // «Olvídalo, voy en metro» drops an errand: what she told before stays.
  const errand = ['Mi oficina está en la calle Olmo', 'Pídeme un taxi a la oficina', 'olvídalo, voy en metro']
  assert.equal(planReflection({ facts: [fact('Su oficina está en la calle Olmo', errand[0]!)] }, ctx(errand)).facts.length, 1)
  // Of what is delicate, nothing is left: neither the sentence nor the run it belongs to.
  assert.deepEqual([...takenBack([{ content: 'Tengo diabetes' }, { content: 'Tomo metformina' }, { content: 'olvídalo, no lo guardes' }]).keys()].sort(), [0, 1, 2])
  // Said again after it, it counts.
  const twice = ['Me mudé a Lima', 'no guardes eso', 'Bueno, sí: me mudé a Lima, apúntalo']
  assert.equal(planReflection({ facts: [fact('Vive en Lima', 'me mudé a Lima')] }, ctx(twice)).facts.length, 1)
})

test('a phone of 256 GB, the drums and a scheduled heating are facts; free space and a task are not', () => {
  const plan = (content: string, taskTitles: string[] = []) => planReflection({ facts: [{ op: 'add', content, evidence: content, kind: 'fact' }] }, { conversationId: 'cnv_x', kind: 'chat', tainted: false, personTexts: [content], existing: new Map(), taskTitles }).facts.length
  for (const t of ['Toca la batería en un grupo de rock', 'Tiene un iPhone de 256 GB', 'Quiere un aviso antes de cada compra', 'Prefiere la calefacción programada a las siete', 'Su coche eléctrico tiene la batería de 60 kWh', 'El último disco de su banda va libre de derechos']) assert.equal(plan(t), 1, t)
  for (const t of ['Tu Mac tiene 9 GB libres', 'El disco de su Mac está casi lleno', 'La batería está al 20 %', 'Tiene un recordatorio programado para el lunes']) assert.equal(plan(t), 0, t)
  assert.equal(plan('Llamar al dentista el lunes por la mañana', ['Llamar al dentista el lunes']), 0)
})

test('every day of a talk is written with it, so «mañana» is counted from when it was said', () => {
  const said = (seq: number, createdAt: string, content: string) => ({ id: `m${seq}`, seq, conversationId: 'c', role: 'user', source: 'mac', hidden: false, content, createdAt }) as any
  const noon = (day: number) => new Date(2026, 11, day, 12).toISOString()
  const [chunk] = chunkTranscript([said(1, noon(20), 'Mañana tengo dentista'), said(2, noon(20), 'A las cinco'), said(3, noon(22), '¿Qué tal hoy?')], { name: 'Faro' })
  assert.match(chunk!.text, /^— .*20.*2026 —\n\nPERSONA: Mañana tengo dentista\n\nPERSONA: A las cinco\n\n— .*22.*2026 —\n\nPERSONA: ¿Qué tal hoy\?$/)
})

test('short errands are read together; what teaches, names a time to come or takes something back is read at once', async (t) => {
  const { app, chat, age } = await boot(t)
  const read = () => model.calls.filter(reading).length
  model.reply = () => '{"facts":[]}'
  const errands = chat('Recados', ['Baja el volumen', 'Hecho.', 'Abre el correo', 'Abierto.'])
  app.db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', new Date(Date.now() - 10 * 60_000).toISOString(), errands)
  await app.reflection.sweep()
  assert.equal(read(), 0)
  age(errands, 1)
  await app.reflection.sweep()
  assert.equal(read(), 1, 'she has been gone a while')
  for (const text of ['A partir de ahora, siempre en euros', 'El jueves viene mi madre a cenar', 'Eso no lo guardes']) {
    const c = chat('Otra', [text, 'Vale.'])
    app.db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', new Date(Date.now() - 10 * 60_000).toISOString(), c)
    const before = read()
    await app.reflection.sweep()
    assert.equal(read(), before + 1, text)
  }
})

test('a reading is given the memories of everything she said, not only of her first words', async (t) => {
  const { app, chat } = await boot(t)
  for (let i = 0; i < 12; i++) app.memory.remember({ content: `Le gusta el pan de la panadería número ${i} del barrio`, origin: 'stated' })
  const job = app.memory.remember({ content: 'Trabaja en Editorial Nogal como correctora', kind: 'work', origin: 'stated' })
  const c = chat('Varias cosas', ['Hoy he comprado pan en la panadería del barrio y estaba buenísimo, el pan de siempre, el de la panadería de la esquina', '¡Qué rico!', 'Ayer empecé a trabajar en Imprenta Alba', '¡Enhorabuena!'])
  model.reply = () => '{"facts":[]}'
  await app.reflection.reflect(c)
  assert.match(asked(model.calls.find(reading)), new RegExp(job.id))
})

test('what she corrects in Memoria while a reading is under way stays as she left it', async (t) => {
  const { app, chat } = await boot(t)
  const m = app.memory.remember({ content: 'Trabaja en Editorial Nogal', kind: 'work', origin: 'stated' })
  const c = chat('Trabajo', ['Ahora trabajo en Editorial Nogal por las mañanas', 'Anotado.'])
  model.reply = (req) => {
    if (!reading(req)) return 'ok'
    app.memory.update(m.id, { content: 'Trabaja en Imprenta Alba desde diciembre' })
    return JSON.stringify({ facts: [{ op: 'supersede', target: m.id, content: 'Trabaja en Editorial Nogal por las mañanas', evidence: 'trabajo en Editorial Nogal por las mañanas', kind: 'work' }] })
  }
  await app.reflection.reflect(c)
  assert.deepEqual(app.memory.list().map((x) => x.content), ['Trabaja en Imprenta Alba desde diciembre'])
})

test('a line that only lost its place in the profile is not told as something that stopped being true', () => {
  const before = '## Preferencias\n- Prefieres el tren al avión\n- Practicas numismática\n- Vives en Lima'
  const after = '## Preferencias\n- Practicas alemán\n- Vives en Arequipa'
  const known = new Set(['Prefieres el tren al avión', 'Practicas numismática'])
  assert.deepEqual(corrections(before, after, (l) => known.has(l)), ['Ya no: Vives en Lima → ahora: Vives en Arequipa', 'Ahora: Practicas alemán'])
})

test('two people with one name are two cards, and a relation that changed is still the same person', async (t) => {
  const { app } = await boot(t)
  app.memory.remember({ content: 'Su hermana Ana cumple años el 14 de marzo', origin: 'stated', subject: { name: 'Ana', relation: 'hermana', kind: 'person' } })
  app.memory.remember({ content: 'Ana, su dentista, pasa consulta los jueves', origin: 'stated', subject: { name: 'Ana', relation: 'dentista', kind: 'person' } })
  app.memory.remember({ content: 'Pablo es arquitecto', origin: 'stated', subject: { name: 'Pablo', relation: 'novio', kind: 'person' } })
  app.memory.remember({ content: 'Pablo y ella se casaron en mayo', origin: 'stated', subject: { name: 'Pablo', relation: 'marido', kind: 'person' } })
  assert.deepEqual(app.memory.entities().map((e) => `${e.name} ${e.relation}`), ['Ana hermana', 'Ana dentista', 'Pablo novio'])
  assert.deepEqual(app.memory.about('mi dentista').facts.map((m) => m.content), ['Ana, su dentista, pasa consulta los jueves'])
  assert.equal(app.memory.about('Ana').facts.length, 2)
})

test('a memory is found by any form of its words, and what both searches find comes first', async (t) => {
  for (const [a, b] of [['vivo', 'vive'], ['vuelo', 'volar'], ['zapatos', 'zapato'], ['pago', 'pagar'], ['trabajando', 'trabaja'], ['duermo', 'dormir'], ['juego', 'jugar'], ['busque', 'buscar']]) assert.equal(stem(a!), stem(b!), `${a} ${b}`)
  for (const [a, b] of [['martes', 'marta'], ['ana', 'ano'], ['vivo', 'vino']]) assert.notEqual(stem(a!), stem(b!), `${a} ${b}`)
  // Every word leaves something to search by, however short: «agua», «algo».
  for (const w of ['agua', 'algo', 'uso', 'ella', 'ir']) assert.ok(beginnings(w).every((b) => b.length >= Math.min(3, w.length)) && beginnings(w).length, w)
  const { app, agent } = await boot(t)
  for (const content of ['Vive en Lima', 'Prefiere volar de día', 'Lleva zapatos del 39', 'Paga el alquiler el día 3', 'Bebe el agua sin gas']) app.memory.remember({ content, origin: 'stated', importance: 4 })
  const first = async (q: string) => (await app.memory.recall(q, agent.id, { limit: 1 } as any))[0]?.content
  assert.equal(await first('¿dónde vivo?'), 'Vive en Lima')
  assert.equal(await first('resérvame un vuelo a Roma'), 'Prefiere volar de día')
  assert.equal(await first('compra unos zapatos'), 'Lleva zapatos del 39')
  assert.equal(await first('¿cuándo pago el alquiler?'), 'Paga el alquiler el día 3')
  assert.equal(await first('pide agua'), 'Bebe el agua sin gas')
})
