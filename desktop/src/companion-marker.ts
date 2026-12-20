import { BrowserWindow, screen, type Rectangle } from 'electron'

type Mark = { kind: 'point' | 'circle' | 'note' | 'underline'; width?: number; x: number; y: number; label: string }

function parse(data: unknown): Mark | 'clear' | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return
  const { kind = 'point', x, y, width, label = '' } = data as Record<string, unknown>
  if (kind === 'clear') return 'clear'
  if (kind !== 'point' && kind !== 'circle' && kind !== 'note' && kind !== 'underline') return
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || typeof label !== 'string') return
  if (kind === 'underline' && (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || width > 280)) return
  const text = label.slice(0, 512).replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim()
  const chars = Array.from(text)
  return { kind, x, y, width: kind === 'underline' ? width as number : undefined, label: chars.length > 96 ? chars.slice(0, 95).join('') + '…' : text }
}

function contains(b: Rectangle, p: Mark) {
  return p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height
}

// Global DIP throughout, including monitors above or to the left of the primary one.
// Clamp the window, never the target: pointing at the nearest display can indicate the wrong control.
function placement(p: Mark) {
  const b = screen.getAllDisplays().find(d => d.id !== -1 && contains(d.bounds, p))?.bounds
  if (!b) return
  const width = Math.min(b.width, 336), height = Math.min(b.height, 224)
  const x = Math.max(b.x, Math.min(Math.round(p.x - width / 2), b.x + b.width - width))
  const y = Math.max(b.y, Math.min(Math.round(p.y - height / 2), b.y + b.height - height))
  return { x, y, width, height }
}

const ink = {
  point: 'M 40 29 Q 37 10 9 6 M 18 2 L 8 6 L 14 15',
  circle: 'M 24 -23 C -4 -36 -42 -20 -42 3 C -42 32 37 37 42 2 C 45 -15 24 -29 5 -27',
  note: 'M 4 4 L 11 11 H 34 V 25 L 27 32 H 11 V 11 M 27 32 V 25 H 34 M 17 17 H 28 M 17 22 H 23',
}

function page(p: Mark, b: Rectangle) {
  const x = p.x - b.x, y = p.y - b.y
  const below = y <= b.height / 2
  // Shorten the arc on the side facing an edge, leaving the target inside the ring.
  const dx = p.kind === 'circle' ? Math.max(0, Math.min(16, (46 - Math.min(x, b.width - x)) / 2)) : 0
  const dy = p.kind === 'circle' ? Math.max(0, Math.min(10, (32 - Math.min(y, b.height - y)) / 2)) : 0
  const side = below ? `top:${y + 40}px` : `bottom:${b.height - y + 40}px`
  const align = x < b.width / 3 ? 'start' : x > 2 * b.width / 3 ? 'end' : 'center'
  const label = p.label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  // Stay inside the chosen display. The stroke always runs left to right, including at a seam.
  const underline = p.kind === 'underline'
  const left = Math.max(-x, -(p.width ?? 0) / 2)
  const right = Math.min(b.width - x, (p.width ?? 0) / 2)
  const path = p.kind === 'underline'
    ? ['M', left, 1, 'Q', (left + right) / 2, 3, right, 0].join(' ')
    : ink[p.kind]
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Faro</title>
<style>
  body { margin:0; overflow:hidden; color:#181818; pointer-events:none }
  svg { position:absolute; left:${x - 48}px; top:${y - 38}px; overflow:visible;
    transform:scale(${!underline && x > b.width / 2 ? -1 : 1},${underline || below ? 1 : -1}); filter:drop-shadow(0 2px 3px #0003) }
  path { fill:none; stroke-linecap:round; stroke-linejoin:round }
  aside { position:absolute; ${side}; left:10px; right:10px; display:flex; justify-content:${align} }
  span { min-width:0; padding:9px 14px; background:#fffdf7; border:1px solid #18181838;
    border-radius:14px; box-shadow:0 2px 9px #0002,inset 0 -3px #e9cd88;
    font:500 14px/19px -apple-system,system-ui,sans-serif; overflow-wrap:anywhere }
  bdi { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden }
  @media (prefers-reduced-motion:no-preference) {
    path { stroke-dasharray:1; animation:draw .36s ease-out }
    aside { animation:appear .24s .12s ease-out backwards }
    .light { transform-box:fill-box; transform-origin:center; animation:shine 1.25s ease-out 2 }
    @keyframes draw { from { stroke-dashoffset:1 } to { stroke-dashoffset:0 } }
    @keyframes appear { from { opacity:0; transform:translateY(${below ? -4 : 4}px) } }
    @keyframes shine { 50% { transform:scale(1.15); opacity:.74 } }
  }
</style>
<svg width="96" height="76" viewBox="-48 -38 96 76">
  <defs><radialGradient id="lamp">
    <stop stop-color="#ffd778" stop-opacity="${p.kind === 'circle' ? 0 : 1}"/>
    <stop offset="65%" stop-color="#ffd778" stop-opacity=".75"/>
    <stop offset="100%" stop-color="#edb64e" stop-opacity="0"/>
  </radialGradient></defs>
  <g transform="translate(${dx} ${dy}) scale(${1 - dx / 42} ${1 - dy / 28})">
    <ellipse style="display:${underline ? 'none' : 'inline'}" class="light" rx="${p.kind === 'circle' ? 52 : 15}" ry="${p.kind === 'circle' ? 34 : 15}" fill="url(#lamp)" opacity=".48"/>
    <path pathLength="1" stroke="white" stroke-width="5" vector-effect="non-scaling-stroke" d="${path}"/>
    <path pathLength="1" stroke="${underline ? '#b56812' : 'currentColor'}" stroke-width="2.3" vector-effect="non-scaling-stroke" d="${path}"/>
  </g>
  ${p.kind === 'circle' || underline ? '' : '<circle r="3.5" fill="#ffd778" stroke="currentColor" stroke-width="1.5"/>'}
</svg>
${label ? `<aside><span><bdi>${label}</bdi></span></aside>` : ''}`
}

/** A single inert overlay. The target app keeps both keyboard focus and all mouse events. */
export class CompanionMarker {
  private win?: BrowserWindow
  private timer?: ReturnType<typeof setTimeout>
  private invalidate = () => this.clear()

  show(data: unknown): boolean {
    this.clear()
    try {
      const mark = parse(data)
      if (mark === 'clear') return true
      if (!mark) return false
      const bounds = placement(mark)
      if (!bounds) return false
      const win = new BrowserWindow({
        ...bounds, type: 'panel', show: false, focusable: false, frame: false, transparent: true,
        hasShadow: false, roundedCorners: false, resizable: false, fullscreenable: false,
        skipTaskbar: true, hiddenInMissionControl: true, backgroundColor: '#00000000',
        webPreferences: {
          sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false,
          focusOnNavigation: false, devTools: false, partition: 'faro-companion-marker',
        },
      })
      this.win = win
      win.setIgnoreMouseEvents(true)
      win.setContentProtection(true)
      win.setAlwaysOnTop(true, 'floating')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', e => e.preventDefault())
      // macOS may move a window away from the menu bar. Draw from its actual content origin.
      const content = win.getContentBounds()
      if (!contains(content, mark)) { this.clear(); return false }
      const retire = () => { if (this.win === win) this.clear() }
      win.once('closed', retire)
      win.webContents.once('render-process-gone', retire)
      screen.once('display-removed', this.invalidate)
      screen.once('display-metrics-changed', this.invalidate)
      this.timer = setTimeout(retire, 20_000)
      const url = 'data:text/html;charset=utf-8;base64,' + Buffer.from(page(mark, content)).toString('base64')
      void win.loadURL(url).then(() => {
        if (this.win === win && !win.isDestroyed()) win.showInactive()
      }).catch(retire)
      return true
    } catch {
      this.clear()
      return false
    }
  }

  clear(): void {
    const win = this.win
    if (!win) return
    this.win = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    screen.removeListener('display-removed', this.invalidate)
    screen.removeListener('display-metrics-changed', this.invalidate)
    if (!win.isDestroyed()) win.destroy()
  }
}
