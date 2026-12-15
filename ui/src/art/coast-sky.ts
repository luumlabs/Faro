/** A single pale wash in the open sky, printed once in the page's own ink.
 * The lower edges are broken into horizontal streaks as a soft brush dries. */
export function seaMist(ink: number[], dark: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = 560
  canvas.height = 96
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  const wash = ctx.createImageData(canvas.width, canvas.height)
  const rgba = wash.data
  const tufts = [
    [119, 58, 112, 9, 0.32],
    [178, 51, 68, 17, 0.54],
    [231, 44, 61, 30, 0.88],
    [267, 39, 42, 29, 0.49],
    [293, 48, 46, 20, 0.51],
    [335, 51, 54, 16, 0.66],
    [380, 55, 78, 10, 0.4],
    [270, 58, 172, 13, 0.52],
    [438, 64, 108, 4, 0.28],
    [145, 69, 82, 4, 0.32],
    [263, 76, 68, 3, 0.23],
  ] as const
  let seed = 107
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const h = y + 1.1 * Math.sin(x / 25) + 1.35 * Math.cos(x / 10 + y / 11) + 0.8 * Math.sin(x / 4)
      let density = 0
      for (const [cx, cy, w, r, pressure] of tufts) {
        const d = 1 - ((x - cx) / w) ** 2 - ((h - cy) / r) ** 2
        if (d > 0) density += pressure * d * (0.56 + 0.44 * d)
      }
      if (density <= 0) continue
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const grain = 0.56 + (seed >>> 24) / 640 + 0.12 * Math.cos(2.2 * y + Math.sin(x / 18))
      const i = (y * canvas.width + x) * 4
      rgba[i] = ink[0]!
      rgba[i + 1] = ink[1]!
      rgba[i + 2] = ink[2]!
      rgba[i + 3] = (dark ? 31 : 42) * density * grain
    }
  }
  ctx.putImageData(wash, 0, 0)
  return canvas
}
