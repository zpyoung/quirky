import { readFileSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'

/**
 * Crops a PNG to the bounding box of its non-transparent pixels and centers
 * that box on a transparent square canvas, overwriting the file in place.
 * Used by resources/icon-source/generate.sh for the small macOS .icns slots,
 * where Icon Composer's safe-area inset would otherwise shrink the glyph.
 */
export function trimPngToSquare(path) {
  const source = PNG.sync.read(readFileSync(path))
  let left = source.width
  let top = source.height
  let right = -1
  let bottom = -1
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      if (source.data[(y * source.width + x) * 4 + 3] > 0) {
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x)
        bottom = Math.max(bottom, y)
      }
    }
  }
  if (right < 0) {
    return
  }

  const width = right - left + 1
  const height = bottom - top + 1
  const side = Math.max(width, height)
  const output = new PNG({ width: side, height: side })
  const offsetX = Math.floor((side - width) / 2)
  const offsetY = Math.floor((side - height) / 2)
  for (let y = 0; y < height; y++) {
    const from = ((top + y) * source.width + left) * 4
    source.data.copy(output.data, ((offsetY + y) * side + offsetX) * 4, from, from + width * 4)
  }
  writeFileSync(path, PNG.sync.write(output))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const path of process.argv.slice(2)) {
    trimPngToSquare(path)
  }
}
