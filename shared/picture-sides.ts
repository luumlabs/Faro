/**
 * How long, in pixels, the page asks a picture to be: for a small print (a thumbnail, a card in a row) and for one across
 * the column. The picture itself is asked for only when it is seen large, kept or shared.
 */
export const PICTURE_SIDES = [480, 1440] as const
export type PictureSide = (typeof PICTURE_SIDES)[number]
