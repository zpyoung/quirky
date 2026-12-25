// hidden-check-canary: 5f3b0c0e-9d5e-4a53-8a0e-1b7c1f0d2a41
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { readRasterImageDimensions } = await import(
  new URL('../src/shared/raster-image-dimensions.ts', import.meta.url).href
)

const START = [0xff, 0xd8]
const FRAME = [0xff, 0xc0, 0, 8, 8, 1, 0xe0, 2, 0x80, 0, 0]
const SIZE = { width: 640, height: 480 }
const metadata = (size) => [0xff, 0xe2, 0, size + 2, ...Array.from({ length: size }, () => 0x20)]
const read = (...parts) => readRasterImageDimensions(Uint8Array.from(parts.flat()))

test('does not read stray bytes that look like a frame', () => {
  const lookalike = [0xc0, 0, 1, 8, 0, 0x0c, 0, 0x10, 3, 1, 0x11]
  assert.deepEqual(read(START, lookalike, FRAME), SIZE)
})

test('skips stray bytes between later segments', () => {
  assert.deepEqual(read(START, metadata(12), [1, 2, 3], metadata(4), [9], FRAME), SIZE)
})

test('skips a single stray byte and fill bytes', () => {
  assert.deepEqual(read(START, [0x42], [0xff, 0xff], FRAME), SIZE)
})
