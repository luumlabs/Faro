// Saca las capturas: abre la interfaz construida (work/ui, por file://) en ventanas OCULTAS de Electron contra el
// Faro del rodaje, hace lo que haría una persona (escribir, tocar) y guarda cada estado con las medidas de lo que el
// corto anima encima (meta.json, en píxeles CSS de la ventana). Lo lanza shots.ts; no se usa suelto.
import { app, BrowserWindow, nativeTheme } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const job = JSON.parse(readFileSync(process.argv[process.argv.indexOf('--job') + 1], 'utf8'))
const EN = job.lang === 'en'
const L = (es, en) => (EN ? en : es)
mkdirSync(job.out, { recursive: true })
app.setName('FaroCortoCapturas')
app.setPath('userData', job.profile)
app.commandLine.appendSwitch('force-color-profile', 'srgb')
// el idioma de la interfaz sale del último visto (localStorage) y del navegador: se fijan los dos
app.commandLine.appendSwitch('lang', EN ? 'en-GB' : 'es-ES')
app.dock?.hide()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PRELOAD = join(job.profile, '..', 'puente.cjs')
mkdirSync(join(job.profile, '..'), { recursive: true })
writeFileSync(PRELOAD, `window.faroDesktop = { serverUrl: ${JSON.stringify(job.server)}, token: ${JSON.stringify(job.token)}, languages: [${JSON.stringify(job.lang)}], locale: ${JSON.stringify(EN ? 'en-GB' : 'es-ES')}, getLoginItem: async () => true, setLoginItem: async (v) => v }\n`)
const meta = (() => { try { return JSON.parse(readFileSync(join(job.out, 'meta.json'), 'utf8')) } catch { return {} } })()
const want = (step) => !job.only || job.only.includes(step)

const MAC = job.mac ?? { w: 1280, h: 800 }
const PHONE = { w: 393, h: 852 }
/** La Bitácora entera, de arriba a «Lo que viene» abierto: el corto la recorre con la cámara. */
const TALL = { w: MAC.w, h: Math.round(MAC.w * 0.96) }
/** Ventana de 1240×775 (16:10, desde 1180 px) para que el Lector de artículos se abra como panel al lado del chat. */
const WIDE = job.readme ? MAC : { w: 1240, h: 775 }

/**
 * Una ventana `live`: las películas pequeñas de la app (art/film-clock.ts; la costa de la Bitácora, art/CoastFilm.tsx)
 * se mueven de verdad, pero a mano. La página cree que está delante (una ventana oculta no lo está nunca, y la app
 * no pinta lo que nadie mira) y sus fotogramas los da el rodaje: mientras nadie los pide, a su ritmo; para grabar una
 * película, de exposición en exposición (`__cortoPaso(ms)`), con la hora que se le diga.
 */
const LIVE = `(() => {
  const waiting = []
  let ids = 0
  let byHand = false
  window.requestAnimationFrame = (cb) => { waiting.push([++ids, cb]); return ids }
  window.cancelAnimationFrame = (id) => { const i = waiting.findIndex((w) => w[0] === id); if (i >= 0) waiting.splice(i, 1) }
  const run = (ms) => { for (const [, cb] of waiting.splice(0)) { try { cb(ms) } catch {} } }
  setInterval(() => { if (!byHand) run(performance.now()) }, 33)
  window.__cortoPaso = (ms) => { byHand = true; run(ms) }
  window.__cortoSuelta = () => { byHand = false }
  Object.defineProperty(document, 'hidden', { get: () => false })
  Object.defineProperty(document, 'visibilityState', { get: () => 'visible' })
})()
`
/**
 * `app`: la interfaz cree que está dentro de la app de la Mac (window.faroDesktop, lo que le da el preload de verdad):
 * aquí va lo mínimo de ese puente —dónde está el servidor y con qué llave—. Solo se usa para Ajustes, que en la app
 * enseña «Tu iPhone» y «Esta Mac»; el resto se captura sin él (con él la interfaz se guarda la acuarela mientras la
 * ventana no está delante, y esta nunca lo está).
 * `clock`: la hora que ve la página (ms desde 1970): la mañana siguiente, para la Bitácora del encargo.
 */
async function open(kind, { dark = false, app: asApp = false, size, clock, live = false } = {}) {
  const box = size ?? (kind === 'phone' ? PHONE : MAC)
  let preload
  if (asApp) preload = PRELOAD
  if (live || clock) {
    // la película de la costa y la hora de la página, cada una por su lado o las dos a la vez
    const clocked = clock ? `(() => { const R = Date; const off = ${clock} - R.now(); class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off) } static now() { return R.now() + off } } window.Date = D })()\n` : ''
    preload = join(job.profile, '..', `${live ? 'vivo' : 'reloj'}${clock ? `-${clock}` : ''}.cjs`)
    writeFileSync(preload, (live ? LIVE : '') + clocked)
  }
  const win = new BrowserWindow({ show: false, width: box.w, height: box.h, useContentSize: true, enableLargerThanScreen: true, frame: false, webPreferences: { partition: `corto-${kind}${dark ? '-oscuro' : ''}${asApp ? '-app' : ''}${clock ? '-reloj' : ''}${live ? '-vivo' : ''}`, backgroundThrottling: false, ...(preload ? { preload, contextIsolation: false, sandbox: false } : {}) } })
  win.phone = kind === 'phone'
  win.lights = kind === 'mac' && !asApp
  win.url = () => `file://${job.ui}?${live ? '' : 'still&'}${kind === 'phone' ? 'mobile&' : ''}c=${Date.now()}#server=${job.server}&token=${job.token}`
  await win.loadURL(win.url())
  await sleep(1200)
  // la interfaz fija su idioma al arrancar con el último que vio: se le dice cuál y se vuelve a cargar
  await win.webContents.executeJavaScript(`localStorage.setItem('faro.lang', ${JSON.stringify(job.lang)}); localStorage.removeItem('faro.locale')`)
  await reload(win)
  return win
}
/** Vuelve a cargar la interfaz. */
async function reload(win) {
  await win.loadURL(win.url())
  if (win.lights) await win.webContents.insertCSS(LIGHTS)
  await win.webContents.insertCSS(GLASS)
  await sleep(3200)
  await safeAreas(win)
}
const js = (win, code) => win.webContents.executeJavaScript(code, true)
/**
 * En la app de la Mac la franja de arriba empieza con el sitio de los tres botones de la ventana (App.tsx
 * `.top-lights`, 68 px) y el nombre de la conversación va después. La ventana del rodaje es un navegador, que no lo
 * deja; el corto pinta esos botones, así que aquí se guarda el mismo sitio.
 */
const LIGHTS = 'header.top .top-left::before { content: ""; flex: none; width: 68px; min-width: 68px; }'
/**
 * La hoja de Ajustes es de cristal: desenfoca la página que tiene detrás (ajustes.css `.aj-sheet`). El velo en el que
 * va (`.aj-layer`) entra con una animación de opacidad que se queda puesta al acabar, y mientras lo está el cristal
 * solo alcanza a desenfocar el velo: el texto de la página se transparenta, nítido. Sin esa animación, el cristal se
 * ve como está dibujado.
 */
const GLASS = '.aj-layer { animation: none !important }'
// el iPhone de verdad deja sitio a la isla y a la barra de inicio: las medidas que da iOS a una app en un iPhone de
// 393×852 (se vuelven a poner antes de cada captura, por si la página se recargó)
const safeAreas = async (win) => { if (win.phone) { await js(win, `document.documentElement.style.setProperty('--safe-top', '59px'); document.documentElement.style.setProperty('--safe-bottom', '34px')`); await sleep(250) } }

/**
 * Las medidas de lo que el corto anima encima. Cada una es un selector, [selector, índice] (negativo: desde el
 * final) o { sel, i, has, sub, text }: el elemento cuyo texto contiene `has`, solo el trozo de texto `sub` dentro de
 * él, o (`text`) lo que ocupan sus palabras y no su caja, que puede llenar la fila.
 */
const MEASURE = `(rects) => {
  const out = {}
  const box = (r) => [Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]
  for (const [k, v] of Object.entries(rects)) {
    const o = typeof v === 'string' ? { sel: v } : Array.isArray(v) ? { sel: v[0], i: v[1] } : v
    let all = [...document.querySelectorAll(o.sel)]
    if (o.has) all = all.filter((e) => (e.textContent || '').includes(o.has))
    const i = o.i ?? 0
    const e = all[i < 0 ? all.length + i : i]
    if (!e) continue
    if (o.text) { const range = document.createRange(); range.selectNodeContents(e); out[k] = box(range.getBoundingClientRect()); continue }
    if (!o.sub) { out[k] = box(e.getBoundingClientRect()); continue }
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const at = n.textContent.indexOf(o.sub)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(n, at)
      range.setEnd(n, at + o.sub.length)
      out[k] = box(range.getBoundingClientRect())
      break
    }
  }
  return out
}`
/**
 * Una marca de 8×8 px en la esquina de arriba a la izquierda, de un verde que la interfaz no usa: dice si un fotograma
 * es de antes o de después de ponerla o quitarla.
 */
const MARK_ID = 'corto-marca'
const putMark = (win, on) => js(win, on ? `(() => { if (document.getElementById('${MARK_ID}')) return; const m = document.createElement('div'); m.id = '${MARK_ID}'; m.style.cssText = 'position:fixed;left:0;top:0;width:8px;height:8px;background:rgb(1,254,3);z-index:2147483647;pointer-events:none'; document.documentElement.appendChild(m) })()` : `document.getElementById('${MARK_ID}')?.remove()`)
/**
 * ¿Lleva este fotograma la marca? Se mira el píxel (4, 4), dentro de ella a cualquier densidad. BGRA o RGBA: el verde
 * va en medio, y el rojo y el azul casi a cero en los dos órdenes.
 */
function marked(img) {
  const { width, height } = img.getSize()
  const bmp = img.toBitmap()
  const f = Math.round(Math.sqrt(bmp.length / 4 / (width * height))) || 1
  const at = (4 * width * f + 4) * 4
  return bmp[at + 1] >= 245 && bmp[at] <= 12 && bmp[at + 2] <= 12
}
/** Captura hasta que la marca está (`on`) o ya no está: así se sabe que el fotograma es de después del cambio. */
async function captureWhen(win, on, timeout = 6000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    // una ventana oculta no siempre vuelve a pintar sola: se le pide
    win.webContents.invalidate()
    await sleep(120)
    const img = await win.webContents.capturePage()
    if (marked(img) === on) return img
  }
  return null
}
/**
 * Lo que se guarda es lo que se mide. Una ventana oculta puede devolver un fotograma de antes (el del chat antes de
 * desplazarse, el chat vacío antes de su pregunta), y la página puede estar aún moviéndose. La marca se pone hasta
 * verla, se quita y se mide, y vale la primera captura sin ella (es de después de quitarla) si lo medido no ha cambiado
 * al volver a medir: el fotograma y las medidas son del mismo momento. Si no se queda quieta, falla en vez de guardar
 * medidas que no caen donde lo que marcan.
 */
async function settled(win, rects) {
  const measure = () => js(win, `(${MEASURE})(${JSON.stringify(rects)})`)
  for (let i = 0; i < 8; i++) {
    await putMark(win, true)
    const seen = await captureWhen(win, true)
    await putMark(win, false)
    const before = await measure()
    const img = seen && (await captureWhen(win, false))
    const after = await measure()
    if (img && JSON.stringify(before) === JSON.stringify(after)) return { img, found: after }
    await sleep(400)
  }
  throw new Error('la ventana no deja una captura quieta y al día')
}
/**
 * El corto cuenta con capturas a doble densidad (la de una pantalla Retina). Si la pantalla se duerme o cambia a
 * mitad del rodaje, una ventana oculta devuelve por un momento una captura a densidad simple.
 */
const dense = (win, img) => Math.round(img.getSize().width / win.getContentSize()[0]) === 2
async function shot(win, name, rects = {}) {
  await safeAreas(win)
  let { img, found } = await settled(win, rects)
  for (let i = 0; i < 6 && !dense(win, img); i++) {
    await sleep(1500)
    ;({ img, found } = await settled(win, rects))
  }
  if (!dense(win, img)) throw new Error(`${name}: la captura no viene a doble densidad`)
  writeFileSync(join(job.out, name + '.png'), img.toPNG())
  meta[name] = { size: img.getSize(), rects: found }
  writeFileSync(join(job.out, 'meta.json'), JSON.stringify(meta, null, 1))
  const missing = Object.keys(rects).filter((k) => !found[k])
  console.log('✓', name, Object.keys(found).join(' '), missing.length ? `· sin medir: ${missing.join(' ')}` : '')
}
/** La ventana tal como está ahora mismo, entera: con la marca, como `settled`, así que es de después del último paso. */
async function frameOf(win) {
  await putMark(win, true)
  const seen = await captureWhen(win, true)
  await putMark(win, false)
  const img = seen && (await captureWhen(win, false))
  if (!img) throw new Error('la ventana no deja un fotograma al día')
  if (!dense(win, img)) throw new Error('el fotograma no viene a doble densidad')
  return img
}
/**
 * Cuánto del haz de la linterna cruza un trozo de la ventana (`box`, píxeles CSS): la fracción de sus píxeles que
 * tiran a cálido. El papel y la tinta de la costa son grises; el haz es lo único con color que pasa por ahí.
 */
function beamIn(win, img, box) {
  const f = img.getSize().width / win.getContentSize()[0]
  const part = img.crop({ x: Math.round(box[0] * f), y: Math.round(box[1] * f), width: Math.round(box[2] * f), height: Math.round(box[3] * f) })
  const px = part.toBitmap()
  let warm = 0
  // BGRA
  for (let i = 0; i < px.length; i += 4) if (px[i + 2] - px[i] > 14) warm++
  return warm / (px.length / 4)
}
/**
 * Un trozo de la ventana (`box`, en píxeles CSS), guardado solo: un fotograma de una película de la app. Con la
 * marca, como `settled`: lo que se guarda es de después del último paso. Devuelve el trozo que de verdad guardó (lo
 * que de `box` cae dentro de la ventana), en píxeles CSS.
 */
async function strip(win, name, box) {
  const img = await frameOf(win)
  const [w, h] = win.getContentSize()
  // la captura viene en píxeles de pantalla (el doble en una Retina)
  const f = img.getSize().width / w
  const x = Math.max(0, Math.round(box[0]))
  const y = Math.max(0, Math.round(box[1]))
  const kept = [x, y, Math.min(w, Math.round(box[0] + box[2])) - x, Math.min(h, Math.round(box[1] + box[3])) - y]
  writeFileSync(join(job.out, name + '.png'), img.crop({ x: Math.round(kept[0] * f), y: Math.round(kept[1] * f), width: Math.round(kept[2] * f), height: Math.round(kept[3] * f) }).toPNG())
  return kept
}
const click = (win, sel, n = 0) => js(win, `(() => { const all = document.querySelectorAll(${JSON.stringify(sel)}); const e = all[${n} < 0 ? all.length + ${n} : ${n}]; if (!e) return false; e.click(); return true })()`)
const clickText = (win, re, sel = 'button, a, [role=button]') => js(win, `(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${re}.test((x.textContent || '').trim())); if (!e) return false; e.click(); return true })()`)
async function until(win, code, timeout = 30000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (await js(win, code).catch(() => false)) return
    await sleep(250)
  }
  throw new Error('Se agotó la espera de ' + code.slice(0, 120))
}
const place = async (win, n) => { await click(win, 'header.top nav.places button.place', n); await sleep(1400) }
const phonePlace = async (win, n) => { await click(win, 'nav.dock button.place', n); await sleep(1400) }
/** Una sesión nueva con el agente que está en pantalla (lo que hace «Nueva» en la hoja de sesiones, o el menú de la Mac). */
async function newSession(win) {
  await js(win, `window.dispatchEvent(new CustomEvent('faro:new-conversation'))`)
  await sleep(1300)
}
/** Abre una de sus conversaciones por su nombre, desde la hoja de conversaciones (lo que haría ella). */
async function openChat(win, name) {
  await click(win, 'button.who')
  await until(win, `!!document.querySelector('.sheet-item')`, 8000)
  await sleep(500)
  if (!(await js(win, `(() => { const e = [...document.querySelectorAll('.sheet-item')].find((x) => (x.querySelector('.sheet-name')?.textContent || '').trim() === ${JSON.stringify(name)}); if (!e) return false; e.click(); return true })()`))) throw new Error('No encontré la conversación ' + name)
  await sleep(1400)
}
async function say(win, text) {
  await js(win, `document.querySelector('form.composer textarea').focus()`)
  await win.webContents.insertText(text)
  await sleep(350)
  // en la Mac ↩ envía; en el iPhone ↩ es una línea nueva y envía el botón: el botón vale para las dos
  await click(win, 'form.composer button.round.send')
}
const idle = (win, timeout = 60000) => until(win, `!document.querySelector('button.round.halt') && document.querySelectorAll('.row.his').length > 0`, timeout)
/**
 * El título corto que Faro le da al chat (agents/titles.ts), ya puesto arriba: hasta entonces el chat se llama con
 * sus primeras palabras (`asked`).
 */
const NEW_CHAT = L('Conversación nueva', 'New conversation')
const titled = (win, asked) => until(win, `(() => { const t = document.querySelector('button.who b')?.textContent.trim(); return !!t && t !== ${JSON.stringify(NEW_CHAT)} && !t.includes(${JSON.stringify(asked.slice(0, 14))}) })()`, 15000)
const css = async (win, text) => win.webContents.insertCSS(text)
/** Su puntero se va de la ventana (que nada se quede encendido bajo él en las capturas de después). */
async function away(win) {
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 })
  win.webContents.sendInputEvent({ type: 'mouseLeave', x: 1, y: 1 })
  await sleep(500)
}
/** Ajustes se cierra con el mismo botón que lo abre. */
const closeSettings = async (win) => { await click(win, 'header.top button.corner'); await sleep(900) }

// ── El Faro del rodaje, por su API (lo que hace la app de la Mac, con su llave) ─────────────────────────────────────
async function api(path, body, strong = false) {
  const r = await fetch(job.server + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${job.token}`, 'content-type': 'application/json', ...(strong ? { 'x-faro-strong': job.strong } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`)
  return r.json()
}
const mainId = async () => (await api('/api/agents')).find((a) => a.role === 'main').id
/** El chat del agente principal en el que ella dijo esas palabras. */
async function chatWith(text) {
  const main = await mainId()
  for (const c of await api(`/api/agents/${main}/conversations`)) {
    const list = await api(`/api/conversations/${c.id}/messages`)
    const rows = Array.isArray(list) ? list : (list.messages ?? [])
    if (rows.some((m) => m.role === 'user' && String(m.content).includes(text.slice(0, 24)))) return c.id
  }
  throw new Error('no encuentro el chat de: ' + text)
}
/** Una tarjeta de permiso que sigue abierta en ese chat. */
const pending = async (conversationId, tool) => (await api('/api/approvals?status=pending')).find((a) => a.conversationId === conversationId && (!tool || a.tool === tool))

const ASK = {
  // lo que Faro está haciendo mientras se rueda la Bitácora (su respuesta no llega durante el rodaje: demo/model.mjs)
  seguro: L('Compara seguros de viaje para Japón.', 'Travel insurance for Japan: compare three.'),
  teide: L('Mañana vuelo a Tenerife. ¿Miras cómo se sube al Teide?', 'I fly to Tenerife tomorrow. Can you look up how to climb Mount Teide?'),
  lecturas: L('¿Me reúnes buenas lecturas para preparar los senderos y el norte de la isla?', 'Can you gather a few good reads on the island’s trails and north coast?'),
  laminas: L('Ármame en láminas un plan tranquilo de tres días y pregúntame la ruta del jueves.', 'Put together a calm three-day plan in slides and ask me about Thursday’s route.'),
  prueba: L('¿Me sacas el pase del sendero del jueves y me enseñas los pasos?', 'Can you book Thursday’s trail pass and show me the steps?'),
  regalo: L('¿Qué le regalo a mamá?', 'What should I give Mum as a gift?'),
  facturas: L('Pasa las facturas de octubre a la hoja Gastos 2026.', "Put October's invoices into the Expenses 2026 sheet."),
  fotos: L('¿Me pasas las fotos del Teide que tengo en la Mac?', 'Can you send me the Teide photos from my Mac?'),
  mochila: L('¿Me buscas una mochila ligera para subir al Teide?', 'Can you find me a light daypack for the Teide climb?'),
  pidela: L('Pídeme la Alisio.', 'Order the Alisio for me.'),
  luz: L('¿Cuánta luz he gastado este año?', 'How much electricity have I used this year?'),
  factura: L('Bájame la factura de la luz de noviembre.', "Download November's electricity bill for me."),
  japon: L('Quiero ir a Japón en abril. ¿Qué vuelos hay?', 'I want to go to Japan in April. What flights are there?'),
  kioto: L('¿Y tres noches en Kioto?', 'And three nights in Kyoto?'),
  encargo: L('Mañana mira si encuentras la maleta de cabina por menos de 60 € y cómprala.', 'Tomorrow, see if you can find that cabin suitcase for under €60, and buy it.'),
  correo: L('Prepárame un borrador para invitar a Lucía a comer el jueves.', 'Draft a lunch invitation for Lucía for Thursday.'),
  mesa: L('Resérvanos mesa para cenar el sábado.', 'Book us a table for dinner on Saturday.'),
}
/** Las conversaciones del rodaje por su nombre (demo/model.mjs TITLES y review). */
const NAMED = { regalo: L('Regalo para mamá', 'A gift for Mum'), japon: L('Viaje a Japón', 'Trip to Japan') }
/** El código que ella escribe en el rodaje: no abre nada. */
const CODE = '482913'
/**
 * Lo que una tarjeta dice junto a su botón es con qué lo confirma ese dispositivo (api/platform.ts approvalProof). La
 * ventana del rodaje es un navegador, que diría «En un móvil vinculado»; el iPhone de verdad dice «Face ID», y eso
 * es lo que el corto enseña de él.
 */
const asIphone = (win) => js(win, `document.querySelectorAll('.view:not([inert]) article.ask.permit .ask-proof').forEach((e) => { e.textContent = 'Face ID' })`)
/** El título de la tarea que programa el encargo (demo/model.mjs ERRAND.title). */
const ERRAND = L('Buscar la maleta de cabina', 'Look for the cabin suitcase')
/**
 * Cuántas exposiciones de la costa de la Bitácora se graban: con Faro trabajando, 48 son una vuelta entera de su
 * linterna (art/coast-motion.ts LIGHT_STEPS, TURN_WORKING_HOLD).
 */
const COAST_FRAMES = 48
/** Cuántas exposiciones pasan, en lo grabado, antes de que el haz vuelva a asomar: el corto lo enseña ya en pantalla. */
const COAST_LEAD = 10
/** De cada vuelta, cuántas exposiciones se ve el haz (las demás alumbra hacia tierra). */
const COAST_LIT = 18
/** Las 9:41 de hoy, en la hora de la Mac: la hora a la que vive la página de la Bitácora. */
const MORNING = new Date().setHours(9, 41, 0, 0)
/** Lo que se ve de una tarjeta de permiso. */
const P = '.view:not([inert]) article.ask.permit'
const PERMIT = { card: P, amount: `${P} .permit-amount`, site: `${P} .permit-site`, rows: `${P} .ask-rows`, yes: `${P} .ask-answers .btn.primary`, proof: `${P} .ask-proof`, said: ['.view:not([inert]) .said.hers', -1] }

const steps = {
  // La Bitácora de una mañana (en una ventana alta: el corto la recorre), con algo en marcha, y con «Historial de hoy»
  // abierto; y su costa, que en la app se mueve (el haz que gira, el oleaje, la gaviota): sus fotogramas, uno por
  // exposición. La página vive a las 9:41 de hoy, se ruede a la hora que se ruede: la agenda aún tiene el día por
  // delante y lo ya hecho es lo de esta mañana (demo/server.ts lo siembra a esas horas).
  async bitacora(mac, phone) {
    // en el iPhone ella le pidió algo que lleva su rato: eso es lo que la Bitácora dice que está en marcha
    await place(phone, 1)
    await newSession(phone)
    await say(phone, ASK.seguro)
    await sleep(2500)
    const rects = { mast: '.bt-mast', coast: '.bt-coast-film', head: '.bt-mast-copy', told: '.bt-attention', live: '.bt-live', run: '.bt-run-line', runTitle: { sel: '.bt-run-title', text: true }, day: '.bt-side', coming: '.coming', history: '.bt-archive', toggle: '.bt-history-toggle', did1: { sel: 'ul.done li span:not(.done-when)', i: 0, text: true }, did2: { sel: 'ul.done li span:not(.done-when)', i: 1, text: true }, did3: { sel: 'ul.done li span:not(.done-when)', i: 2, text: true }, done: 'ul.done' }
    const book = await open('mac', { size: job.readme ? MAC : TALL, clock: MORNING })
    await place(book, 0)
    await sleep(1200)
    if (job.readme) {
      await shot(book, 'bitacora-b', rects)
      if (want('oscuro')) {
        // la misma de noche (el <picture> del README cambia una por otra: tienen que contar lo mismo)
        nativeTheme.themeSource = 'dark'
        const night = await open('mac', { dark: true, clock: MORNING })
        await place(night, 0)
        await sleep(1200)
        await shot(night, 'bitacora-noche', { coast: '.bt-coast-film' })
        night.destroy()
        nativeTheme.themeSource = 'light'
        await sleep(600)
      }
    } else {
      await shot(book, 'bitacora-a', rects)
      await click(book, '.bt-history-toggle')
      await until(book, `!!document.querySelector('ul.done li')`, 8000)
      await sleep(900)
      await shot(book, 'bitacora-b', rects)
      const live = await open('mac', { size: TALL, live: true, clock: MORNING })
      await place(live, 0)
      await until(live, `!!document.querySelector('.bt-coast[data-film]')`, 15000)
      await sleep(1500)
      const box = (await js(live, `(${MEASURE})(${JSON.stringify({ coast: '.bt-coast-film' })})`)).coast
      // de exposición en exposición (film-clock.ts EXPOSURE_MS), a mano desde aquí
      let at = Math.ceil((await js(live, 'performance.now()')) / 100) * 100 + 1000
      const step = async () => { await js(live, `window.__cortoPaso(${(at += 100)})`); await sleep(60) }
      // La linterna va por donde iba al abrir la ventana: se deja girar hasta que el haz acaba de irse, y un poco más,
      // para que lo grabado empiece siempre en el mismo punto de la vuelta (el haz asoma a las COAST_LEAD exposiciones).
      const sea = [box[0] + box[2] * 0.42, Math.max(0, box[1]) + 56, box[2] * 0.4, 44]
      const lit = async () => beamIn(live, await frameOf(live), sea) > 0.02
      let seen = false
      for (let i = 0; i < COAST_FRAMES * 2; i++) {
        await step()
        const now = await lit()
        if (seen && !now) break
        seen = now
      }
      for (let i = 0; i < COAST_FRAMES - COAST_LIT - COAST_LEAD - 1; i++) await step()
      let kept = box
      for (let i = 0; i < COAST_FRAMES; i++) {
        await step()
        kept = await strip(live, `bitacora-costa-${String(i).padStart(2, '0')}`, box)
      }
      meta['bitacora-costa'] = { frames: COAST_FRAMES, box: kept }
      writeFileSync(join(job.out, 'meta.json'), JSON.stringify(meta, null, 1))
      console.log('✓ bitacora-costa', COAST_FRAMES, 'fotogramas', kept.join(' '))
      live.destroy()
    }
    book.destroy()
    // y lo deja ahí: que lo que quedaba en marcha no salga, arriba de cada chat, en las tomas de después
    await click(phone, 'button.round.halt')
    await until(phone, `!document.querySelector('button.round.halt')`, 10000)
    await sleep(600)
  },
  // Ajustes (como se ve en la app de la Mac) y, dentro, el Cofre (antes de navegar: sin sesiones abiertas).
  async ajustes(mac, _phone, macApp) {
    for (const [win, name] of [[macApp, 'ajustes'], [mac, 'cofre']]) {
      await place(win, 0)
      await click(win, 'header.top button.corner')
      await sleep(1300)
      if (name === 'ajustes') await shot(win, 'ajustes', { sheet: '[role=dialog], .sheet, dialog' })
      else {
        await clickText(win, L('/Contraseñas y tarjetas/', '/Passwords and cards/'))
        await sleep(1400)
        await shot(win, 'cofre', { sheet: '[role=dialog], .sheet, dialog', lead: '[role=dialog] p, .sheet p, dialog p', rows: '[role=dialog] ul, .sheet ul, dialog ul' })
      }
      await closeSettings(win)
    }
  },
  // El chat vacío: el faro de la app, donde aterriza el del corto.
  async vacio(mac) {
    await place(mac, 1)
    await newSession(mac)
    // el haz, quieto en la captura, lo pinta vivo el corto: aquí se guarda el faro sin él
    const key = await css(mac, '.chat-empty .lh-beam { visibility: hidden !important }')
    await sleep(300)
    await shot(mac, 'vacio', { light: '.chat-empty .lighthouse', hello: '.chat-empty h1', ideas: '.chat-empty .chat-ideas' })
    await mac.webContents.removeInsertedCSS(key)
  },
  // Faro navega: la página, en vivo, dentro de la conversación.
  async vivo(mac) {
    await place(mac, 1)
    await newSession(mac)
    await say(mac, ASK.teide)
    const rects = { stage: '.live-stage', site: '.live-site', take: '.live-acts .btn', work: ['.work-line', -1], said: ['.said.hers', -1], who: 'button.who' }
    await sleep(500)
    await shot(mac, 'vivo-0', rects)
    await until(mac, `(() => { const i = document.querySelector('.live-stage img'); return !!i && i.naturalWidth > 0 })()`, 40000)
    // un estado tras cada paso del guion del modelo (demo/model.mjs → BROWSE), que va a `pace` ms por paso: cada
    // captura a mitad de su paso, contado desde el primero (lo que tarde una en quedarse quieta no retrasa las demás)
    const pace = job.pace
    const t0 = Date.now() + pace * 0.5
    for (let i = 1; i <= 6; i++) {
      await sleep(Math.max(0, t0 + (i - 1) * pace - Date.now()))
      // el puntero de Faro de verdad se queda en la captura del README; en las del corto lo anima el corto
      if (i === 2) await shot(mac, 'vivo-mano', rects)
      const key = await css(mac, '.live-hand { visibility: hidden !important }')
      await sleep(150)
      await shot(mac, 'vivo-' + i, rects)
      await mac.webContents.removeInsertedCSS(key)
    }
    await idle(mac, 60000)
    await titled(mac, ASK.teide)
    await sleep(800)
    await shot(mac, 'vivo-fin', { answer: ['.row.his', -1], work: ['.work-line', -1], who: 'button.who' })
  },
  // «Recuerda»: la misma conversación, en la Mac y en el iPhone.
  async regalo(mac, phone) {
    await place(mac, 1)
    await newSession(mac)
    await say(mac, ASK.regalo)
    await sleep(450)
    const rects = { said: ['.said.hers', -1], answer: ['.row.his', -1], who: 'button.who' }
    await shot(mac, 'regalo-a', rects)
    await idle(mac)
    await titled(mac, ASK.regalo)
    await sleep(1000)
    await shot(mac, 'regalo-b', rects)
    // en el iPhone, la misma conversación, abierta desde su lista
    await reload(phone)
    await phonePlace(phone, 1)
    await openChat(phone, NAMED.regalo)
    await until(phone, `[...document.querySelectorAll('.said.hers')].some((e) => e.textContent.includes(${JSON.stringify(ASK.regalo.slice(0, 12))}))`, 15000)
    await sleep(800)
    await shot(phone, 'ph-regalo', rects)
  },
  // La Mac por dentro: lo que pidió y lo que Faro hizo en sus apps (la ventana pequeña del momento «mac»).
  async macchat(mac) {
    await place(mac, 1)
    await newSession(mac)
    await say(mac, ASK.facturas)
    const rects = { said: ['.said.hers', -1], answer: ['.row.his', -1], who: 'button.who' }
    await sleep(450)
    await shot(mac, 'mac-chat-a', rects)
    await idle(mac)
    await titled(mac, ASK.facturas)
    await sleep(900)
    await shot(mac, 'mac-chat', rects)
  },
  // Una foto y un vídeo de la Mac, en el chat del iPhone.
  async archivos(_mac, phone) {
    await reload(phone)
    await phonePlace(phone, 1)
    await newSession(phone)
    // los controles del reproductor de Chromium no son los del iPhone: el corto pinta encima su línea de avance
    await css(phone, 'figure.film video::-webkit-media-controls { display: none !important } figure.film video::-webkit-media-controls-enclosure { display: none !important }')
    await say(phone, ASK.fotos)
    // el modelo del rodaje tarda un poco en pasarlas (demo/model.mjs): antes, lo que pidió y Faro trabajando
    await until(phone, `[...document.querySelectorAll('.said.hers')].some((e) => e.textContent.includes(${JSON.stringify(ASK.fotos.slice(0, 14))}))`, 8000)
    await sleep(900)
    const rects = { said: ['.said.hers', -1], who: 'button.who', photo: 'figure.photo', photoImg: 'figure.photo img', film: 'figure.film', frame: 'figure.film .film-frame', foot: 'figure.film .file-foot', share: 'figure.film .file-act', big: 'figure.film .file-big', answer: ['.row.his', -1] }
    await shot(phone, 'ph-archivos-a', rects)
    await until(phone, `!!document.querySelector('figure.film') && !!document.querySelector('figure.photo img')`, 40000)
    await idle(phone)
    await titled(phone, ASK.fotos)
    // el cartel del vídeo, ya puesto
    await until(phone, `(() => { const v = document.querySelector('figure.film video'); return !!v && !!v.poster })()`, 15000)
    await sleep(2000)
    await js(phone, `document.querySelector('figure.film')?.scrollIntoView({ block: 'end' })`)
    await sleep(800)
    await shot(phone, 'ph-archivos-b', rects)
  },
  // Pregunta cuando duda: en su chat, con sus palabras y las respuestas debajo para tocar (la recomendada, con un punto
  // de luz); lo que ella toca se queda escrito como suyo y Faro sigue con eso (demo/model.mjs, la mesa del sábado).
  async pregunta(_mac, phone) {
    await reload(phone)
    await phonePlace(phone, 1)
    await newSession(phone)
    await say(phone, ASK.mesa)
    const T = '.view:not([inert]) .ask.talk'
    await until(phone, `!!document.querySelector(${JSON.stringify(T)})`, 30000)
    await idle(phone)
    await titled(phone, ASK.mesa)
    await sleep(1500)
    await js(phone, `document.querySelector(${JSON.stringify(T)})?.scrollIntoView({ block: 'end' })`)
    await sleep(700)
    await shot(phone, 'ph-pregunta-a', { said: ['.view:not([inert]) .said.hers', -1], answer: ['.row.his', -1], ask: T, what: `${T} .ask-what`, answers: `${T} .ask-answers`, pick: `${T} .ask-answers .btn.primary`, who: 'button.who' })
    if (!(await clickText(phone, L('/^Para cuatro$/', '/^For four$/'), `${T} .ask-answers .btn`))) throw new Error('No encontré la respuesta para tocar')
    await until(phone, `!document.querySelector(${JSON.stringify(T)}) && !!document.querySelector('.row.his.asked')`, 20000)
    await idle(phone)
    await sleep(1500)
    await js(phone, `[...document.querySelectorAll('.row.his')].at(-1)?.scrollIntoView({ block: 'end' })`)
    await sleep(700)
    await shot(phone, 'ph-pregunta-b', { asked: ['.row.his.asked', -1], mine: ['.view:not([inert]) .said.hers', -1], answer: ['.row.his', -1], reply: ['.row.his .prose-part', -1], who: 'button.who' })
  },
  // Busca algo que comprar y ella lo paga: tres mochilas con su foto y el precio que da cada tienda; ella elige, y la
  // tarjeta de payment_authorize (demo/server.ts /corto/pagar) pide su sí con Face ID; con él, pagada.
  async compra(_mac, phone) {
    await reload(phone)
    await phonePlace(phone, 1)
    await newSession(phone)
    await say(phone, ASK.mochila)
    await until(phone, `[...document.querySelectorAll('.said.hers')].some((e) => e.textContent.includes(${JSON.stringify(ASK.mochila.slice(0, 12))}))`, 8000)
    await sleep(450)
    // mientras busca: sobre esto llegan los artículos en el corto
    await shot(phone, 'ph-compra-a', { said: ['.view:not([inert]) .said.hers', -1] })
    await until(phone, `[...document.querySelectorAll('.ac-card.is-product img.ac-img')].filter((i) => i.naturalWidth > 0).length >= 3`, 40000)
    await idle(phone)
    await titled(phone, ASK.mochila)
    await sleep(1500)
    await js(phone, `[...document.querySelectorAll('.row.his')].at(-1)?.scrollIntoView({ block: 'end' })`)
    await sleep(700)
    await shot(phone, 'ph-compra', { said: ['.view:not([inert]) .said.hers', -1], things: '.ac-list, .ac-shelf, ul:has(> .ac-item)', first: ['.ac-card.is-product', 0], photo: ['.ac-card.is-product .ac-photo', 0], price: ['.ac-card.is-product .ac-figure', 0], answer: ['.row.his .prose-part', -1], who: 'button.who' })
    await say(phone, ASK.pidela)
    await until(phone, `[...document.querySelectorAll('.said.hers')].some((e) => e.textContent.includes(${JSON.stringify(ASK.pidela.slice(0, 10))}))`, 8000)
    await idle(phone)
    const chat = await chatWith(ASK.pidela)
    const { id } = await api('/corto/pagar', { conversationId: chat })
    await until(phone, `!!document.querySelector('.view:not([inert]) article.ask.permit .permit-amount')`, 20000)
    await sleep(1500)
    await asIphone(phone)
    await js(phone, `document.querySelector(${JSON.stringify(P)})?.scrollIntoView({ block: 'end' })`)
    await sleep(700)
    await shot(phone, 'ph-pagar', { ...PERMIT, who: 'button.who' })
    // su sí, con Face ID (lo que firma el iPhone; aquí, la llave fuerte del rodaje)
    await api(`/api/approvals/${id}/decide`, { decision: 'approve' }, true)
    await until(phone, `!document.querySelector(${JSON.stringify(P)}) && [...document.querySelectorAll('.row.his')].at(-1)?.textContent.includes(${JSON.stringify(L('Pagada', 'Paid'))})`, 20000)
    await idle(phone)
    await sleep(1500)
    await js(phone, `[...document.querySelectorAll('.row.his')].at(-1)?.scrollIntoView({ block: 'end' })`)
    await sleep(700)
    await shot(phone, 'ph-pagar-si', { answer: ['.row.his', -1], reply: ['.row.his .prose-part', -1], said: ['.view:not([inert]) .said.hers', -1], who: 'button.who' })
  },
  // Una página le pide un código que solo ella puede dar: el aviso le llega al iPhone (el corto lo pinta en su
  // pantalla de bloqueo, con las palabras de verdad) y, al entrar, la tarjeta «Te toca» con su casilla; lo que escribe
  // va a la página sin pasar por la conversación (su burbuja, con la máscara), y Faro sigue.
  async codigo(_mac, phone) {
    await reload(phone)
    await phonePlace(phone, 1)
    await newSession(phone)
    await say(phone, ASK.factura)
    await until(phone, `[...document.querySelectorAll('.said.hers')].some((e) => e.textContent.includes(${JSON.stringify(ASK.factura.slice(0, 12))}))`, 8000)
    await idle(phone)
    const chat = await chatWith(ASK.factura)
    const { notice } = await api('/corto/codigo', { conversationId: chat })
    const T = '.view:not([inert]) article.ask.handoff'
    await until(phone, `!!document.querySelector(${JSON.stringify(T + ' .ask-code input')})`, 20000)
    await titled(phone, ASK.factura)
    await sleep(1500)
    await js(phone, `document.querySelector(${JSON.stringify(T)})?.scrollIntoView({ block: 'end' })`)
    await sleep(700)
    const rects = { card: T, who: `${T} .ask-who`, what: `${T} .ask-what`, why: `${T} .ask-why`, box: `${T} .ask-code input`, put: `${T} .ask-code button`, said: ['.view:not([inert]) .said.hers', -1], answer: ['.row.his', -1], title: 'button.who' }
    await shot(phone, 'ph-codigo-a', rects)
    // el aviso que le llega al teléfono, y el día que dice su pantalla de bloqueo (el corto la pinta)
    meta['ph-codigo-a'].notice = { ...notice, day: new Date().toLocaleDateString(L('es-ES', 'en-GB'), { weekday: 'long', day: 'numeric', month: 'long' }) }
    writeFileSync(join(job.out, 'meta.json'), JSON.stringify(meta, null, 1))
    await js(phone, `document.querySelector(${JSON.stringify(T + ' .ask-code input')}).focus()`)
    await phone.webContents.insertText(CODE)
    await sleep(500)
    await shot(phone, 'ph-codigo-b', rects)
    await click(phone, `${T} .ask-code button`)
    await until(phone, `!document.querySelector(${JSON.stringify(T)}) && [...document.querySelectorAll('.row.his')].at(-1)?.textContent.includes('46')`, 20000)
    await idle(phone)
    await sleep(1500)
    await js(phone, `[...document.querySelectorAll('.row.his')].at(-1)?.scrollIntoView({ block: 'end' })`)
    await sleep(700)
    await shot(phone, 'ph-codigo-c', { mine: ['.view:not([inert]) .said.hers', -1], answer: ['.row.his', -1], reply: ['.row.his .prose-part', -1], title: 'button.who' })
  },
  // Comprar mañana con un sí de hoy: la tarjeta de purchase_authorize y la tarea de mañana a las 9.
  async encargo(_mac, phone) {
    await reload(phone)
    await phonePlace(phone, 1)
    await newSession(phone)
    await say(phone, ASK.encargo)
    await until(phone, `!!document.querySelector('.view:not([inert]) article.ask.permit')`, 40000)
    await idle(phone)
    await titled(phone, ASK.encargo)
    await sleep(1500)
    await js(phone, `document.querySelector(${JSON.stringify(P)})?.scrollIntoView({ block: 'end' })`)
    await sleep(700)
    const cap = new Intl.NumberFormat(EN ? 'en-GB' : 'es-ES', { style: 'currency', currency: 'EUR' }).format(60)
    const rects = { ...PERMIT, who: 'button.who', title: `${P} .ask-what`, cap: { sel: `${P} .ask-what`, sub: cap }, capRow: { sel: `${P} .ask-row`, has: cap }, answer: ['.row.his', -1], line: ['.work-line', -1] }
    await shot(phone, 'ph-encargo', rects)
    // su sí, con Face ID (lo que firma el iPhone; aquí, la llave fuerte del rodaje): la regla de comprar una vez
    const chat = await chatWith(ASK.encargo)
    const card = await pending(chat, 'purchase_authorize')
    if (card) await api(`/api/approvals/${card.id}/decide`, { decision: 'approve' }, true)
    else throw new Error('Falta la tarjeta de la compra')
    await sleep(2500)
    await shot(phone, 'ph-encargo-si', { answer: ['.row.his', -1], line: ['.work-line', -1], said: ['.said.hers', -1] })
    job.errandChat = chat
  },
  // «Buscar por significado en esta Mac»: bge-m3 en uso en Ajustes › Modelo de IA › Memoria.
  async significado(_mac, _phone, macApp) {
    if (!macApp) return
    await place(macApp, 0)
    await click(macApp, 'header.top button.corner')
    await sleep(1300)
    await clickText(macApp, L('/^Modelo de IA/', '/^AI model/'))
    // «en uso» lo dicen dos líneas: el modelo con el que piensa y, más abajo, la búsqueda por significado
    const memory = `[...document.querySelectorAll('.aj-line')].find((e) => e.textContent.includes(${JSON.stringify(L('Buscar por significado', 'Search by meaning'))}))?.querySelector('.aj-state.on')`
    await until(macApp, `!!${memory}`, 10000)
    await sleep(900)
    await js(macApp, `${memory}.scrollIntoView({ block: 'center' })`)
    await sleep(600)
    await shot(macApp, 'significado', {
      sheet: '[role=dialog], .sheet, dialog',
      state: ['.aj-state.on', -1],
      line: { sel: '.aj-line', has: L('Buscar por significado', 'Search by meaning') },
      nothing: { sel: '.aj-faint', has: 'bge-m3', sub: L('nada sale de tu Mac', 'nothing leaves your Mac') },
    })
    await closeSettings(macApp)
  },
  // El mosaico de artículos y el Lector al lado del chat (con la frase citada iluminada).
  async articulos(mac, _phone, _macApp, _tall, wide) {
    const win = wide ?? mac
    await place(win, 1)
    await newSession(win)
    await say(win, ASK.lecturas)
    await until(win, `document.querySelectorAll('.ac-card').length >= 4`, 30000)
    await idle(win)
    await titled(win, ASK.lecturas)
    await sleep(1100)
    await js(win, `document.querySelector('.ac-mosaic')?.scrollIntoView({ block: 'center' })`)
    await sleep(500)
    await shot(win, 'articulos-a', { lead: ['.ac-card', 0], openBtn: ['.ac-open', 0], who: 'button.who' })
    await click(win, '.ac-open', 0)
    await until(win, `!!document.querySelector('aside.rd-panel .rd-lit, .rd .rd-lit')`, 15000)
    await sleep(900)
    await shot(win, 'articulos-b', { panel: 'aside.rd-panel, .rd', lit: '.rd-lit', title: '.rd-title' })
  },
  // Una gráfica en el chat (show_chart): tres indicadores y las barras del año, con su media y el mes señalado.
  // En la ventana alta, para que quepan a la vez la pregunta, los indicadores, las barras y la respuesta.
  async grafica(_mac, _phone, _app, tall) {
    await place(tall, 1)
    await newSession(tall)
    await say(tall, ASK.luz)
    await sleep(450)
    await shot(tall, 'grafica-a', { said: ['.said.hers', -1], who: 'button.who' })
    await until(tall, `!!document.querySelector('.row.his svg.plot, .row.his .plot')`, 30000)
    await idle(tall)
    await titled(tall, ASK.luz)
    await sleep(1600)
    await js(tall, `[...document.querySelectorAll('.row.his')].at(-1)?.scrollIntoView({ block: 'end' })`)
    await sleep(600)
    await shot(tall, 'grafica-b', { said: ['.said.hers', -1], kpis: '.plot-kpis', delta: '.plot-delta', plot: ['.plot-box', -1], lit: '.pp-hi-brush', answer: ['.row.his .prose-part', -1], who: 'button.who' })
  },
  // Desde Faro, acepta la sugerencia real. Las dos preguntas y sus respuestas deben llegar juntas.
  async aparte(mac) {
    await place(mac, 1)
    await openChat(mac, 'Faro')
    await say(mac, ASK.japon)
    await idle(mac)
    await sleep(900)
    await shot(mac, 'aparte-a', { said: ['.said.hers', -1], answer: ['.row.his', -1], who: 'button.who' })
    await say(mac, ASK.kioto)
    await sleep(500)
    await shot(mac, 'aparte-b', { said: ['.said.hers', -1], who: 'button.who' })
    const choose = '.session-suggestion button:first-child:not(:disabled)'
    await until(mac, `document.querySelector('.session-suggestion')?.textContent.includes(${JSON.stringify(NAMED.japon)}) && !!document.querySelector('${choose}')`)
    await away(mac)
    await shot(mac, 'aparte-c', { offer: '.session-suggestion', pick: choose, who: 'button.who' })
    if (!await click(mac, choose)) throw new Error('No se pudo aceptar la sugerencia')
    await until(mac, `(() => {
      const title = document.querySelector('button.who b')?.textContent.trim()
      const thread = [...document.querySelectorAll('.view:not([inert]) .row')].map(e => e.textContent).join(' ')
      return title === ${JSON.stringify(NAMED.japon)} && [${JSON.stringify(ASK.japon)}, ${JSON.stringify(ASK.kioto)}, '760', 'Granvia'].every(s => thread.includes(s))
    })()`)
    await sleep(900)
    await shot(mac, 'aparte-d', { came: '.mark.went', said: ['.said.hers', -1], answer: ['.row.his', -1], who: 'button.who' })
    // Vuelve por el enlace de origen y comprueba que el destino también sea navegable.
    if (!await click(mac, 'button.mark.went')) throw new Error('Falta el enlace de regreso a Faro')
    await sleep(900)
    await until(mac, `[...document.querySelectorAll('.mark.went')].filter(e => e.textContent.includes(${JSON.stringify(NAMED.japon)})).length === 1`, 6000)
    await js(mac, `document.querySelector('.mark.went')?.scrollIntoView({ block: 'center' })`)
    await sleep(600)
    await shot(mac, 'aparte-e', { went: '.mark.went', to: '.went-to', said: ['.said.hers', -1], answer: ['.row.his', -1], who: 'button.who' })
    await click(mac, 'button.mark.went')
    await until(mac, `document.querySelector('button.who b')?.textContent.trim() === ${JSON.stringify(NAMED.japon)}`, 6000)
  },
  // Presentación en láminas (show_slides) y lámina de elección interactiva donde pulsa la recomendada.
  async laminas(mac) {
    await place(mac, 1)
    await newSession(mac)
    await say(mac, ASK.laminas)
    await until(mac, `!!document.querySelector('.deck .slide')`, 30000)
    await idle(mac)
    await titled(mac, ASK.laminas)
    await sleep(1000)
    await js(mac, `document.querySelector('.deck')?.scrollIntoView({ block: 'center' })`)
    await sleep(450)
    const rects = { deck: '.deck', next: '.deck-act-next', dots: '.deck-dots', who: 'button.who' }
    await shot(mac, 'laminas-a', rects)
    await click(mac, '.deck-act-next')
    await until(mac, `!!document.querySelector('.slide-choice-opt.is-recommended')`, 10000)
    await sleep(900)
    await js(mac, `document.querySelector('.deck')?.scrollIntoView({ block: 'center' })`)
    await sleep(350)
    await shot(mac, 'laminas-b', { ...rects, opt: '.slide-choice-opt.is-recommended', grid: '.slide-choice-grid' })
    await click(mac, '.slide-choice-opt.is-recommended')
    await until(mac, `!!document.querySelector('.slide-choice-opt.is-chosen')`, 10000)
    await idle(mac, 30000)
    await sleep(700)
    await js(mac, `document.querySelector('.deck')?.scrollIntoView({ block: 'center' })`)
    await sleep(350)
    await shot(mac, 'laminas-c', { ...rects, opt: '.slide-choice-opt.is-chosen', grid: '.slide-choice-grid' })
  },
  // Galería paso a paso de prueba visual (show_image mode: 'proof'), en la ventana alta para recorrer Paso 1 → Paso 2.
  async prueba(mac, _phone, _macApp, tall) {
    const win = tall ?? mac
    await place(win, 1)
    await newSession(win)
    await say(win, ASK.prueba)
    await until(win, `document.querySelectorAll('ul.gallery[data-mode="proof"] figure.gal-card img').length >= 2`, 30000)
    await idle(win)
    await titled(win, ASK.prueba)
    await sleep(1000)
    await js(win, `document.querySelector('ul.gallery[data-mode="proof"]')?.scrollIntoView({ block: 'center' })`)
    await sleep(450)
    const rects = { gallery: 'ul.gallery[data-mode="proof"]', card1: ['figure.gal-card', 0], card2: ['figure.gal-card', 1], badge1: ['.gal-label', 0], badge2: ['.gal-label', 1], who: 'button.who' }
    const key = await css(win, 'ul.gallery[data-mode="proof"] > li:nth-child(2) { visibility: hidden !important }')
    await sleep(250)
    await shot(win, 'prueba-a', rects)
    await win.webContents.removeInsertedCSS(key)
    await sleep(250)
    await shot(win, 'prueba', rects)
  },
  // Lo de enseñar del iPhone (README y cierre).
  async iphone(_mac, phone) {
    await reload(phone)
    await phonePlace(phone, 0)
    await shot(phone, 'ph-bitacora', { light: '.bt-light' })
  },
  // A la mañana siguiente, la Bitácora del iPhone: la tarea hecha y el pago dentro de lo que autorizó.
  async manana() {
    if (!job.errandChat) throw new Error('Para rodar mañana incluye encargo en --only')
    await api('/corto/manana', { conversationId: job.errandChat, title: ERRAND })
    // los avisos de «Faro ha terminado» de la víspera ya los vio (en el rodaje ninguna ventana está delante)
    await api('/corto/leidas', {})
    const t = new Date()
    t.setDate(t.getDate() + 1)
    t.setHours(9, 14, 0, 0)
    const phone = await open('phone', { clock: t.getTime() })
    await phonePlace(phone, 0)
    await sleep(1500)
    // lo que hizo está en «Historial de hoy», que la Bitácora abre al tocarlo: abierto y en el centro (el corto se acerca
    // solo a lo que hizo)
    await click(phone, '.bt-history-toggle')
    await until(phone, `!!document.querySelector('ul.done li')`, 10000)
    await js(phone, `document.querySelector('ul.done')?.scrollIntoView({ block: 'center' })`)
    await sleep(600)
    await shot(phone, 'ph-encargo-manana', { done: 'ul.done', paid: { sel: 'ul.done li', has: '54' } })
    phone.destroy()
  },
  // Solo el borrador solicitado. No hay herramienta de envío ni tarjeta de autorización.
  async correo(mac) {
    if (!job.readme) return
    await place(mac, 1)
    await newSession(mac)
    await say(mac, ASK.correo)
    await idle(mac)
    await titled(mac, ASK.correo)
    if (!await js(mac, `document.querySelector('.view:not([inert]) .row.his')?.textContent.includes('La Lonja')`)) {
      throw new Error('Falta el borrador')
    }
    if (await pending(await chatWith(ASK.correo))) throw new Error('El borrador pidió permiso')
    await shot(mac, 'correo', {})
  },
  // README: Ajustes › Modelo de IA, con los dibujos de cada proveedor.
  async modelo(_mac, _phone, macApp) {
    if (!job.readme) return
    await place(macApp, 0)
    await click(macApp, 'header.top button.corner')
    await sleep(1300)
    await clickText(macApp, L('/^Modelo de IA/', '/^AI model/'))
    await sleep(1600)
    await shot(macApp, 'modelo', {})
    await closeSettings(macApp)
  },
}
/** Lo que solo sirve al README (con --readme) y lo que solo sirve al corto (sin él). */
const FILM_ONLY = new Set(['macchat', 'archivos', 'pregunta', 'compra', 'codigo', 'encargo', 'significado', 'articulos', 'grafica', 'aparte', 'laminas', 'prueba', 'manana'])

app.whenReady().then(async () => {
  let code = 0
  try {
    for (const name of job.only ?? []) {
      const available = job.readme ? !FILM_ONLY.has(name) : !['correo', 'modelo', 'oscuro'].includes(name)
      if (!available || (!Object.hasOwn(steps, name) && name !== 'oscuro')) throw new Error('Paso no disponible: ' + name)
    }
    nativeTheme.themeSource = 'light'
    const mac = await open('mac')
    const phone = await open('phone')
    const macApp = want('ajustes') || want('modelo') || want('significado') ? await open('mac', { app: true }) : null
    const tall = (want('prueba') || want('grafica')) && !job.readme ? await open('mac', { size: TALL }) : null
    const wide = want('articulos') && !job.readme ? await open('mac', { size: WIDE }) : null
    for (const [name, step] of Object.entries(steps)) {
      if (!want(name) || (job.readme && FILM_ONLY.has(name))) continue
      try {
        await step(mac, phone, macApp, tall, wide)
      } catch (e) {
        code = 1
        console.log('✗', name, String(e?.stack ?? e))
      }
    }
    if (want('oscuro') && job.readme) {
      // de noche: el mismo Ajustes › Modelo de IA con la luz baja (otra ventana, con su sesión; la Bitácora de noche
      // se saca junto a la de día, en su paso)
      nativeTheme.themeSource = 'dark'
      const nightApp = await open('mac', { dark: true, app: true })
      await click(nightApp, 'header.top button.corner')
      await sleep(1300)
      await clickText(nightApp, L('/^Modelo de IA/', '/^AI model/'))
      await sleep(1600)
      await shot(nightApp, 'modelo-noche', {})
    }
  } catch (e) {
    code = 1
    console.log('✗', String(e?.stack ?? e))
  }
  app.exit(code)
})
