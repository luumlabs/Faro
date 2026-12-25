import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BROWSER_STEP_SCHEMA, HANDOFF_WAIT_MS, browserTools, googleNote, withPageNow } from '../src/tools/browser.ts'
import { MAC_STEP_SCHEMA } from '../src/tools/computer.ts'
import { EFFECTS } from '../src/tools/effects.ts'
import { batchTitle, declaredEffect, guardScreenStep, purposeOf } from '../src/agents/step-guards.ts'
import { contextBlock, systemPrompt } from '../src/agents/prompt.ts'
import type { Tool } from '../src/tools/types.ts'

/*
 * Fewer steps for the same web task. Most page readings came right after an action, because actions only said «Ahora
 * en: …»; batches failed for an `efecto` the schema never showed; handoffs held a run for minutes and then sent her a
 * second «Te toca». Now every action returns what changed (or says nothing did), the schemas declare every field, the
 * guide is short and explicit, and a handoff ends the turn after a short wait, once.
 */

const tool = (name: string) => browserTools.find((t) => t.name === name) as Tool<any>
const PAGE = 'https://tienda.example.com/carrito'

function fake(answers: Record<string, any>, extra: Record<string, any> = {}) {
  const calls: { op: string; params: any }[] = []
  const bridge = {
    async call(op: string, params: any) {
      calls.push({ op, params })
      if (op === 'describe') return { tag: 'button', type: 'button', role: 'button', label: 'Añadir', submit: false, sensitive: false, ref: params.ref, url: PAGE, frameUrl: PAGE }
      const a = answers[op]
      return typeof a === 'function' ? a(params) : (a ?? { url: PAGE, title: 'Carrito' })
    },
    ...extra,
  }
  const ctx: any = {
    app: { bridge, vault: { activeAuthorization: () => undefined }, options: { dataDir: '/nonexistent/faro-data' }, activity: { add() {} } },
    agent: { id: 'agt_web', name: 'Web' },
    conversationId: 'cnv_web',
    signal: new AbortController().signal,
    tainted: true,
  }
  return { calls, ctx }
}

const run = async (name: string, a: any, ctx: any) => {
  const t = tool(name)
  return t.run(a, { ...ctx, action: await t.describe(a, ctx) })
}

test('a reference that is gone comes with the page as it is now: one step, not two', async () => {
  // Often, in batches too: the page had re-drawn itself since it was read, the
  // step was refused with «léela otra vez con browser_snapshot», and the agent spent a step doing just that.
  const now = { url: PAGE, title: 'Carrito', text: 'Tu carrito: 2 artículos', elements: '[e9] button "Pagar"' }
  const { ctx, calls } = fake({ snapshot: now })
  const READ_AGAIN = ' Léela otra vez con browser_snapshot y usa las referencias nuevas.'
  const gone = `Error: No encuentro e2076: ya no está en la página (cambió desde tu última lectura).${READ_AGAIN}`
  const shown = await withPageNow(ctx, gone)
  assert.ok(shown.startsWith(`Error: No encuentro e2076: ya no está en la página (cambió desde tu última lectura).\n\nEsta es la página ahora, con sus referencias nuevas:\n\nAhora en: Carrito — ${PAGE}`), shown.slice(0, 200))
  assert.match(shown, /## Texto\nTu carrito: 2 artículos\n\n## Elementos\n\[e9\] button "Pagar"/)
  assert.doesNotMatch(shown, /Léela otra vez/)
  assert.deepEqual(calls.filter((c) => c.op === 'snapshot').map((c) => c.params.full), [true], 'the whole page, not a diff')
  // The page moved on; and half-way through a batch, with what was already done kept in the words.
  const moved = `Error: No encuentro e12: la página cambió (ahora en ${PAGE}) desde tu última lectura.${READ_AGAIN}`
  assert.match(await withPageNow(ctx, moved), /desde tu última lectura\.\n\nEsta es la página ahora/)
  const batch = `Error: Paso 3 (click): No encuentro e12: ya no está en la página (cambió desde tu última lectura).${READ_AGAIN} — antes se hicieron: 1. type e5, 2. click e9`
  const half = await withPageNow(ctx, batch)
  assert.match(half, /^Error: Paso 3 \(click\): No encuentro e12: ya no está en la página \(cambió desde tu última lectura\)\. — antes se hicieron: 1\. type e5, 2\. click e9\n\nEsta es la página ahora/)
  // The other refusals that used to send it to read again: not pressable yet, a frame or a file field that went away.
  assert.match(await withPageNow(ctx, 'Error: e4 está desactivado: la página aún no deja pulsarlo (quizá falta rellenar o elegir algo antes). Léela otra vez con browser_snapshot.'), /^Error: e4 está desactivado: la página aún no deja pulsarlo \(quizá falta rellenar o elegir algo antes\)\.\n\nEsta es la página ahora/)
  for (const went of ['Error: El marco de e7 ya no existe; vuelve a leer la página', 'Error: El campo de archivo desapareció; vuelve a leer la página', 'Error: No encuentro e3; vuelve a leer la página']) {
    assert.match(await withPageNow(ctx, went), /^Error: [^\n;]+\.\n\nEsta es la página ahora, con sus referencias nuevas:\n\nAhora en: Carrito/, went)
  }
  // And the ones the desktop says in the app's language, in both.
  for (const lang of ['es', 'en']) for (const key of ['typingAway', 'typeDisabled']) {
    const words = readFileSync(new URL(`../../desktop/src/i18n/${lang}/agentBrowser.ts`, import.meta.url), 'utf8')
    const said = words.split(`  ${key}: '`)[1]!.split("',\n")[0]!
    assert.match(await withPageNow(ctx, `Error: ${said}`), /^Error: (?:(?!browser_snapshot)[^\n])+\.\n\nEsta es la página ahora, con sus referencias nuevas:\n\nAhora en: Carrito/, said)
  }
  // Any other refusal is as it was (also the ones with no page to read); so is this one when the page cannot be read.
  for (const other of [
    'Error: La página cambió desde que se aprobó; vuelve a leerla',
    'Error: No encuentro el archivo ~/a.pdf',
    'Error: No hay una página abierta: tu ventana del navegador se cerró tras un rato sin usarla. Estabas en https://a.example — ábrela otra vez con browser_open y vuelve a leerla.',
    'Error: Tu persona tiene el control de este navegador. Espera a que te lo devuelva (browser_handoff espera por ti) y vuelve a leer la página.',
  ]) assert.equal(await withPageNow(ctx, other), other)
  const blind = fake({ snapshot: () => { throw new Error('no window') } })
  assert.equal(await withPageNow(blind.ctx, gone), gone)
  // Both places a browser step is refused use it: before it runs (nothing done) and half-way through.
  const runtime = readFileSync(new URL('../src/agents/runtime.ts', import.meta.url), 'utf8')
  assert.equal(runtime.match(/const shown = tool\.group === 'browser' \? await withPageNow\(ctx, refused\)\.catch\(\(\) => refused\) : refused/g)?.length, 2)
  // The desktop still says it in these words (what is matched above).
  for (const ending of ['está desactivado: la página aún no deja pulsarlo (quizá falta rellenar o elegir algo antes). Léela otra vez con browser_snapshot.`', 'ya no existe; vuelve a leer la página`', "'El campo de archivo desapareció; vuelve a leer la página'", '; vuelve a leer la página`']) assert.ok(readFileSync(new URL('../../desktop/src/agent-browser.ts', import.meta.url), 'utf8').includes(ending), ending)
  const desktop = readFileSync(new URL('../../desktop/src/agent-browser.ts', import.meta.url), 'utf8')
  assert.match(desktop, /`No encuentro \$\{ref\}: ya no está en la página \(cambió desde tu última lectura\)\. Léela otra vez con browser_snapshot y usa las referencias nuevas\.`/)
  assert.match(desktop, /`No encuentro \$\{ref\}: la página cambió \(ahora en \$\{wc!\.getURL\(\)\.slice\(0, 200\)\}\) desde tu última lectura\. Léela otra vez con browser_snapshot y usa las referencias nuevas\.`/)
})

test('every action returns what changed on the page: no browser_snapshot after a click, a key or typing', async () => {
  const diff = { url: PAGE, title: 'Carrito', diff: '~ [e4] button "Añadir" (desactivado)\n+ texto: «Añadido al carrito»' }
  const { ctx, calls } = fake({ snapshot: diff, click: { url: PAGE, title: 'Carrito' } })
  for (const [name, a] of [
    ['browser_click', { ref: 'e4', efecto: 'organizar', para_que: 'Añadir al carrito' }],
    ['browser_type', { ref: 'e2', text: '2' }],
    ['browser_key', { key: 'Tab' }],
    ['browser_select', { ref: 'e3', option: 'M' }],
    ['browser_scroll', { direction: 'down' }],
    ['browser_back', {}],
  ] as const) {
    const before = calls.length
    const r = await run(name, a, ctx)
    assert.match(r.content, /## Cambios[\s\S]*Añadido al carrito/, name)
    assert.ok(calls.slice(before).some((c) => c.op === 'snapshot'), `${name} reads the page after acting`)
  }
  // Selecting still says what was chosen first.
  const sel = fake({ select: { url: PAGE, title: 'Carrito', selected: 'M' }, snapshot: diff })
  assert.match((await run('browser_select', { ref: 'e3', option: 'M' }, sel.ctx)).content, /^Elegido «M»\. /)
})

test('an unchanged action is unverified and requires observation before another write', async () => {
  const { ctx } = fake({ snapshot: { url: PAGE, title: 'Carrito', unchanged: true } })
  const r = await run('browser_click', { ref: 'e4', efecto: 'navegar', para_que: 'Ver el carrito' }, ctx)
  assert.match(r.content, /La página no cambió tras el clic\. Esto no confirma[\s\S]*comprueba si ya se realizó/)
  assert.equal(r.outcome, 'unverified')
  const b = await run('browser_actions', { steps: [{ action: 'click', ref: 'e4', efecto: 'navegar', para_que: 'Ver' }] }, ctx)
  assert.match(b.content, /La página no cambió con estos pasos/)
  // A click the browser could only make by script is said after the reading, with what to try next; a real one says nothing.
  const scripted = fake({ click: { url: PAGE, title: 'Carrito', trusted: false }, snapshot: { url: PAGE, title: 'Carrito', unchanged: true } })
  assert.match((await run('browser_click', { ref: 'e4', efecto: 'navegar', para_que: 'Ver' }, scripted.ctx)).content, /Ojo: no pude pulsarlo con un clic de verdad[\s\S]*pulsa por x\/y/)
  const real = fake({ click: { url: PAGE, title: 'Carrito', trusted: true }, snapshot: { url: PAGE, title: 'Carrito', unchanged: true } })
  assert.doesNotMatch((await run('browser_click', { ref: 'e4', efecto: 'navegar', para_que: 'Ver' }, real.ctx)).content, /por script/)
  // A click by coordinates says what was under the point, in one line, so the agent sees whether it hit.
  const pointed = fake({ clickAt: { url: PAGE, title: 'Carrito', under: 'button\n«Añadir   al carrito»' }, snapshot: { url: PAGE, title: 'Carrito', unchanged: true } })
  assert.match((await run('browser_click', { x: 120, y: 80, efecto: 'navegar', para_que: 'Añadir' }, pointed.ctx)).content, /Bajo ese punto había: button «Añadir al carrito»\./)
})

test('a new page after an action comes whole; scrolling where nothing moves says so without reading again', async () => {
  const { ctx, calls } = fake({ snapshot: { url: 'https://tienda.example.com/pago', title: 'Pago', text: 'Total 34,90 €', elements: '[e9] button "Pagar"' } })
  const r = await run('browser_click', { ref: 'e4', efecto: 'navegar', para_que: 'Ir a pagar' }, ctx)
  assert.match(r.content, /Ahora en: Pago[\s\S]*## Texto\nTotal 34,90 €[\s\S]*\[e9\] button "Pagar"/)
  const stuck = fake({ scroll: { url: PAGE, title: 'Carrito', moved: false } })
  const s = await tool('browser_scroll').run({ direction: 'down' }, stuck.ctx)
  assert.match(s.content, /No se movió: ya estás al final/)
  assert.equal(stuck.calls.filter((c) => c.op === 'snapshot').length, 0)
  assert.ok(calls.length)
})

test('Google refusing embedded sign-in is said at once, with what works instead (no handoff)', async () => {
  const blocked = { url: 'https://accounts.google.com/v3/signin/rejected?x=1', title: 'Iniciar sesión', text: 'No se pudo iniciar sesión\nEste navegador o esta aplicación pueden no ser seguros.', elements: '' }
  assert.match(googleNote(blocked), /Google no deja iniciar sesión desde el navegador de Faro[\s\S]*conexión de Google/)
  assert.equal(googleNote({ url: 'https://ejemplo.com/', text: 'Este navegador o esta aplicación pueden no ser seguros' }), '', 'only on Google')
  const { ctx } = fake({ snapshot: blocked })
  assert.match((await run('browser_click', { ref: 'e2', efecto: 'entrar', para_que: 'Entrar' }, ctx)).content, /^Google no deja iniciar sesión/)
})

test('schemas: every step field is declared, `efecto` with its enum (no more «Falta efecto» from a hidden field)', () => {
  const props = BROWSER_STEP_SCHEMA.properties as Record<string, any>
  for (const k of ['action', 'ref', 'text', 'submit', 'append', 'key', 'option', 'direction', 'pages', 'seconds', 'efecto', 'para_que']) assert.ok(props[k], k)
  assert.deepEqual(props.efecto.enum, [...EFFECTS])
  const items = (tool('browser_actions').parameters as any).properties.steps.items
  assert.equal(items, BROWSER_STEP_SCHEMA)
  const mac = MAC_STEP_SCHEMA.properties as Record<string, any>
  for (const k of ['action', 'element', 'x', 'y', 'text', 'value', 'key', 'path', 'direction', 'seconds']) assert.ok(mac[k], k)
  assert.ok(mac.action.enum.includes('click') && mac.action.enum.includes('menu'))
})

test('what the agent says once for a whole group is what its steps do, where one has to say it and does not', async () => {
  // It writes `efecto` and `para_que` there as in mac_actions, and the group was refused with «Falta «efecto»».
  const { ctx } = fake({})
  const group = tool('browser_actions')
  const keys = [{ action: 'key', key: 'Tab' }, { action: 'key', key: 'Enter' }]
  const filed = await group.describe({ steps: keys, efecto: 'organizar', para_que: 'Archivar el correo' }, ctx)
  assert.deepEqual([filed.tier, filed.category], [1, 'browser'])
  const press = { action: 'click', ref: 'e4' }
  const sent = await group.describe({ steps: [press], efecto: 'enviar' }, ctx)
  assert.deepEqual([sent.tier, sent.category], [2, 'browser_submit'], 'judged for what it said')
  // Said of the whole and not of the step, it is worth the stronger of the two; paying goes on its own.
  const both = await group.describe({ steps: [{ ...press, efecto: 'navegar', para_que: 'Seguir' }], efecto: 'enviar' }, ctx)
  assert.deepEqual([both.tier, both.category, both.domain], [2, 'browser_submit', 'tienda.example.com'])
  assert.match(both.details.Efecto!, /envía|enviar|llega/i, 'and she reads why it asks')
  await assert.rejects(async () => group.describe({ steps: [{ ...press, efecto: 'navegar' }], efecto: 'pagar' }, ctx), /Los pagos van en su propio paso/)
  // One that only fills or moves needs no word, and sends nothing whatever was said; nothing said anywhere is refused.
  assert.equal((await group.describe({ steps: [{ action: 'type', ref: 'e2', text: 'Lima' }], efecto: 'pagar' }, ctx)).tier, 1)
  assert.equal((await group.describe({ steps: [{ action: 'type', ref: 'e2', text: 'Lima' }, { action: 'key', key: 'shift+tab' }], efecto: 'enviar' }, ctx)).tier, 1)
  assert.equal((await group.describe({ steps: [{ action: 'type', ref: 'e2', text: 'Lima', submit: true }], efecto: 'enviar' }, ctx)).tier, 2)
  for (const steps of [[press], keys]) await assert.rejects(async () => group.describe({ steps }, ctx), /Falta «efecto»/)
  await assert.rejects(async () => group.describe({ steps: [press], efecto: 'pulsar' }, ctx), /Falta «efecto»/)
  // What the whole did is never less than what one of its steps did.
  const send = { action: 'click', ref: 'e4', efecto: 'enviar', para_que: 'Enviar la solicitud otra vez' }
  assert.equal(declaredEffect({ efecto: 'navegar', steps: [press, send] }), 'enviar')
  assert.equal(declaredEffect({ efecto: 'organizar', steps: [press, { action: 'type' }] }), 'organizar')
  assert.equal(declaredEffect({ efecto: 'navegar', steps: [{ action: 'type' }, { action: 'key' }] }), 'navegar', 'an address typed and entered')
  assert.equal(declaredEffect({ efecto: 'enviar' }), 'enviar')
  // Its title: the purpose of the most consequential step, or the one of the whole.
  assert.equal(batchTitle({ efecto: 'organizar', para_que: 'Archivar el correo', steps: keys }, '2 pasos'), 'Archivar el correo (2 pasos)')
  assert.equal(batchTitle({ para_que: 'Rellenar la solicitud', steps: [{ action: 'type' }, send] }, '2 pasos'), 'Enviar la solicitud otra vez (2 pasos)')
  assert.equal(batchTitle({ steps: keys }, '2 pasos'), '2 pasos')
  assert.equal(purposeOf({ para_que: 'Terminar', steps: [press, send] }).includes('otra vez'), true, 'that it repeats on purpose may be said in either place')
  // And a step that failed is told by the same word: a send that may have gone out is not «nothing was reached».
  const failing = fake({ click: () => { throw new Error('sin respuesta') } })
  const types = { action: 'type', ref: 'e2', text: 'Lima' }
  for (const [one, efecto, reached] of [[press, 'enviar', true], [press, 'navegar', false], [{ ...press, efecto: 'navegar', para_que: 'Seguir' }, 'enviar', true], [types, 'enviar', false]] as const) {
    const step: any = {}
    const a = { steps: [one], efecto }
    ;(failing.ctx.app.bridge as any).call = async (op: string, params: any) => {
      if (['click', 'type', 'fill'].includes(op)) { step.reached = true; throw new Error('sin respuesta') }
      return op === 'describe' ? { tag: 'button', role: 'button', label: 'Seguir', sensitive: false, ref: params.ref, url: PAGE } : { url: PAGE, title: 'Carrito' }
    }
    await assert.rejects(async () => group.run(a, { ...failing.ctx, step, action: await group.describe(a, failing.ctx) }), /Paso 1 \((click|type)\): sin respuesta/)
    assert.equal(!!step.reached, reached, `${one.action}, ${efecto}`)
  }
})

test('a group may go through a menu it read before: what is not there yet is judged as it was, and looked at again at its turn', async () => {
  // Its options and its form are drawn each time it opens. It had read them all, and doing it again took five calls.
  const drawn: Record<string, any> = {
    e1: { tag: 'button', role: 'button', label: 'Más opciones' },
    e2: { tag: 'button', role: 'menuitem', label: 'Cambiar nombre' },
    e3: { tag: 'input', role: 'textbox', label: 'Nombre nuevo' },
    e4: { tag: 'button', role: 'button', label: 'Guardar' },
  }
  const setup = (els = drawn, text = '') => {
    const f = fake({ snapshot: { url: PAGE, title: 'Lista', diff: '~ [e1] button "Más opciones"' } })
    const asked: string[] = []
    let open = false
    f.ctx.app.bridge.call = async (op: string, params: any) => {
      f.calls.push({ op, params })
      if (op === 'text') return { url: PAGE, text }
      if (op === 'click' && params.ref === 'e1') open = true
      if (op !== 'describe') return op === 'snapshot' ? { url: PAGE, title: 'Lista', diff: '~ [e1] button "Más opciones"' } : { url: PAGE, title: 'Lista' }
      asked.push(params.ref + (params.later ? ' antes' : params.wait ? ' a su turno' : ''))
      const there = params.ref === 'e1' || open
      if (!els[params.ref] || (!there && !params.later)) throw new Error(`No encuentro ${params.ref}: ya no está en la página`)
      return { type: '', submit: false, sensitive: false, ...els[params.ref], ...(there ? {} : { later: true, sensitive: false }), ref: params.ref, url: PAGE, frameUrl: PAGE }
    }
    return { ...f, asked }
  }
  const steps = [
    { action: 'click', ref: 'e1', efecto: 'navegar', para_que: 'Abrir el menú' },
    { action: 'click', ref: 'e2', efecto: 'navegar', para_que: 'Abrir el formulario' },
    { action: 'type', ref: 'e3', text: 'Segunda' },
    { action: 'click', ref: 'e4', efecto: 'organizar', para_que: 'Guardar el nombre' },
  ]
  const did = (calls: { op: string; params: any }[]) => calls.filter((c) => c.op === 'click' || c.op === 'type' || c.op === 'fill').map((c) => `${c.op} ${c.params.ref}`)
  const f = setup()
  const action = await tool('browser_actions').describe({ steps }, f.ctx)
  assert.match(action.details.Pasos!, /«Más opciones»[\s\S]*«Cambiar nombre»[\s\S]*«Nombre nuevo»[\s\S]*«Guardar»/, 'she sees what each step presses')
  assert.deepEqual(f.asked, ['e1', 'e2 antes', 'e3 antes', 'e4 antes'], 'the first one has to be there')
  assert.deepEqual(did(f.calls), [])
  const r = await tool('browser_actions').run({ steps }, { ...f.ctx, action })
  assert.match(r.content, /^Inputs enviados: 1\. click e1, 2\. click e2, 3\. type e3, 4\. click e4\./)
  assert.deepEqual(did(f.calls), ['click e1', 'click e2', 'type e3', 'click e4'])
  assert.deepEqual(f.asked.filter((x) => x.endsWith('a su turno')), ['e2 a su turno', 'e3 a su turno', 'e4 a su turno'])
  // A submenu that opens with the mouse over it, a list to scroll in: also given their moment.
  const submenu = setup()
  await run('browser_actions', { steps: [steps[0], { action: 'hover', ref: 'e2' }, { action: 'scroll', ref: 'e3' }] }, submenu.ctx)
  assert.deepEqual(submenu.asked, ['e1', 'e1', 'e1', 'e2 a su turno', 'e3 a su turno'])
  // One that was never read, or that has to be there from the start: nothing is pressed.
  for (const wrong of [[steps[0], { ...steps[1], ref: 'e99' }], steps.slice(1)]) {
    const w = setup()
    await assert.rejects(async () => run('browser_actions', { steps: wrong }, w.ctx), /No encuentro e/)
    assert.deepEqual(did(w.calls), [])
  }
  // A secret's field is written in only when it was judged as one: this one was judged before it was there.
  const secret = setup({ ...drawn, e3: { ...drawn.e3, type: 'password', sensitive: true } })
  await assert.rejects(async () => run('browser_actions', { steps }, secret.ctx), /^Error: Paso 3 \(type\): Ese campo es de una contraseña[\s\S]*en su propio paso[\s\S]*antes se hicieron: 1\. click e1, 2\. click e2$/)
  assert.deepEqual(did(secret.calls), ['click e1', 'click e2'])
  // A purchase hidden in the menu is refused before anything is pressed, by the name it was read with.
  const buys = { ...drawn, e2: { tag: 'button', role: 'menuitem', label: 'Comprar ahora' } }
  const shop = setup(buys, 'Taza azul 19,99 €')
  const judged = await tool('browser_actions').describe({ steps }, shop.ctx)
  await assert.rejects(async () => guardScreenStep(shop.ctx, tool('browser_actions'), { steps }, judged), /«Comprar ahora» completa una compra/)
  await assert.rejects(async () => tool('browser_actions').run({ steps }, { ...shop.ctx, action: judged }), /Paso 2 \(click\): «Comprar ahora» completa una compra/)
  assert.deepEqual(did(shop.calls), ['click e1'])
  // Opened on a password manager, what a menu holds is not judged from memory: a password may be its whole name.
  const vault = setup()
  const { call } = vault.ctx.app.bridge
  vault.ctx.app.bridge.call = async (op: string, params: any) => ({ ...(await call(op, params)), url: 'https://pass.proton.me/u/0/share/x' })
  await assert.rejects(async () => run('browser_actions', { steps }, vault.ctx), /^Error: e2 aún no está en la página, y en un gestor de contraseñas/)
  assert.deepEqual(did(vault.calls), [])
  // Nor are the figures of what it presses there kept to compare: they may be a password's.
  const secrets = fake({ snapshot: { url: 'https://pass.proton.me/u/0/share/x', title: 'Pass', text: '', elements: '' } })
  secrets.ctx.app.bridge.call = async (op: string, params: any) => ({ url: 'https://pass.proton.me/u/0/share/x', title: 'Pass', text: '', ...(op === 'describe' ? { tag: 'button', role: 'button', sensitive: false, label: 'Contraseña Luna-7421', words: 'Contraseña Luna-7421', figures: '7421', ref: params.ref } : {}) })
  const kept = await tool('browser_actions').describe({ steps: [{ action: 'click', ref: 'e1', efecto: 'organizar', para_que: 'Copiar' }] }, secrets.ctx)
  assert.doesNotMatch(JSON.stringify(kept), /7421/)
})

test('a grouped press is of what was judged: another day, price or count at its turn is not pressed', async () => {
  // The desktop knows an element again by its words, whatever its figures are by then («Enviar a 3 personas» and 120).
  const world = (was: any, now: any, there = false) => {
    const f = fake({})
    let open = false
    f.ctx.app.bridge.call = async (op: string, params: any) => {
      f.calls.push({ op, params })
      if (op === 'click' && params.ref === 'e1') open = true
      if (op !== 'describe') return { url: PAGE, title: 'Lista', text: 'Lista', diff: '~ [e1] button "Abrir"' }
      const el = params.ref === 'e1' ? { label: 'Abrir' } : params.ref === 'e3' ? { label: 'Reservar' } : open ? now : was
      return { tag: 'button', role: 'button', sensitive: false, ...el, ...(params.ref !== 'e1' && !open && !there ? { later: true } : {}), ref: params.ref, url: PAGE, frameUrl: PAGE }
    }
    return f
  }
  const pressed = async (efecto: string, was: any, now: any, { there = false, then }: { there?: boolean; then?: string } = {}) => {
    const w = world(was, now, there)
    const press = (ref: string, efecto: string) => ({ action: 'click', ref, efecto, para_que: 'Seguir' })
    const said = await run('browser_actions', { steps: [press('e1', 'navegar'), press('e2', efecto), ...(then ? [press('e3', then)] : [])] }, w.ctx).then(() => '', (e: Error) => e.message)
    assert.deepEqual(['e2', 'e3'].map((ref) => w.calls.some((c) => c.op === 'click' && c.params.ref === ref)), [!said, !said && !!then], said)
    return said
  }
  const label = (l: string) => ({ label: l })
  for (const [was, now] of [['Enviar a 3 personas', 'Enviar a 120 personas'], ['lunes 14 de diciembre', 'lunes 21 de diciembre'], ['Mañana, 9,99 €', 'Mañana, 49,99 €'], ['Eliminar', 'Eliminar 120 elementos']]) {
    const said = await pressed('enviar', label(was!), label(now!))
    assert.ok(said.startsWith(`Paso 2 (click): e2 dice ahora «${now}», otra cifra que al revisar los pasos: no lo pulsé.`), said)
    assert.match(said, /Léela otra vez con browser_snapshot y usa las referencias nuevas\. — antes se hicieron: 1\. click e1$/, 'and the page comes with it')
    assert.ok(await pressed('navegar', label(was!), label(now!), { then: 'enviar' }), 'chosen on the way to what is sent')
    // Where nothing is changed, what it opened is read next: a count that moved is no reason to stop.
    assert.equal(await pressed('navegar', label(was!), label(now!), { then: 'buscar' }), '')
  }
  // The same figures, or other words: pressed. So is one that was there to be judged and only leads somewhere, whose count moves with the steps before it.
  assert.equal(await pressed('enviar', label('Enviar a 3 personas'), label('Enviar a  3 personas ahora')), '')
  assert.equal(await pressed('buscar', label('Mostrar 512 resultados'), label('Mostrar 45 resultados'), { there: true, then: 'organizar' }), '')
  assert.match(await pressed('borrar', label('Eliminar (0)'), label('Eliminar (2)'), { there: true }), /otra cifra/)
  // What it is known by is its name, however the page gives it: a box is called by what is written next to it.
  assert.equal(await pressed('navegar', label('3 estrellas'), { label: 'stars', words: '3 estrellas' }, { then: 'enviar' }), '')
  assert.match(await pressed('navegar', label('3 estrellas'), { label: 'stars', words: '4 estrellas' }, { then: 'enviar' }), /otra cifra/)
  // Whatever of it does not fit in its name, in the desktop's own count.
  const plan = { label: 'Plan Familiar para seis personas con llamadas, mensajes y datos en todos los' }
  assert.match(await pressed('navegar', { ...plan, figures: '24 9 99' }, { ...plan, figures: '24 49 99' }, { then: 'enviar' }), /otra cifra/)
  // What is chosen to be sent counts though it was there to be judged.
  assert.match(await pressed('escribir', label('Mañana, 9,99 €'), label('Mañana, 49,99 €'), { there: true, then: 'enviar' }), /otra cifra/)
  // The system's file chooser is as far out of its reach in a group as alone.
  assert.match(await pressed('navegar', label('Adjuntar'), { label: 'Adjuntar', file: true }), /abre el selector de archivos del sistema[\s\S]*browser_upload con e2/)
})

test('one pressed again in the same group says by then what its first press did: it is pressed', async () => {
  const f = fake({})
  let guests = 1
  f.ctx.app.bridge.call = async (op: string, params: any) => {
    f.calls.push({ op, params })
    if (op === 'describe') return { tag: 'button', role: 'button', sensitive: false, label: params.ref === 'e1' ? `Añadir huésped (${guests})` : 'Pedir la mesa', ref: params.ref, url: PAGE, frameUrl: PAGE }
    if (op === 'click' && params.ref === 'e1') guests++
    return { url: PAGE, title: 'Mesa', text: 'Mesa', diff: `~ [e1] button "Añadir huésped (${guests})"` }
  }
  const more = { action: 'click', ref: 'e1', efecto: 'organizar', para_que: 'Añadir un huésped' }
  await run('browser_actions', { steps: [more, more, { action: 'click', ref: 'e2', efecto: 'enviar', para_que: 'Pedir la mesa' }] }, f.ctx)
  assert.deepEqual([guests, f.calls.filter((c) => c.op === 'click').length], [3, 3])
})

test('a point of the picture in a group is pressed only while what is there is what was judged', async () => {
  const at = async (was: any, now: any) => {
    const f = fake({})
    let open = false
    f.ctx.app.bridge.call = async (op: string, params: any) => {
      f.calls.push({ op, params })
      if (op === 'click') open = true
      if (op === 'describe' || op === 'describeAt') return { tag: 'button', role: 'button', sensitive: false, ...(op === 'describe' ? { label: 'Abrir' } : open ? now : was), ref: params.ref, url: PAGE, frameUrl: PAGE }
      return { url: PAGE, title: 'Mapa', diff: '~ [e1] button "Abrir"' }
    }
    const steps = [{ action: 'click', ref: 'e1', efecto: 'navegar', para_que: 'Abrir' }, { action: 'click', x: 40, y: 60.4, efecto: 'navegar', para_que: 'Elegir el sitio' }]
    const said = await run('browser_actions', { steps }, f.ctx).then(() => '', (e: Error) => e.message)
    assert.equal(f.calls.some((c) => c.op === 'clickAt'), !said, said)
    return said
  }
  const seat = { tag: 'g', label: 'Butaca 12' }
  assert.equal(await at(seat, seat), '')
  // A drawing that says nothing of itself is known by what it is.
  assert.equal(await at({ tag: 'canvas', label: '' }, { tag: 'canvas', label: '' }), '')
  for (const [was, now] of [[seat, { tag: 'g', label: 'Butaca 13' }], [seat, { tag: 'div', label: 'Aceptar todo' }], [{ tag: 'canvas', label: '' }, seat]])
    assert.match(await at(was, now), new RegExp(`^Paso 2 \\(click\\): en 40, 60 hay ahora «${now!.label}», y al revisar los pasos era «${was!.label || 'canvas'}»: no lo pulsé\\.`))
  // A secret's field and the system's file chooser, neither at its turn nor when it is judged.
  for (const [there, why] of [[{ ...seat, sensitive: true }, /campo de contraseña, código o tarjeta/], [{ ...seat, file: true }, /abre el selector de archivos del sistema/]] as const) {
    assert.match(await at(seat, there), why)
    assert.match(await at(there, there), why)
    const alone = fake({ describeAt: { ...there, url: PAGE, frameUrl: PAGE } })
    await assert.rejects(async () => run('browser_click', { x: 40, y: 60, efecto: 'navegar', para_que: 'Elegir el sitio' }, alone.ctx), why)
  }
})

test('click by x/y on the last screenshot: judged on what the page has there, sent as a real click there', async () => {
  const { ctx, calls } = fake({
    describeAt: { tag: 'div', role: 'generic-clickable', label: 'Hotel Mirador', sensitive: false, url: PAGE, frameUrl: PAGE },
    clickAt: { url: PAGE, title: 'Hotel' },
    snapshot: { url: PAGE, title: 'Hotel', diff: '+ [e30] heading 1 "Hotel Mirador"' },
  })
  const a = { x: 412, y: 233.6, efecto: 'navegar', para_que: 'Abrir el hotel' }
  const action = await tool('browser_click').describe(a, ctx)
  assert.equal(action.details.Elemento, 'Hotel Mirador')
  assert.equal(action.details.Punto, '412, 234')
  const r = await tool('browser_click').run(a, { ...ctx, action })
  assert.deepEqual({ x: calls.find((c) => c.op === 'clickAt')!.params.x, y: calls.find((c) => c.op === 'clickAt')!.params.y }, { x: 412, y: 234 })
  assert.match(r.content, /Hotel Mirador/)
  // Never on a secret field, and never a CAPTCHA.
  const secret = fake({ describeAt: { tag: 'input', type: 'password', label: 'Contraseña', sensitive: true, url: PAGE, frameUrl: PAGE } })
  await assert.rejects(async () => tool('browser_click').describe(a, secret.ctx), /contraseña, código o tarjeta/)
  const captcha = fake({ describeAt: { tag: 'iframe', label: 'reCAPTCHA', sensitive: false, url: PAGE, frameUrl: 'https://www.google.com/recaptcha/api2/anchor' } })
  await assert.rejects(async () => tool('browser_click').describe(a, captcha.ctx), /CAPTCHA/)
  await assert.rejects(async () => tool('browser_click').describe({ x: -3, y: 2, efecto: 'navegar', para_que: 'x' }, ctx), /píxeles/)
})

function handoffCtx(held?: { reason: string }) {
  const ops: string[] = []
  const notices: any[] = []
  const waits: number[] = []
  const bridge = {
    async call(op: string) {
      ops.push(op)
      if (op === 'location') return { url: 'https://banco.example.pe/login', title: 'Banco', documentId: 'bank-document' }
      if (op === 'takeover') return { controlId: 'bank-control' }
      return { ok: true }
    },
    handoff() {},
    control: () => held ? { ...held, controlId: 'held-control' } : undefined,
    async waitForHandback(_k: string, ms: number) {
      waits.push(ms)
      return 'timeout'
    },
  }
  const ctx: any = {
    // Careful: there the agent hands the window over for any reason (whole-mac.ts checkHandoff).
    app: { bridge, notifications: { send: (n: any) => notices.push(n) }, db: { setting: (k: string, d: unknown) => (k === 'autonomy' ? 'ask' : d), all: () => [] } },
    agent: { id: 'agt_web', name: 'Web' },
    conversationId: 'cnv_banco',
    signal: new AbortController().signal,
    action: { domain: 'banco.example.pe', details: {} },
    tainted: false,
  }
  return { ctx, ops, notices, waits }
}

test('handoff: a short wait, then the turn ends (endTurn) and her «Listo, sigue» continues it later', async () => {
  const h = handoffCtx()
  const r = await tool('browser_handoff').run({ reason: 'Escribe el código que te llegó' }, h.ctx)
  assert.equal(r.endTurn, true)
  assert.match(r.content, /todavía lo tiene[\s\S]*Termina tu turno ahora, sin más herramientas[\s\S]*«Listo, sigue»/)
  assert.ok(h.waits[0]! <= HANDOFF_WAIT_MS && h.waits[0]! >= 30_000, `waited ${h.waits[0]} ms`)
  assert.ok(HANDOFF_WAIT_MS >= 60_000 && HANDOFF_WAIT_MS <= 90_000)
  assert.equal(h.ops.filter(op => op === 'takeover').length, 1)
  assert.equal(h.notices.length, 1)
})

test('handoff: a second one while she still holds the window from the first sends no second «Te toca»', async () => {
  const h = handoffCtx({ reason: 'handoff' })
  const r = await tool('browser_handoff').run({ reason: 'Escribe el código' }, h.ctx)
  assert.equal(h.notices.length, 0, 'no second notice')
  assert.deepEqual(h.ops, [], 'the Mac window is not brought forward again')
  assert.equal(r.endTurn, true)
  // She already took it herself: wait on her current lease without another notice.
  const took = handoffCtx({ reason: 'person' })
  await tool('browser_handoff').run({ reason: 'Inicia sesión' }, took.ctx)
  assert.equal(took.notices.length, 0)
  assert.equal(took.ops.filter(op => op === 'takeover').length, 0)
})

test('descriptions: nothing is shown before a handoff; the guide requires evidence and does not promise availability', () => {
  assert.match(tool('browser_handoff').description, /ya se ve en la conversación/)
  assert.match(tool('browser_handoff').description, /termina tu turno con una frase[\s\S]*«Listo, sigue»/)
  const app: any = { plugins: { skills: () => [] }, policy: { forAgent: () => '# Permisos' }, agents: { list: () => [] } }
  const agent: any = { id: 'a', name: 'Faro', role: 'main', persona: '', tools: [] }
  const t = (name: string, group: string) => ({ name, group }) as any
  const web = systemPrompt(app, agent, [t('browser_open', 'browser'), t('browser_click', 'browser')], '', '')
  assert.match(web, /# Using the web and the Mac[\s\S]*Actions read the page after acting/)
  assert.doesNotMatch(web, /vuelve a leer\./, 'the old «→ vuelve a leer» is gone')
  assert.doesNotMatch(web, /On the Mac, mac_ui first/, 'no Mac rule without the Mac')
  const mac = systemPrompt(app, agent, [t('mac_ui', 'mac')], '', '')
  assert.match(mac, /On the Mac, mac_ui first/)
  assert.doesNotMatch(mac, /browser_wait/)
  assert.doesNotMatch(systemPrompt(app, agent, [t('memory_search', 'memory')], '', ''), /Usar la web y el Mac/)
})

test('the Mac line goes in the turn context only when there is one', () => {
  const base = { source: 'mac', memories: [], pendingApprovals: 0 }
  const note = 'Mac: falta Accesibilidad. Abrir apps sí funciona; leer y pulsar dentro, no. Ya se le pidió: no lo intentes ni lo pidas.'
  assert.match(contextBlock({ ...base, macNote: note }), /Canal: Mac\nMac: falta Accesibilidad/)
  assert.doesNotMatch(contextBlock(base), /Accesibilidad/)
  assert.doesNotMatch(contextBlock({ ...base, macNote: '  ' }), /\n\n/)
})

test('controls that read the same are told with the record each is in, whose words are never taken for theirs', async () => {
  const elements = '[e1] heading 1 "Hilo"\n[e2] button "Responder"\n  [f1:e3] button "Responder"\n[e4] link "Más" → /mas'
  const records = { e2: 'Ana: me salió un captcha', 'f1:e3': 'Luis: a mí también' }
  const whole = await run('browser_snapshot', { full: true }, fake({ snapshot: { url: PAGE, title: 'Hilo', text: 'Hilo', elements, records } }).ctx)
  assert.match(whole.content, /\[e1\] heading 1 "Hilo"\n\[e2\] button "Responder" · Ana: me salió un captcha\n {2}\[f1:e3\] button "Responder" · Luis: a mí también\n\[e4\] link "Más" → \/mas$/)
  assert.equal(whole.outcome, undefined, 'somebody writing about captchas is not a human verification')
  const changed = await run('browser_snapshot', {}, fake({ snapshot: { url: PAGE, title: 'Hilo', text: 'Hilo', elements, records, diff: '+ [e2] button "Responder"\n- [e9] button "Responder"\n+ texto: «Ana: me salió un captcha»' } }).ctx)
  assert.match(changed.content, /\+ \[e2\] button "Responder" · Ana: me salió un captcha\n- \[e9\] button "Responder"\n\+ texto/)
})

test('links and buttons told by their name alone are said to be, and full: true asks for them whole', async () => {
  const { ctx, calls } = fake({ snapshot: { url: PAGE, title: 'Taza', text: 'Taza azul', elements: '[e1] "Inicio" · [e2] "Cocina" · [e3] "Mesa"', brief: 3 } })
  const next = await run('browser_snapshot', {}, ctx)
  assert.match(next.content, /\n3 enlaces y botones que ya estaban en la página anterior van solo con su nombre; full: true los da enteros\.\n\n## Texto/)
  await run('browser_snapshot', { full: true }, ctx)
  await run('browser_snapshot', { full_text: true }, ctx)
  assert.deepEqual(calls.filter((c) => c.op === 'snapshot').map((c) => [c.params.full, c.params.whole]), [[false, false], [true, true], [true, false]])
})

test('a dialog the page showed, or a window opened again, is said with the reading', async () => {
  const { ctx } = fake({ snapshot: { url: PAGE, title: 'Carrito', unchanged: true, dialogs: [{ kind: 'confirm', text: '¿Vaciar el carrito?' }, { kind: 'alert', text: 'Fecha inválida' }, { kind: 'prompt', text: '¿Tu nombre?' }] } })
  const r = await run('browser_click', { ref: 'e4', efecto: 'borrar', para_que: 'Vaciar el carrito' }, ctx)
  assert.match(r.content, /La página preguntó «¿Vaciar el carrito\?» y acepté\.\nLa página dijo: «Fecha inválida»\.\nLa página pidió un dato \(«¿Tu nombre\?»\) y no lo di/)
  assert.doesNotMatch(r.content, /La página no cambió/, 'a dialog is a change')
  const back = fake({ snapshot: { url: PAGE, title: 'Carrito', text: 'Tu carrito', elements: '[e1] button "Pagar"', reopened: PAGE } })
  assert.match((await tool('browser_snapshot').run({}, back.ctx)).content, /^Ahora en: Carrito — \S+\nReabrí la página donde estabas/)
})

test('browser_wait and browser_find: what they waited for or found, then the page', async () => {
  const w = fake({ wait: { url: PAGE, title: 'Pago', met: true, waited: 1800 }, snapshot: { url: PAGE, title: 'Pago', diff: '+ texto: «Pago confirmado»' } })
  const r = await run('browser_wait', { texto: 'Pago confirmado', segundos: 60 }, w.ctx)
  assert.match(r.content, /^Apareció «Pago confirmado» \(2 s\)\.[\s\S]*## Cambios/)
  assert.equal(w.calls.find((c) => c.op === 'wait')!.params.seconds, 30, 'never more than 30 s')
  const miss = fake({ wait: { url: PAGE, title: 'Pago', met: false, waited: 5000 }, snapshot: { url: PAGE, title: 'Pago', unchanged: true } })
  assert.match((await run('browser_wait', { texto: 'Listo', segundos: 5 }, miss.ctx)).content, /^«Listo» no apareció en 5 s\./)
  const f = fake({ find: { url: PAGE, title: 'Lista', lines: ['[e40] link "Factura de octubre"', 'texto: «…Factura de octubre: 34,90 €…»'], total: 18 } })
  const found = await run('browser_find', { texto: 'Factura de octubre' }, f.ctx)
  assert.match(found.content, /«Factura de octubre» en la página \(18\):\n\[e40\] link "Factura de octubre"\ntexto: «…Factura de octubre: 34,90 €…»\n… y 16 más/)
  const none = fake({ find: { url: PAGE, title: 'Lista', lines: [], total: 0 } })
  assert.match((await run('browser_find', { texto: 'nada' }, none.ctx)).content, /No encuentro «nada» en la página/)
  assert.equal((await tool('browser_find').describe({ texto: 'x' }, f.ctx)).tier, 0, 'reading: never asked')
  // `text`, as the tools that type name theirs: one search in four was written so, and refused.
  assert.equal((await run('browser_find', { text: 'Factura de octubre' }, f.ctx)).content, found.content)
  assert.equal((await tool('browser_find').describe({ text: 'Factura' }, f.ctx)).title, (await tool('browser_find').describe({ texto: 'Factura' }, f.ctx)).title)
  assert.match((await run('browser_wait', { text: 'Pago confirmado', segundos: 60 }, w.ctx)).content, /^Apareció «Pago confirmado»/)
  assert.match((await tool('browser_wait').describe({ text: 'Pago confirmado' }, w.ctx)).title, /Pago confirmado/)
  await assert.rejects(async () => run('browser_find', {}, f.ctx), /Di qué texto buscar/)
  assert.equal((await tool('browser_wait').describe({}, f.ctx)).tier, 0)
})

test('what a step is expected to bring goes with it, and the answer opens with what became of it', async () => {
  const text = 'Pedido confirmado'
  const at = { url: PAGE, title: 'Gracias', documentId: 'd:1' }
  const steps: [string, any, string][] = [
    ['browser_click', { ref: 'e4', efecto: 'enviar', para_que: 'pedir' }, 'click'],
    ['browser_click', { x: 10, y: 20, efecto: 'enviar', para_que: 'pedir' }, 'clickAt'],
    ['browser_type', { ref: 'e4', text: 'Madr' }, 'type'],
    ['browser_key', { key: 'Enter', efecto: 'enviar', para_que: 'pedir' }, 'key'],
  ]
  for (const [came, said] of [
    ['shown', /^Apareció «Pedido confirmado» \(2 s\)\.\n\nAhora en: /],
    ['before', /^«Pedido confirmado» ya estaba en la página antes de este paso\.\n\n/],
    ['answered', /^«Pedido confirmado» no apareció: la página respondió otra cosa \(2 s\)\.\n\n/],
    ['no', /^«Pedido confirmado» no apareció en 2 s\.\n\n/],
  ] as const) for (const [name, a, op] of steps) {
    const stepped = { ...at, expected: { text, came, waited: 1800 } }
    const { ctx, calls } = fake({ click: stepped, clickAt: stepped, type: stepped, key: stepped, describeAt: { tag: 'button', url: PAGE }, focused: { url: PAGE }, snapshot: { ...at, unchanged: true } })
    const r: any = await run(name, { ...a, expect: text }, ctx)
    assert.equal(calls.find((c) => c.op === op)?.params.expect, text, `${name} ${came}`)
    assert.match(r.content, said, `${name} ${came}`)
    // Seen to come, it is proof of the step whatever the outline says; anything else proves nothing.
    assert.equal(r.effect, came === 'shown' ? 'observed' : 'unknown', `${name} ${came}`)
  }
  // Nothing expected, nothing said.
  const { ctx, calls } = fake({ snapshot: { ...at, unchanged: true } })
  assert.match((await run('browser_click', steps[0]![1], ctx)).content as string, /^Ahora en: /)
  assert.equal(calls.find((c) => c.op === 'click')?.params.expect, undefined)
})

test('a batch of steps stops at Stop: the steps left are never sent, even to a bridge that does not look at the signal', async () => {
  const stop = new AbortController()
  const { ctx, calls } = fake({ click: () => (stop.abort(), { url: PAGE, title: 'Carrito' }), snapshot: { url: PAGE, title: 'Carrito', unchanged: true } })
  ctx.signal = stop.signal
  const steps = [
    { action: 'click', ref: 'e1', efecto: 'navegar', para_que: 'Rellenar' },
    { action: 'click', ref: 'e2', efecto: 'navegar', para_que: 'Enviar' },
    { action: 'click', ref: 'e3', efecto: 'navegar', para_que: 'Confirmar' },
  ]
  const t = tool('browser_actions')
  await assert.rejects(t.run({ steps }, { ...ctx, action: await t.describe({ steps }, { ...ctx, signal: new AbortController().signal }) }), (e: any) => e?.name === 'AbortError')
  assert.deepEqual(calls.filter((c) => c.op === 'click').map((c) => c.params.ref), ['e1'], 'only the step that was running when she pressed Stop')
})

test('a text that takes too long to go in is given up on for good: the typing stops too, so nothing is sent after the agent was told it failed', async () => {
  const note = { ref: 'e1', text: 'Llego tarde', submit: true, efecto: 'enviar', para_que: 'Avisar' }
  const typings = (calls: { op: string; params: any }[]) => calls.filter((c) => c.op.startsWith('type')).map((c) => `${c.op} ${c.params.sessionKey}`)
  const late = fake({ type: () => { throw new Error('El navegador tardó demasiado (type)') } })
  await assert.rejects(run('browser_type', note, late.ctx), /tardó demasiado/)
  assert.deepEqual(typings(late.calls), ['type cnv_web', 'type_stop cnv_web'])
  const fine = fake({ snapshot: { url: PAGE, title: 'Carrito', unchanged: true } })
  await run('browser_type', note, fine.ctx)
  assert.deepEqual(typings(fine.calls), ['type cnv_web'])
  // What a page spoiled twice is said as it was done.
  const lost = fake({ type: { url: PAGE, title: 'Carrito', unconfirmed: true, unsent: true, again: true, holds: 'tarde' } })
  await assert.rejects(run('browser_type', note, lost.ctx), /muestra ahora: «tarde»\. No pulsé Enter: no se envió nada\. La página lo descolocó a medias y ya lo escribí entero otra vez: vuelve a leer/)
})

test('measured scrolling and a positive text observation stay verified when the accessibility outline is unchanged', async () => {
  const document = { url: 'https://manual.example/guide', title: 'Manual' }
  const readings = { ...document, unchanged: true }
  const scroll = (result: object, snapshot: object = readings) =>
    run('browser_scroll', { direction: 'down' }, fake({ scroll: { ...document, ...result }, snapshot }).ctx)
  const wait = (met: boolean, gone = false) => run('browser_wait', { texto: 'Chapter two', hasta_que_desaparezca: gone },
    fake({ location: document, wait: { ...document, met, waited: 90 }, snapshot: readings }).ctx)

  for (const observed of [await scroll({ moved: true }), await wait(true)]) {
    assert.equal(observed.outcome, undefined)
    assert.equal(observed.effect, 'observed')
    assert.equal(observed.next, 'none')
    assert.doesNotMatch(observed.content, /comprueba si ya se realizó/)
  }
  const challenge = await scroll({ moved: true }, { ...readings, challenge: 'cloudflare' })
  assert.equal(challenge.outcome, 'blocked')
  assert.equal(challenge.next, 'user_action')
  const missing = await run('browser_scroll', { direction: 'right' }, fake({
    scroll: { ...document, moved: true }, snapshot: () => { throw new Error('fixture: disconnected') },
  }).ctx)
  assert.equal(missing.outcome, 'unverified')
  for (const uncertain of [await scroll({}), await scroll({ moved: true }, { ...readings, loading: true }),
    await scroll({ moved: true }, { ...readings, url: 'https://manual.example/another' }), await wait(false), await wait(true, true)]) {
    assert.equal(uncertain.outcome, 'unverified')
  }
})

test('a page that cannot be read after a step says why', async () => {
  const step = { action: 'scroll', direction: 'down' }
  const answers = { scroll: { url: PAGE, title: 'Carrito', moved: true }, snapshot: () => { throw new Error('La página se cerró.') } }
  for (const [name, args] of [['browser_scroll', step], ['browser_actions', { steps: [step] }]] as const) {
    assert.match((await run(name, args, fake(answers).ctx)).content, /No pude leer el resultado \(La página se cerró\)\./, name)
  }
})

test('a measured scroll in a batch only verifies the batch when all its steps are measured scrolls on the same page', async () => {
  const page = { url: 'https://manual.example/guide', title: 'Manual' }
  const scroll = { action: 'scroll', direction: 'down' }
  const batch = (moves: boolean[], steps: object[]) => run('browser_actions', { steps }, fake({
    scroll: () => ({ ...page, moved: moves.shift() }), snapshot: { ...page, unchanged: true },
  }).ctx)
  const observed = await batch([true,true], [scroll,scroll])
  assert.equal(observed.effect, 'observed')
  assert.equal(observed.outcome, undefined)
  for (const uncertain of [await batch([true,false], [scroll,scroll]), await batch([true], [scroll, {action: 'hover',ref: 'e1'}])]) {
    assert.equal(uncertain.effect, 'unknown')
    assert.equal(uncertain.outcome, 'unverified')
  }
})

test('same-URL reloads invalidate observations; a challenge surfaced by the bridge retains its next step', async () => {
  const doc = { url: 'https://manual.example/guide', title: 'Manual', documentId: 'first' }
  const next = { ...doc, documentId: 'second', unchanged: true }
  const step = { action: 'scroll', direction: 'down' }
  for (const [name,args,receipt] of [
    ['browser_scroll', step, { scroll: { ...doc, moved: true } }],
    ['browser_wait', { texto: 'Chapter two' }, { location: doc, wait: { ...doc, met: true } }],
    ['browser_actions', { steps: [step, step] }, { scroll: { ...doc, moved: true } }],
  ] as const) {
    for (const snapshot of [next, { ...next, unchanged: false }, { ...next, documentId: undefined }]) {
      const r = await run(name,args,fake({ ...receipt, snapshot }).ctx)
      assert.deepEqual([r.outcome,r.effect,r.next], ['unverified','unknown','observe'])
      assert.doesNotMatch(r.content,/La vista se desplazó|Apareció «Chapter two»/)
    }
  }
  const changed = await run('browser_scroll', step, fake({ scroll:{...next,documentChanged:true,moved:false}, snapshot:next }).ctx)
  assert.equal(changed.outcome,'unverified')
  assert.doesNotMatch(changed.content,/ya estás al/)
  for (const name of ['browser_scroll','browser_actions']) {
    const fixture = fake({ scroll: { ...next, moved:false, challenge:'cloudflare' } })
    const r = await run(name,name==='browser_actions'?{steps:[step,step]}:step,fixture.ctx)
    assert.deepEqual([r.outcome,r.effect,r.next],['blocked','none','user_action'])
    assert.equal(fixture.calls.filter(c=>c.op==='scroll').length,1)
    assert.equal(fixture.calls.filter(c=>c.op==='snapshot').length,0)
  }
  const viaSnapshot = await run('browser_actions', {steps:[step]}, fake({
    scroll:{...doc,moved:true},snapshot:{...doc,unchanged:true,challenge:'cloudflare'},
  }).ctx)
  assert.deepEqual([viaSnapshot.outcome,viaSnapshot.next],['blocked','user_action'])
})

test('typing without saying what is told so, alone or in a group, and an empty text clears the field', async () => {
  const { ctx, calls } = fake({ type: { url: PAGE, title: 'Carrito' } })
  // As it came once: what for and where, and no text.
  for (const [name, a] of [
    ['browser_type', { ref: 'e1', efecto: 'escribir', para_que: 'Poner la contraseña' }],
    ['browser_type', { ref: 'e1', text: null, efecto: 'escribir', para_que: 'Poner la contraseña' }],
    ['browser_actions', { steps: [{ action: 'type', ref: 'e1', efecto: 'escribir', para_que: 'Poner la contraseña' }] }],
  ] as const) await assert.rejects(async () => run(name, a, ctx), /Falta `text`: lo que hay que escribir[\s\S]*browser_fill_login/, JSON.stringify(a))
  assert.deepEqual(calls.filter((c) => c.op === 'type'), [], 'nothing was typed')
  await run('browser_type', { ref: 'e1', text: '', efecto: 'escribir', para_que: 'Vaciar el cupón' }, ctx)
  await run('browser_type', { ref: 'e1', text: 4, efecto: 'escribir', para_que: 'Poner la cantidad' }, ctx)
  assert.deepEqual(calls.filter((c) => c.op === 'type').map((c) => c.params.text), ['', '4'])
})
