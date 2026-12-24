/*
 * The QR, drawn in ink: from the matrix of modules (the `qrcode` package gives it) to a single SVG path, a strip for
 * each horizontal run of dark modules. So it is painted with `currentColor`, with no canvas, no image and no raw
 * HTML. `data` goes by rows: the module (row, column) is `data[row * size + column]`.
 */
export function qrPath(size: number, data: ArrayLike<number>): string {
  let d = ''
  for (let row = 0; row < size; row++) {
    let start = -1
    for (let col = 0; col <= size; col++) {
      const dark = col < size && !!data[row * size + col]
      if (dark && start < 0) start = col
      if (!dark && start >= 0) {
        d += `M${start} ${row}h${col - start}v1h${start - col}z`
        start = -1
      }
    }
  }
  return d
}
