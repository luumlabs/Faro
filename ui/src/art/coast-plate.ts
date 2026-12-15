// Written by scripts/art/paint-coast.py from the Logbook's ink plate: where each piece of the film was painted
// (x, y on the plate of 1000 x 334) and where it is on the sheet of pieces (sx, sy). Do not edit by hand.
export const COAST_PLATE = {
  width: 1000,
  height: 334,
  lantern: [849.5, 91.5],
  gullHome: [764, 95],
  // The swell, far strokes first.
  strokes: [
    { x: 182, y: 228, w: 180, h: 19, sx: 2, sy: 2 },
    { x: 37, y: 236, w: 145, h: 11, sx: 2, sy: 23 },
    { x: 362, y: 237, w: 155, h: 9, sx: 2, sy: 36 },
    { x: 318, y: 262, w: 118, h: 19, sx: 2, sy: 47 },
    { x: 24, y: 266, w: 316, h: 30, sx: 2, sy: 68 },
    { x: 459, y: 277, w: 212, h: 25, sx: 2, sy: 100 },
    { x: 191, y: 286, w: 297, h: 32, sx: 2, sy: 127 },
  ],
  // The grass's 8 leans, side by side.
  grass: { x: 890, y: 152, w: 85, h: 39, sx: 2, sy: 161, step: 87, poses: 8 },
  // The gull's 8 wing poses, side by side; pose 0 is its glide.
  gull: { w: 48, h: 30, sx: 2, sy: 202, step: 50, poses: 8 },
  // The light, on its own sheet (costa-luz.webp), printed in the light's colour: the beam out to sea and the one
  // inland, each painted 4 times; the flare, 3; the lit glass. (ax, ay) is where the lamp is in each.
  light: {
    sea: [
      { sx: 2, sy: 2, w: 1203, h: 106, ax: 1203, ay: 52 },
      { sx: 2, sy: 110, w: 1208, h: 107, ax: 1208, ay: 53 },
      { sx: 2, sy: 219, w: 1199, h: 103, ax: 1199, ay: 51 },
      { sx: 2, sy: 324, w: 1228, h: 107, ax: 1228, ay: 54 },
    ],
    land: [
      { sx: 2, sy: 433, w: 223, h: 26, ax: -1, ay: 12 },
      { sx: 227, sy: 433, w: 217, h: 28, ax: -1, ay: 14 },
      { sx: 446, sy: 433, w: 223, h: 28, ax: -1, ay: 12 },
      { sx: 671, sy: 433, w: 222, h: 27, ax: -1, ay: 13 },
    ],
    flare: [
      { sx: 895, sy: 433, w: 80, h: 69, ax: 41, ay: 43 },
      { sx: 977, sy: 433, w: 81, h: 65, ax: 42, ay: 38 },
      { sx: 1060, sy: 433, w: 80, h: 68, ax: 38, ay: 39 },
    ],
    glass: { sx: 1142, sy: 433, w: 37, h: 23, ax: 18, ay: 10.5 },
  },
} as const
