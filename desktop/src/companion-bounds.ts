import type { Rectangle } from 'electron'

export const entryWidth = 238

/** Keep the panel centred on the user's chosen spot, even on a display left of the primary. */
export function companionBounds(b: Rectangle, a: Rectangle, size: { compact: boolean; height: number }): Rectangle {
  const width = Math.min(a.width, size.compact ? entryWidth : 516)
  const height = Math.min(a.height, size.compact ? 48 : Math.max(48, Math.min(408, Math.ceil(size.height))))
  const x = Math.round(b.x + (b.width - width) / 2)
  return {
    width, height,
    x: Math.max(a.x, Math.min(x, a.x + a.width - width)),
    y: Math.max(a.y, Math.min(b.y, a.y + a.height - height)),
  }
}
