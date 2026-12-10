import { describe, expect, it, vi } from 'vitest'

const createFromBitmapMock = vi.hoisted(() =>
  vi.fn((buffer: Buffer, options: { width: number; height: number }) => ({
    __image: true,
    buffer,
    ...options
  }))
)

vi.mock('electron', () => ({
  nativeImage: { createFromBitmap: createFromBitmapMock }
}))

import { stampTrayDevBadge } from './tray-dev-badge'

function fakeTemplate(width: number, height: number) {
  // All-transparent base so any opaque pixel in the result is the badge.
  return {
    getSize: () => ({ width, height }),
    toBitmap: vi.fn((options?: { scaleFactor?: number }) => {
      const scale = options?.scaleFactor ?? 1
      return Buffer.alloc(width * scale * height * scale * 4, 0)
    })
  }
}

describe('stampTrayDevBadge', () => {
  it('returns the base unchanged when it has no pixels', () => {
    createFromBitmapMock.mockClear()
    const base = { getSize: () => ({ width: 0, height: 0 }), toBitmap: () => Buffer.alloc(0) }

    expect(stampTrayDevBadge(base as never)).toBe(base)
    expect(createFromBitmapMock).not.toHaveBeenCalled()
  })

  it('widens the canvas on the left and keeps the glyph pixels on the right', () => {
    createFromBitmapMock.mockClear()
    const width = 18
    const height = 18
    const base = fakeTemplate(width, height)
    // a single glyph pixel at the template's top-left must land just right of the badge strip
    base.toBitmap = vi.fn(() => {
      const buffer = Buffer.alloc(width * height * 4, 0)
      buffer.fill(0x7f, 0, 4)
      return buffer
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements only the getSize and toBitmap calls the badge reads.
    stampTrayDevBadge(base as never)

    const [bitmap, options] = createFromBitmapMock.mock.calls[0]
    const outWidth = options.width
    expect(outWidth).toBeGreaterThan(width)
    expect(options.height).toBe(height)
    const strip = outWidth - width
    expect(Array.from(bitmap.subarray(strip * 4, strip * 4 + 4))).toEqual([0x7f, 0x7f, 0x7f, 0x7f])

    let stamped = 0
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < strip; x++) {
        const o = (y * outWidth + x) * 4
        if (bitmap[o + 3] === 0xff) {
          expect([bitmap[o], bitmap[o + 1], bitmap[o + 2]]).toEqual([0x00, 0x00, 0x00])
          stamped++
        }
      }
    }
    expect(stamped).toBeGreaterThan(0)
  })

  it('reads and scales the requested Retina representation', () => {
    const opaque = (buffer: Buffer): number => {
      let count = 0
      for (let o = 3; o < buffer.length; o += 4) {
        if (buffer[o] === 0xff) {
          count++
        }
      }
      return count
    }

    createFromBitmapMock.mockClear()
    const base = fakeTemplate(22, 14)
    stampTrayDevBadge(base as never, 2)
    expect(base.toBitmap).toHaveBeenCalledWith({ scaleFactor: 2 })
    const [bitmap2x, options2x] = createFromBitmapMock.mock.calls[0]
    // 22pt template plus the 12pt badge strip, at 2x
    expect(options2x).toEqual({ width: 68, height: 28 })

    createFromBitmapMock.mockClear()
    stampTrayDevBadge(fakeTemplate(22, 14) as never, 1)
    const [bitmap1x] = createFromBitmapMock.mock.calls[0]

    // Each 1x badge pixel becomes a 2x2 block, so the @2x stamp has 4x the area.
    expect(opaque(bitmap2x)).toBe(opaque(bitmap1x) * 4)
  })
})
