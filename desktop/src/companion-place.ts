/** Where the panel is, in points of the whole desk (Electron's and macOS's own: from the top left of the main display). */
export interface Rect { x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }

/**
 * Its window never changes size: a clear sheet where the page draws, so that what grows or goes does so without a jump.
 * What is not drawn lets the pointer through (`over`).
 */
export const SHEET = { width: 440, height: 400 }
/** The lantern of its lighthouse on that sheet, which the light leaves from (styles/companion.css puts it there). */
export const LAMP = { x: 220, y: 26 }
/** Air between what the light is on and the panel. */
const AIR = 14

const clamp = (n: number, low: number, high: number) => Math.round(Math.max(low, Math.min(n, Math.max(low, high))))
const within = (p: Point, r: Rect) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height

/** At the top of a display, in the middle or `away` from it, where she last left it. */
export const home = (area: Rect, away: Point = { x: 0, y: 0 }): Point => ({
  x: clamp(area.x + (area.width - SHEET.width) / 2 + away.x, area.x, area.x + area.width - SHEET.width),
  y: clamp(area.y + away.y, area.y, area.y + area.height - SHEET.height),
})

/** How far from the top middle of its display that place is. */
export const away = (at: Point, area: Rect): Point => ({ x: at.x - area.x - (area.width - SHEET.width) / 2, y: at.y - area.y })

/** What is drawn on it (`shapes`, on the sheet) as one rectangle of the desk. */
function drawn(at: Point, shapes: readonly Rect[]): Rect | undefined {
  if (!shapes.length) return
  const x = Math.min(...shapes.map(r => r.x)), y = Math.min(...shapes.map(r => r.y))
  return {
    x: at.x + x, y: at.y + y,
    width: Math.max(...shapes.map(r => r.x + r.width)) - x, height: Math.max(...shapes.map(r => r.y + r.height)) - y,
  }
}

/** Whether the pointer is on something of it. */
export const over = (pointer: Point, at: Point, shapes: readonly Rect[]) =>
  shapes.some(r => within(pointer, { ...r, x: at.x + r.x, y: at.y + r.y }))

/**
 * Where the panel stands while the light is on `lit`: at `at`, unless something of it would cover that control. Then,
 * the shortest step to a side, down or up. A control too big to be left clear is not run from.
 */
export function aside(at: Point, shapes: readonly Rect[], lit: Rect, area: Rect): Point {
  const box = drawn(at, shapes)
  if (!box) return at
  const right = lit.x + lit.width + AIR, below = lit.y + lit.height + AIR
  const left = lit.x - AIR - box.width, above = lit.y - AIR - box.height
  if (box.x >= right || box.x <= left || box.y >= below || box.y <= above) return at
  const steps = [[left - box.x, 0], [right - box.x, 0], [0, below - box.y], [0, above - box.y]]
    .filter(([dx, dy]) => box.x + dx! >= area.x && box.x + dx! + box.width <= area.x + area.width &&
      box.y + dy! >= area.y && box.y + dy! + box.height <= area.y + area.height)
    .sort(([ax, ay], [bx, by]) => Math.abs(ax! + ay!) - Math.abs(bx! + by!))
  const [dx, dy] = steps[0] ?? [0, 0]
  return { x: Math.round(at.x + dx!), y: Math.round(at.y + dy!) }
}
