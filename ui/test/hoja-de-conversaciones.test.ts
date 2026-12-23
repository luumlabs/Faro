import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cursorOf, SHEET_PAGE } from '../../shared/sheet-page.ts'
import type { TaskProgress } from '../../shared/task-progress.ts'
import { AGENT, later, listing, openSheet, stored, type Base, type Row } from './support/sheet.ts'

/*
 * «Conversaciones» (chat/Sessions.tsx), the sheet she opens from the name at the top, run whole in a page: it comes out
 * whole and goes on as she scrolls; each conversation says how it stands; a search shows where her words were said and
 * leads there; and a name or a deletion is what the Mac says it is.
 */

const faro: Row = { id: 'cnv_t', title: 'Faro', main: true }
const working = (currentStep: string): TaskProgress => ({ status: 'running', goal: 'Subir los vídeos', done: [], pending: [], steps: 1, round: 1, updatedAt: '2026-12-10T08:00:00.000Z', currentStep })
const stood = (status: TaskProgress['status']): TaskProgress => ({ status, goal: 'Revisar las facturas', done: ['Leyó la bandeja'], pending: [], steps: 2, round: 1, updatedAt: '2026-11-23T10:00:00.000Z' })
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()

// ── What each one says of itself ──

test('«Faro» with its lighthouse, what waits and what works with their light, how the rest stand and since when', async (t) => {
  const sheet = await openSheet(t, listing([
    { id: 'cnv_faro', title: 'Faro', main: true },
    { id: 'cnv_huerto', title: 'Huerto', stands: 'Falta comprar tierra' },
    { id: 'cnv_resumen', title: 'Resumen de la mañana', schedule: { type: 'daily', time: '08:00' } },
    { id: 'cnv_tiktok', title: 'TikTok' },
    { id: 'cnv_data', title: 'DataAnnotation' },
    { id: 'cnv_vuelos', title: 'Vuelos a Tokio', stands: 'Comparando tres' },
    { id: 'cnv_japon', title: 'Viaje a Japón', updatedAt: daysAgo(2) },
  ]), { pulse: { running: { cnv_tiktok: 'agt_1', cnv_vuelos: 'agt_1' }, taskProgress: { cnv_tiktok: working('Abriendo TikTok Studio') }, codes: { cnv_data: { id: 'wait_1' } } } })
  assert.deepEqual(sheet.names(), ['Faro', 'DataAnnotation', 'TikTok', 'Vuelos a Tokio', 'Huerto', 'Resumen de la mañana', 'Viaje a Japón'])
  assert.deepEqual(sheet.row('Faro'), { line: 'Tu conversación de siempre', when: '', state: '', marked: [], mark: 'faro' })
  assert.deepEqual(sheet.row('DataAnnotation'), { line: 'Te toca · pide un código', when: '', state: 'Te toca', marked: [], mark: 'dot' })
  assert.equal(sheet.row('TikTok').line, 'En marcha · Abriendo TikTok Studio')
  assert.equal(sheet.row('Vuelos a Tokio').line, 'En marcha', 'at work with no step yet: its state, and nothing beside it')
  // In the clock of her Mac (fmt.ts clock), as Ajustes says it.
  assert.match(sheet.row('Resumen de la mañana').line, /^Cada día a las 0?8:00$/)
  assert.deepEqual([sheet.row('Resumen de la mañana').when, sheet.row('Resumen de la mañana').mark], ['', 'clock'])
  assert.deepEqual(sheet.row('Huerto'), { line: 'Falta comprar tierra', when: 'ahora', state: '', marked: [], mark: '' })
  // Nothing open in it: only when it was.
  assert.equal(sheet.row('Viaje a Japón').line, '')
  assert.match(sheet.row('Viaje a Japón').when, /\S/)
})

test('a scheduled conversation at work says what it is doing, not when it runs', async (t) => {
  const sheet = await openSheet(t, listing([faro, { id: 'cnv_resumen', title: 'Resumen de la mañana', schedule: { type: 'daily', time: '08:00' } }]), {
    pulse: { running: { cnv_resumen: 'agt_1' }, taskProgress: { cnv_resumen: working('Leyendo el correo') } },
  })
  assert.equal(sheet.row('Resumen de la mañana').line, 'En marcha · Leyendo el correo')
  assert.equal(sheet.row('Resumen de la mañana').mark, 'dot')
})

test('chats and tasks are two lists: a finished one keeps its place, and only a tap opens one', async (t) => {
  const rows: Row[] = [
    { id: 'watch', kind: 'task', title: 'Viajes precios de vuelo', schedule: { type: 'watch', minutes: 15, command: 'PRIVATE_FIXTURE' } as Row['schedule'] },
    { id: 'finished', kind: 'task', title: 'Informe terminado' },
    { id: 'main', main: true, title: 'Faro' },
    { id: 'topic', title: 'Viajes precios de tren' },
  ]
  const sheet = await openSheet(t, listing(rows), { current: 'main', pulse: { running: { watch: 'agt_1', main: 'agt_1' }, taskProgress: { watch: working('Comparando vuelos') } } })
  assert.deepEqual(sheet.names(), ['Faro', 'Viajes precios de tren'])
  assert.equal(sheet.row('Faro').line, 'En marcha')
  const [chats, tasks] = sheet.$$('.sheet-sections button')
  await sheet.press(tasks!)
  assert.deepEqual(sheet.names(), ['Viajes precios de vuelo', 'Informe terminado'])
  assert.equal(sheet.row('Viajes precios de vuelo').line, 'En marcha · Comparando vuelos')
  assert.deepEqual(sheet.opened, [])
  await sheet.press(sheet.in('Informe terminado', '.sheet-item'))
  assert.deepEqual(sheet.opened, [{ id: 'finished' }])
  await sheet.press(chats!)
  assert.deepEqual(sheet.names(), ['Faro', 'Viajes precios de tren'])
  sheet.close()
  const fromTask = await openSheet(t, listing(rows), { current: 'watch' })
  assert.deepEqual(fromTask.names(), ['Viajes precios de vuelo', 'Informe terminado'], 'from a task, its own list')
  assert.match(fromTask.row('Viajes precios de vuelo').line, /Vigilancia.*15/)
  assert.doesNotMatch(fromTask.$('.sheet').textContent, /PRIVATE_FIXTURE/)
})

test('a paused task being worked on says «En marcha»; one nobody works on, and a card that waits for her, say «Te toca»', async (t) => {
  // «paused» is an interrupted task (she is to say «sigue») or the one whose approved step is running right now.
  const rows: Row[] = [
    { id: 'cnv_step', title: 'Paso aprobado' }, { id: 'cnv_back', title: 'Interrumpida' }, { id: 'cnv_card', title: 'Espera su permiso' },
    { id: 'cnv_done', title: 'Terminada' }, { id: 'cnv_work', title: 'Trabajando' }, { id: 'cnv_orphan', title: 'Terminada antes' },
    { id: 'cnv_unsent', title: 'Sin enviar' },
  ]
  const sheet = await openSheet(t, listing(rows), {
    pulse: {
      running: { cnv_step: 'agt_1', cnv_card: 'agt_1', cnv_work: 'agt_1' },
      approvals: [{ conversationId: 'cnv_card', agentId: 'agt_1' }],
      // The last: work it was on when the Mac closed, that nobody is on now.
      taskProgress: { cnv_step: stood('paused'), cnv_back: stood('paused'), cnv_card: stood('running'), cnv_done: stood('done'), cnv_work: stood('running'), cnv_orphan: working('Huérfano') },
      // What she wrote and is on its way asks nothing of her; what did not go does.
      messages: { cnv_work: [{ id: 'msg_1' }, { id: 'local:1', pending: true }], cnv_unsent: [{ id: 'msg_2' }, { id: 'local:2', failed: true }, { id: 'local:3', pending: true }] },
    },
  })
  assert.deepEqual(rows.map((r) => sheet.row(r.title).state), ['En marcha', 'Te toca', 'Te toca', '', 'En marcha', '', 'Te toca'])
  assert.deepEqual(rows.map((r) => sheet.sessionStatus(r.id)), ['running', 'turn', 'turn', 'idle', 'running', 'idle', 'turn'])
  assert.deepEqual(['Interrumpida', 'Espera su permiso', 'Sin enviar'].map((name) => sheet.row(name).line.replace('Te toca', '')), ['', ' · pide tu permiso', ' · tu mensaje no se envió'])
  await sheet.now({ approvals: [], running: { cnv_step: 'agt_1' }, taskProgress: { cnv_step: stood('paused') } })
  assert.equal(sheet.sessionStatus('cnv_step'), 'running')
  await sheet.now({ running: {} })
  assert.equal(sheet.sessionStatus('cnv_step'), 'turn', 'and once nobody is on it, it waits for her')
})

test('an incognito one says that it is there and that it works, never its name nor its step', async (t) => {
  const sheet = await openSheet(t, listing([faro, { id: 'cnv_i', title: '', incognito: true }]), { pulse: { running: { cnv_i: 'agt_1' }, taskProgress: { cnv_i: working('Paso secreto') } } })
  assert.deepEqual(sheet.names(), ['Faro', 'Efímero'])
  assert.equal(sheet.row('Efímero').line, 'En marcha')
  assert.equal(sheet.in('Efímero', '.sheet-ren'), null, 'and has no name to change')
})

test('a point of light by its name says that there is something she has not seen: not in the one before her, nor where its state says more', async (t) => {
  const rows: Row[] = [
    { ...faro, news: true },
    { id: 'garden', title: 'Huerto', stands: 'Falta comprar tierra', news: true },
    { id: 'trip', title: 'Viaje a Japón' },
    { id: 'videos', title: 'Vídeos', news: true },
    { id: 'mail', title: 'Correo', news: true },
    { id: 'here', title: 'Recetas', news: true },
  ]
  const sheet = await openSheet(t, listing(rows), { current: 'here', pulse: { running: { videos: 'agt_1' }, codes: { mail: { id: 'wait_1' } } } })
  assert.deepEqual(sheet.news(), ['Faro', 'Huerto'])
  assert.equal(sheet.in('Huerto', '.sheet-news').getAttribute('aria-label'), 'Hay algo nuevo')
  assert.equal(sheet.row('Huerto').line, 'Falta comprar tierra')
  // One of them ends its work with the list open: it says so there and then.
  rows[2]!.news = true
  await sheet.changed('run')
  assert.deepEqual(sheet.news(), ['Faro', 'Huerto', 'Viaje a Japón'])
})

test('one with no name yet says its last line, as plain words', async (t) => {
  const sheet = await openSheet(t, listing([faro, { id: 'cnv_n', title: '', lastMessage: '**Tres** opciones para `Lisboa`' }, { id: 'cnv_v', title: '' }]))
  assert.deepEqual(sheet.names(), ['Faro', 'Tres opciones para Lisboa', 'Conversación nueva'])
})

// ── It comes out whole, and goes on ──

test('nothing before the Mac\'s answer, then «Faro» and the rest under it in one change; opened again, whole on its first frame', async (t) => {
  const answers = [later<object[]>(), later<object[]>()]
  let asked = 0
  const sheet = await openSheet(t, { get: () => answers[asked++]!.promise })
  assert.deepEqual(sheet.names(), [])
  answers[0]!.resolve([stored({ id: 'cnv_a', title: 'Cena del sábado' }), stored(faro), stored({ id: 'cnv_b', title: 'Vuelo a Lisboa' })])
  await sheet.now({})
  assert.deepEqual(sheet.names(), ['Faro', 'Cena del sábado', 'Vuelo a Lisboa'])
  sheet.close()
  sheet.open()
  assert.deepEqual(sheet.names(), ['Faro', 'Cena del sábado', 'Vuelo a Lisboa'], 'what it read last, at once')
  await sheet.now({})
  answers[1]!.resolve([stored(faro), stored({ id: 'cnv_a', title: 'Cena con Ana' })])
  await sheet.now({})
  assert.deepEqual(sheet.names(), ['Faro', 'Cena con Ana'], 'and what the Mac says now, in one change')
  // Another base: nothing of this one's is drawn for it.
  sheet.close()
  const other = await openSheet(t, { get: () => new Promise(() => {}) })
  assert.equal(other.sheetShownLast(AGENT.id), undefined)
  assert.deepEqual(other.names(), [])
})

test('the list goes on as she nears its end, each list on its own, and what she had scrolled to stays when something changes', async (t) => {
  const all = (kind: 'chat' | 'task', n: number) => Array.from({ length: n }, (_, i): Row => ({ id: `${kind}_${String(i).padStart(3, '0')}`, kind, title: `${kind} ${i}`, updatedAt: daysAgo(i + 1) }))
  const base = { chat: [{ ...faro, kind: 'chat' as const, updatedAt: daysAgo(400) }, ...all('chat', 120)], task: all('task', 60) }
  const asked: string[] = []
  const get = async (path: string) => {
    const url = new URL(path, 'http://faro.invalid')
    asked.push(url.search)
    const kind = url.searchParams.get('kind') as 'chat' | 'task' | null
    if (!kind) return [...base.chat.slice(0, SHEET_PAGE), ...base.task.slice(0, SHEET_PAGE)].map(stored)
    const after = base[kind].filter((r) => !r.main && cursorOf(r as any) < url.searchParams.get('before')!)
    return after.slice(0, SHEET_PAGE).map(stored)
  }
  const sheet = await openSheet(t, { get })
  assert.equal(sheet.names().length, 50)
  assert.ok(sheet.goesOn())
  await sheet.reach()
  assert.equal(sheet.names().length, 100)
  assert.equal(new Set(sheet.names()).size, 100)
  await sheet.reach()
  assert.equal(sheet.names().length, 121)
  assert.equal(sheet.goesOn(), false, 'that is all there is')
  assert.equal(sheet.names().at(-1), 'chat 119')
  // Something new: it is read again from the top, and a new one pushes another out of the first page.
  base.chat.splice(1, 0, { id: 'chat_new', kind: 'chat', title: 'Recién hablada', updatedAt: new Date().toISOString() })
  await sheet.changed()
  assert.deepEqual(sheet.names().slice(0, 3), ['Faro', 'Recién hablada', 'chat 0'])
  assert.equal(sheet.names().length, 122, 'nothing she had scrolled to is lost')
  await sheet.press(sheet.$$('.sheet-sections button')[1]!)
  assert.equal(sheet.names().length, 50)
  await sheet.reach()
  assert.equal(sheet.names().length, 60)
  assert.equal(sheet.goesOn(), false)
})

test('a failed read of the list says so, and the next one that comes in takes those words away', async (t) => {
  let fail = true
  const sheet = await openSheet(t, { get: async () => { if (fail) throw new TypeError('Load failed'); return [stored(faro), stored({ id: 'cnv_a', title: 'Cena' })] } })
  assert.deepEqual(sheet.alerts(), ['No pude leer las conversaciones.'])
  fail = false
  await sheet.changed()
  assert.deepEqual(sheet.alerts(), [])
  assert.deepEqual(sheet.names(), ['Faro', 'Cena'])
})

// ── The search ──

const everything: Row[] = [faro, { id: 'cnv_viaje', title: 'El viaje' }, { id: 'cnv_taller', title: 'El taller' }]
/** A base that finds: by the words of each search, what says them and what is like them. */
const finding = (answers: Record<string, Row[]>, alike: Record<string, Row[]> = {}, asked: { q: string; signal?: AbortSignal }[] = []): Base => ({
  get: async (path, signal) => {
    const url = new URL(path, 'http://faro.invalid')
    const q = url.searchParams.get('q')
    if (q === null) return everything.map(stored)
    if (url.searchParams.get('like')) return (alike[q] ?? []).map(stored)
    asked.push({ q, signal })
    return (answers[q] ?? []).map(stored)
  },
})

test('what a search finds says her words and when they were said, and a tap leads right there', async (t) => {
  const sheet = await openSheet(t, finding(
    {
      volcan: [
        { ...faro, match: '…subir al volcán pide un permiso', matchId: 'msg_1', matchAt: daysAgo(1) },
        { id: 'cnv_viaje', title: 'El volcán en marzo' },
      ],
    },
    { volcan: [{ id: 'cnv_taller', title: 'El taller', match: 'la lava de la glaseada', matchId: 'msg_9', matchAt: daysAgo(3) }] },
  ), { current: 'cnv_t' })
  await sheet.write('.sheet-search', 'volcan')
  assert.deepEqual(sheet.names(), ['Faro', 'El volcán en marzo', 'El taller'])
  const main = sheet.row('Faro')
  assert.deepEqual([main.line, main.marked, main.when], ['…subir al volcán pide un permiso', ['volcán'], 'ayer'])
  assert.deepEqual(sheet.row('El volcán en marzo').marked, ['volcán'], 'one found by its name has it marked there')
  assert.equal(sheet.$('.sheet-group').textContent, 'Con otras palabras')
  assert.deepEqual(sheet.row('El taller').marked, [])
  // There, with her words to mark; also when it is the conversation on screen. Found by its name: at its end.
  await sheet.press(sheet.in('Faro', '.sheet-item'))
  await sheet.press(sheet.in('El volcán en marzo', '.sheet-item'))
  await sheet.press(sheet.in('El taller', '.sheet-item'))
  assert.deepEqual(sheet.opened, [
    { id: 'cnv_t', found: { moment: 'msg_1', words: ['volcan'] } },
    { id: 'cnv_viaje' },
    { id: 'cnv_taller', found: { moment: 'msg_9', words: ['volcan'] } },
  ])
  assert.deepEqual(sheet.heard, [])
})

test('the list never blinks as she types: what was found stays until the next answer, and an older one is let go of', async (t) => {
  const asked: { q: string; signal?: AbortSignal }[] = []
  const slow = later<Row[]>()
  const base = finding({ torno: [{ id: 'cnv_taller', title: 'El taller', match: 'clase de torno', matchId: 'msg_2' }] }, {}, asked)
  const sheet = await openSheet(t, { get: (path, signal) => (path.includes('q=tornos') ? (asked.push({ q: 'tornos', signal }), slow.promise) : base.get(path, signal)) })
  await sheet.write('.sheet-search', 'torno')
  assert.deepEqual(sheet.names(), ['El taller'])
  await sheet.write('.sheet-search', 'tornos')
  assert.deepEqual(sheet.names(), ['El taller'], 'still there while it asks')
  await sheet.write('.sheet-search', 'nada de eso')
  assert.equal(asked.find((a) => a.q === 'tornos')!.signal!.aborted, true)
  assert.deepEqual(sheet.names(), [])
  assert.match(sheet.$('[aria-live="polite"]').textContent, /Ninguna conversación dice «nada de eso»/)
  slow.resolve([stored({ id: 'cnv_viaje', title: 'El viaje', match: 'los tornos', matchId: 'msg_3' }) as Row])
  await sheet.now({})
  assert.deepEqual(sheet.names(), [], 'an answer to older words is not shown')
  await sheet.write('.sheet-search', '')
  assert.deepEqual(sheet.names(), ['Faro', 'El viaje', 'El taller'])
  // Closed with a search on its way: that one is let go of too.
  await sheet.write('.sheet-search', 'torno')
  sheet.close()
  assert.equal(asked.at(-1)!.signal!.aborted, true)
  sheet.open()
})

test('from the keyboard: Enter opens the first, down goes into the list, Esc empties the box before it closes the sheet', async (t) => {
  const sheet = await openSheet(t, finding({ torno: [{ id: 'cnv_taller', title: 'El taller', match: 'clase de torno', matchId: 'msg_2' }] }))
  const field = sheet.$('.sheet-search')
  field.focus()
  await sheet.write('.sheet-search', 'torno', 5)
  await sheet.key('Enter', field)
  assert.deepEqual(sheet.opened, [], 'not before there is an answer for these words')
  await sheet.write('.sheet-search', 'torno')
  await sheet.key('Enter', field)
  assert.deepEqual(sheet.opened, [{ id: 'cnv_taller', found: { moment: 'msg_2', words: ['torno'] } }])
  await sheet.key('ArrowDown', field)
  assert.ok(sheet.focused().matches('.sheet-item'))
  await sheet.key('Escape', field)
  assert.equal(sheet.valueOf('.sheet-search'), '')
  assert.deepEqual(sheet.heard, [])
  await sheet.key('Escape', field)
  assert.deepEqual(sheet.heard, ['closed'])
})

// ── A name, a deletion ──

test('a name is written in its own line and goes by the route a phone can call too', async (t) => {
  const calls: [string, unknown][] = []
  const title = 'Quiero ir a Madrid en marzo, ¿me buscas…'
  const sheet = await openSheet(t, { ...listing([faro, { id: 'cnv_a', title }]), patch: async (path, body) => (calls.push([path, body]), { id: 'cnv_a', title: 'Escapada a Madrid' }) })
  assert.equal(sheet.in('Faro', '.sheet-ren'), null, '«Faro» keeps its name')
  await sheet.press(sheet.in(title, '.sheet-ren'))
  assert.equal(sheet.valueOf('.sheet-rename-box'), title, 'it starts from the name it has')
  await sheet.write('.sheet-rename-box', '   ')
  assert.notEqual(sheet.$('form button[type="submit"]').getAttribute('disabled'), null, 'an empty name is not sent')
  await sheet.write('.sheet-rename-box', '  Escapada a Madrid ')
  await sheet.submit()
  assert.deepEqual(calls, [['/api/conversations/cnv_a', { title: 'Escapada a Madrid' }]])
  assert.deepEqual(sheet.names(), ['Faro', 'Escapada a Madrid'])
})

test('a read on its way when she names one does not undo the name; a name that did not go says so and keeps what she typed', async (t) => {
  let next: ReturnType<typeof later<unknown>> | undefined
  let patch = async (_path: string, body: any): Promise<unknown> => ({ id: 'cnv_a', title: body.title })
  const sheet = await openSheet(t, { get: async () => next?.promise ?? [stored(faro), stored({ id: 'cnv_a', title: 'Cena' })], patch: (path, body) => patch(path, body) })
  // Something changed on the Mac: the sheet asks again, and the answer is slow. Meanwhile she names it.
  next = later()
  await sheet.changed()
  await sheet.press(sheet.in('Cena', '.sheet-ren'))
  await sheet.write('.sheet-rename-box', 'Cena del sábado')
  await sheet.submit()
  next.resolve([stored(faro), stored({ id: 'cnv_a', title: 'Cena' })])
  await sheet.now({})
  assert.deepEqual(sheet.names(), ['Faro', 'Cena del sábado'], 'her name stays')
  assert.deepEqual(sheet.sheetShownLast(AGENT.id).list.map((c: Row) => c.title), ['Faro', 'Cena del sábado'], 'and is what the sheet opens with next')

  next = later()
  await sheet.changed()
  patch = async () => { throw new TypeError('Load failed') }
  await sheet.press(sheet.in('Cena del sábado', '.sheet-ren'))
  await sheet.write('.sheet-rename-box', 'Cena con Ana')
  await sheet.submit()
  next.resolve([stored(faro), stored({ id: 'cnv_a', title: 'Cena del sábado' })])
  await sheet.now({})
  assert.deepEqual(sheet.alerts(), ['No pude cambiarle el nombre.'], 'a read that lands after them does not take those words away')
  assert.equal(sheet.valueOf('.sheet-rename-box'), 'Cena con Ana')
  // Esc gives the old name back, and the sheet stays.
  await sheet.key('Escape', sheet.$('.sheet-rename-box'))
  assert.deepEqual(sheet.names(), ['Faro', 'Cena del sábado'])
  assert.deepEqual(sheet.heard, [])
})

test('Esc backs out one step at a time: what is open on a row first, then the sheet', async (t) => {
  const sheet = await openSheet(t, listing([faro, { id: 'cnv_a', title: 'Cena' }]))
  await sheet.press(sheet.in('Cena', '.sheet-more'))
  assert.equal(sheet.in('Cena', '.sheet-more').getAttribute('aria-expanded'), 'true')
  await sheet.key('Escape', sheet.$('.sheet'))
  assert.equal(sheet.in('Cena', '.sheet-more').getAttribute('aria-expanded'), 'false')
  assert.equal(sheet.focused(), sheet.in('Cena', '.sheet-more'), 'the keyboard is back on that row')
  await sheet.press(sheet.in('Cena', '.sheet-del'))
  assert.equal(sheet.$$('.sheet-confirm').length, 1)
  await sheet.key('Escape', sheet.$('.sheet'))
  assert.equal(sheet.$$('.sheet-confirm').length, 0)
  assert.deepEqual(sheet.heard, [])
  await sheet.key('Escape', sheet.$('.sheet'))
  assert.deepEqual(sheet.heard, ['closed'])
})

test('a deletion asks once, and it is out of the list and of what was found', async (t) => {
  const gone: string[] = []
  const sheet = await openSheet(t, { ...finding({ torno: [{ id: 'cnv_taller', title: 'El taller', match: 'clase de torno', matchId: 'msg_2' }] }), del: async (path) => void gone.push(path) })
  await sheet.write('.sheet-search', 'torno')
  await sheet.press(sheet.in('El taller', '.sheet-del'))
  assert.deepEqual(gone, [])
  await sheet.press(sheet.$('.sheet-confirm button'))
  assert.deepEqual(gone, ['/api/conversations/cnv_taller'])
  assert.deepEqual(sheet.deleted, ['cnv_taller'])
  assert.deepEqual(sheet.names(), [])
  assert.deepEqual(sheet.sheetShownLast(AGENT.id).list.map((c: Row) => c.id), ['cnv_t', 'cnv_viaje'])
})

test('while the phone finds its base again the list is hers to read; a new one, a name and a deletion wait for the link', async (t) => {
  const calls: unknown[] = []
  const sheet = await openSheet(t, { ...listing([faro, { id: 'cnv_a', title: 'Cena' }]), patch: async (_path, body) => (calls.push(body), { title: 'Cena' }) }, { link: 'settling' })
  const off = (selector: string) => sheet.$$(selector).map((b) => b.getAttribute('disabled') !== null)
  assert.deepEqual(off('.sheet-new .link'), [true, true])
  assert.deepEqual(off('.sheet-item'), [false, false])
  await sheet.press(sheet.in('Cena', '.sheet-ren'))
  await sheet.write('.sheet-rename-box', 'Cena con Ana')
  await sheet.submit()
  assert.deepEqual(calls, [])
  await sheet.now({}, 'live')
  await sheet.submit()
  assert.deepEqual(calls, [{ title: 'Cena con Ana' }], 'the link is back: it goes, once')
  assert.deepEqual(off('.sheet-new .link'), [false, false])
})
