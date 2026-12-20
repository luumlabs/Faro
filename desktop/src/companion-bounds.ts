import type { Rectangle } from 'electron'

export const entryWidth = 200
export const entryHeight = 40
export const beaconWidth = 124
export const beaconHeight = 66
const openWidth = 396
const maxHeight = 352

/** Keep the panel centred on the user's chosen spot, even on a display left of the primary. */
export function companionBounds(b: Rectangle, a: Rectangle, size: { compact: boolean; height: number; beacon?: boolean; caption?: boolean }): Rectangle {
  // A single stable caption lane keeps the tower still as recognition revises a phrase.
  const small = size.compact && size.beacon === true
  const width = Math.min(a.width, small ? (size.caption === true ? 324 : beaconWidth) : size.compact ? entryWidth : openWidth)
  const height = Math.min(a.height, small ? (size.caption === true ? 122 : beaconHeight)
    : size.compact ? entryHeight : Math.max(entryHeight, Math.min(maxHeight, Math.ceil(size.height))))
  const x = Math.round(b.x + (b.width - width) / 2)
  return {
    width, height,
    x: Math.max(a.x, Math.min(x, a.x + a.width - width)),
    y: Math.max(a.y, Math.min(b.y, a.y + a.height - height)),
  }
}
