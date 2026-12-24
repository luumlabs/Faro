// The hidden browser the README's pictures are taken with. make.ts tells it what to open, what to do there and what to keep.
import { app, BrowserWindow, nativeImage, session, type NativeImage } from 'electron'
import { writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { animated, still, type Frame } from './webp.ts'

const PHONE = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36'
/** What did not change is not sent again, in squares of so many pixels. */
const SQUARE = 8

app.setPath('userData', process.argv.at(-1)!)
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.dock?.hide()
app.on('window-all-closed', () => undefined)

const pages: BrowserWindow[] = []
function window(width: number, height: number, dpr: number): BrowserWindow {
  const page = new BrowserWindow({ show: false, width, height, useContentSize: true, transparent: true, webPreferences: { offscreen: { useSharedTexture: false, deviceScaleFactor: dpr }, backgroundThrottling: false } })
  page.webContents.setFrameRate(60)
  page.webContents.on('console-message', ({ level, message }) => { if (level === 'error') process.send!({ wrong: message }) })
  return page
}
/** Runs an expression in the page; what goes wrong there is told with its own words. */
async function run(page: number, code: string): Promise<any> {
  const { value, error } = await pages[page]!.webContents.executeJavaScript(`(async () => { try { return { value: await (${code}) } } catch (error) { return { error: String(error?.stack ?? error) } } })()`, true)
  if (error) throw new Error(error)
  return value
}
/** The page as it is now. */
async function look(page: number, settle = 0): Promise<NativeImage> {
  await wait(settle)
  const { webContents } = pages[page]!
  return new Promise((seen) => {
    webContents.once('paint', (_event, _dirty, image) => seen(image))
    webContents.invalidate()
  })
}

let encoder: Promise<BrowserWindow> | undefined
async function blank(): Promise<BrowserWindow> {
  const page = window(10, 10, 1)
  await page.loadURL('about:blank')
  return page
}
/** A picture as the browser writes it in WebP. */
async function webp(image: NativeImage, quality: number): Promise<Buffer> {
  const { webContents } = await (encoder ??= blank())
  const written: string = await webContents.executeJavaScript(`(async () => {
    const image = new Image()
    image.src = 'data:image/png;base64,${image.toPNG().toString('base64')}'
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width; canvas.height = image.height
    canvas.getContext('2d').drawImage(image, 0, 0)
    return canvas.toDataURL('image/webp', ${quality})
  })()`)
  return Buffer.from(written.split(',')[1]!, 'base64')
}
/** A color as the bytes of a bitmap have it. */
const bytes = (color: string) => [5, 3, 1].map((at) => parseInt(color.slice(at, at + 2), 16))
/** The colors of what is drawn on nothing. What is half clear keeps all of its own, and what is empty takes the page's, which it will not show. */
function colors(clear: NativeImage, ground: string): NativeImage {
  const bitmap = clear.toBitmap(), plain = bytes(ground)
  for (let at = 0; at < bitmap.length; at += 4) {
    const alpha = bitmap[at + 3]!
    for (let c = 0; c < 3; c++) bitmap[at + c] = alpha ? Math.min(255, Math.round((bitmap[at + c]! * 255) / alpha)) : plain[c]!
    bitmap[at + 3] = 255
  }
  return nativeImage.createFromBitmap(bitmap, clear.getSize())
}
/** Its picture over the color of the page it will be on, and what of it shows. */
async function both(page: number, ground: string, settle: number): Promise<{ over: NativeImage; clear: NativeImage }> {
  const on = (color: string) => run(page, `document.documentElement.style.background = '${color}'`)
  await on('transparent')
  const clear = await look(page, settle)
  await on(ground)
  return { clear, over: await look(page, settle) }
}

type Piece = Omit<Frame, 'webp' | 'mask' | 'ms'> & { picture: NativeImage; clear: NativeImage }
const written = async ({ picture, clear, ...place }: Piece, ms: number, quality: number): Promise<Frame> => ({ webp: await webp(picture, quality), mask: await webp(clear, 0.5), ...place, ms })

/**
 * Says of each image what it has that the one before had not, to be laid over it. Squares that change by less than
 * `least` are left as they were while they move; at rest they are shown as they are. What is left out is clear, and
 * plain `ground` under that, which weighs nothing, but for the squares beside one that shows: their color runs into it.
 */
function differ(first: NativeImage, least: number, ground: string): (image: NativeImage) => Piece | undefined {
  const { width, height } = first.getSize(), plain = Buffer.from([...bytes(ground), 255])
  const across = Math.ceil(width / SQUARE), down = Math.ceil(height / SQUARE)
  // The image before as it came, and what the film shows by now.
  let before = first.toBitmap(), was = before
  return (image) => {
    const now = image.toBitmap(), shows = new Uint8Array(across * down)
    let left = across, top = down, right = 0, bottom = 0
    for (let row = 0; row < down; row++) for (let column = 0; column < across; column++) {
      let sum = 0, most = 0, moves = false
      for (let y = row * SQUARE, last = Math.min(height, y + SQUARE); y < last; y++) for (let at = (y * width + column * SQUARE) * 4, end = (y * width + Math.min(width, (column + 1) * SQUARE)) * 4; at < end; at += 4) {
        const by = Math.abs(now[at]! - was[at]!) + Math.abs(now[at + 1]! - was[at + 1]!) + Math.abs(now[at + 2]! - was[at + 2]!)
        sum += by
        if (by > most) most = by
        moves ||= now[at] !== before[at] || now[at + 1] !== before[at + 1] || now[at + 2] !== before[at + 2]
      }
      if (!sum || (moves && sum / SQUARE ** 2 < least && most < least * 4)) continue
      shows[row * across + column] = 1
      left = Math.min(left, column); top = Math.min(top, row); right = Math.max(right, column + 1); bottom = Math.max(bottom, row + 1)
    }
    before = now
    if (!right) return
    const beside = (row: number, column: number) => {
      for (let y = Math.max(0, row - 1); y <= Math.min(down - 1, row + 1); y++) for (let x = Math.max(0, column - 1); x <= Math.min(across - 1, column + 1); x++) if (shows[y * across + x]) return true
      return false
    }
    const [seen, shown, kept] = [Buffer.from(now), Buffer.from(now), Buffer.from(now)]
    for (let row = 0; row < down; row++) for (let column = 0; column < across; column++) {
      if (shows[row * across + column]) continue
      const far = !beside(row, column)
      for (let y = row * SQUARE, last = Math.min(height, y + SQUARE); y < last; y++) {
        const at = (y * width + column * SQUARE) * 4, end = (y * width + Math.min(width, (column + 1) * SQUARE)) * 4
        seen.fill(0, at, end)
        if (far) shown.fill(plain, at, end)
        was.copy(kept, at, at, end)
      }
    }
    was = kept
    const place = { x: left * SQUARE, y: top * SQUARE, width: Math.min(width, right * SQUARE) - left * SQUARE, height: Math.min(height, bottom * SQUARE) - top * SQUARE }
    const part = (bitmap: Buffer) => nativeImage.createFromBitmap(bitmap, { width, height }).crop(place)
    return { picture: part(shown), clear: part(seen), ...place }
  }
}

/** What is being filmed, by its page. */
const takes = new Map<number, () => Promise<void>>()

const does = {
  async open({ url, width, height, dpr = 1, phone = false, lang, before }: { url: string; width: number; height: number; dpr?: number; phone?: boolean; lang?: string; before?: string }) {
    const page = window(width, height, dpr), { debugger: tools } = page.webContents
    await page.loadURL('about:blank')
    tools.attach('1.3')
    if (lang) {
      await tools.sendCommand('Emulation.setUserAgentOverride', { userAgent: phone ? PHONE : page.webContents.getUserAgent(), acceptLanguage: lang })
      await tools.sendCommand('Emulation.setLocaleOverride', { locale: lang })
    }
    if (before) {
      await tools.sendCommand('Page.enable')
      await tools.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: before })
    }
    await page.loadURL(url)
    if (phone) await tools.sendCommand('Emulation.setSafeAreaInsetsOverride', { insets: { top: 62, bottom: 34, topMax: 62, bottomMax: 34 } })
    return pages.push(page) - 1
  },
  js: ({ page, code }: { page: number; code: string }) => run(page, code),
  close({ page }: { page: number }) { pages[page]!.destroy() },
  shot: async ({ page }: { page: number }) => (await look(page, 250)).toDataURL(),
  async still({ page, file, ground, quality = 0.95 }: { page: number; file: string; ground: string; quality?: number }) {
    const clear = await look(page, 250), { width, height } = clear.getSize()
    writeFileSync(file, still(width, height, await webp(colors(clear, ground), quality), await webp(clear, 0.5)))
  },
  /** The page draws each of its `count` frames when `frame(i)` is called in it. It fills its place: nothing shows through. */
  async film({ page, file, ground, count, ms }: { page: number; file: string; ground: string; count: number; ms: number }) {
    await run(page, 'frame(0)')
    const { over } = await both(page, ground, 250), size = over.getSize(), next = differ(over, 1.6, ground)
    const frames = [await written({ picture: over, clear: over, x: 0, y: 0, ...size }, ms, 0.92)]
    for (let i = 1; i < count; i++) {
      await run(page, `frame(${i})`)
      const piece = next(await look(page))
      if (piece) frames.push(await written(piece, ms, 0.74))
      else frames.at(-1)!.ms += ms
    }
    writeFileSync(file, animated(size.width, size.height, frames))
  },
  /** What the page shows as it happens, until `cut`. */
  async record({ page, file, ground, rate }: { page: number; file: string; ground: string; rate: number }) {
    const { over, clear } = await both(page, ground, 250), size = over.getSize(), next = differ(over, 1.6, ground), { webContents } = pages[page]!
    const pieces: { piece: Piece; at: number }[] = [{ piece: { picture: colors(clear, ground), clear, x: 0, y: 0, ...size }, at: performance.now() }]
    const painted = (_event: unknown, _dirty: unknown, image: NativeImage) => {
      const piece = next(image)
      if (piece) pieces.push({ piece, at: performance.now() })
    }
    webContents.setFrameRate(rate)
    webContents.on('paint', painted)
    takes.set(page, async () => {
      webContents.off('paint', painted)
      const ends = performance.now(), frames: Frame[] = []
      for (const [i, { piece, at }] of pieces.entries()) frames.push(await written(piece, Math.round((pieces[i + 1]?.at ?? ends) - at), i ? 0.85 : 0.92))
      writeFileSync(file, animated(size.width, size.height, frames))
    })
  },
  cut: ({ page }: { page: number }) => takes.get(page)!(),
}

type Asked = { id: number; op: keyof typeof does; what: any }
process.on('message', ({ id, op, what }: Asked) => {
  Promise.resolve(does[op](what) as unknown).then((value) => process.send!({ id, value }), (error) => process.send!({ id, error: `${op}: ${error?.stack ?? JSON.stringify(error)}` }))
})
void app.whenReady().then(() => {
  // Whatever a page asks of this Mac, the answer is no, and nobody is asked.
  session.defaultSession.setPermissionRequestHandler((_page, _what, answer) => answer(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  process.send!({ ready: true })
})
