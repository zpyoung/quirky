import assert from 'node:assert/strict'
import { test } from 'node:test'

const { readRasterImageDimensions } = await import(
  new URL('../src/shared/raster-image-dimensions.ts', import.meta.url).href
)

const START = [0xff, 0xd8]
const FRAME = [0xff, 0xc0, 0, 8, 8, 1, 0xe0, 2, 0x80]

test('reads a plain JPEG', () => {
  assert.deepEqual(readRasterImageDimensions(Uint8Array.from([...START, ...FRAME, 0, 0])), {
    width: 640,
    height: 480
  })
})

test('reads a JPEG with stray bytes before its first segment', () => {
  const stray = [0xc0, 0, 1, 0x10, 0x81, 0x77]
  assert.deepEqual(
    readRasterImageDimensions(Uint8Array.from([...START, ...stray, ...FRAME, 0, 0])),
    { width: 640, height: 480 }
  )
})
