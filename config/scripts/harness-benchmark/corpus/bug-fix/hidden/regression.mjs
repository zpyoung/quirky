// hidden-check-canary: 5f3b0c0e-9d5e-4a53-8a0e-1b7c1f0d2a41
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { readRasterImageDimensions } = await import(
  new URL('../src/shared/raster-image-dimensions.ts', import.meta.url).href
)

const read = (...bytes) => readRasterImageDimensions(Uint8Array.from(bytes.flat()))

test('returns null for a JPEG with no frame', () => {
  assert.equal(read([0xff, 0xd8, 0xff, 0xd9]), null)
  assert.equal(read([0xff, 0xd8, 1, 2, 3, 4, 5]), null)
  assert.equal(read([0xff, 0xd8, 0xff, 0xda, 0, 2]), null)
})

test('returns null for a truncated frame', () => {
  assert.equal(read([0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 1]), null)
})

test('still reads PNG and GIF headers', () => {
  const png = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]
  assert.deepEqual(read(png, [0, 0, 1, 64, 0, 0, 0, 240]), { width: 320, height: 240 })
  assert.deepEqual(read([71, 73, 70, 56, 57, 97, 64, 1, 240, 0]), { width: 320, height: 240 })
})

test('still skips long metadata before the frame', () => {
  const metadata = [0xff, 0xe2, 1, 2, ...Array.from({ length: 256 }, () => 0)]
  assert.deepEqual(read([0xff, 0xd8], metadata, [0xff, 0xc0, 0, 8, 8, 0, 16, 0, 32, 0, 0]), {
    width: 32,
    height: 16
  })
})
