import { describe, expect, it } from 'vitest'
import { MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS } from '../../session/mobile-clipboard-image-upload-chunk'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../src/shared/clipboard-image'
import {
  BRIDGE_MEDIA_HANDLE_MAX_CHARS,
  BRIDGE_MEDIA_MAX_LIVE_HANDLES,
  BRIDGE_MEDIA_MIME_MAX_CHARS,
  BRIDGE_MEDIA_READ_MAX_BYTES,
  BRIDGE_MEDIA_SOURCES,
  mediaPickParamsSchema,
  mediaPickResultSchema,
  mediaReadParamsSchema,
  mediaReadResultSchema,
  mediaReleaseParamsSchema,
  mediaReleaseResultSchema
} from './bridge-media-verbs'

const HANDLE = 'media-1'

describe('the numbers this contract states', () => {
  it('holds a page session to eight staged items, which is 144 MiB of cache', () => {
    expect(BRIDGE_MEDIA_MAX_LIVE_HANDLES).toBe(8)
    expect(BRIDGE_MEDIA_MAX_LIVE_HANDLES * CLIPBOARD_IMAGE_MAX_SOURCE_BYTES).toBe(150_994_944)
  })

  it('holds a handle to 64 characters and a mime to 128', () => {
    expect(BRIDGE_MEDIA_HANDLE_MAX_CHARS).toBe(64)
    expect(BRIDGE_MEDIA_MIME_MAX_CHARS).toBe(128)
  })

  it('reads a whole item in 48 chunks at the cap, which is what a device proof counts', () => {
    expect(BRIDGE_MEDIA_READ_MAX_BYTES).toBe(393_216)
    expect(Math.ceil(CLIPBOARD_IMAGE_MAX_SOURCE_BYTES / BRIDGE_MEDIA_READ_MAX_BYTES)).toBe(48)
  })
})

const item = { handle: HANDLE, mime: 'image/png', byteLength: 1024 }
const at = { handle: HANDLE, offset: 0, length: BRIDGE_MEDIA_READ_MAX_BYTES }
const base64 = 'a'.repeat(MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS)
const items = (count: number): unknown => ({ items: Array.from({ length: count }, () => item) })

function accepted(schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) {
  return schema.safeParse(value).success
}

describe('what a pick may ask for', () => {
  it('takes each source the shell serves, single or multiple', () => {
    for (const source of BRIDGE_MEDIA_SOURCES) {
      for (const multiple of [true, false]) {
        expect(accepted(mediaPickParamsSchema, { source, multiple }), source).toBe(true)
      }
    }
  })

  it('refuses a source this build has no picker for, and a missing or extra key', () => {
    for (const params of [
      { source: 'camera', multiple: false },
      { source: 'library' },
      { multiple: true },
      { source: 'library', multiple: 'yes' },
      { source: 'library', multiple: false, limit: 3 }
    ]) {
      expect(accepted(mediaPickParamsSchema, params), JSON.stringify(params)).toBe(false)
    }
  })
})

describe('what a pick may answer', () => {
  it.each([
    ['an item without its pixel dimensions', { items: [item] }, true],
    ['an item with them', { items: [{ ...item, width: 4, height: 3 }] }, true],
    ['no items', { items: [] }, true],
    ['as many items as the live-handle cap', items(BRIDGE_MEDIA_MAX_LIVE_HANDLES), true],
    ['one item past the cap', items(BRIDGE_MEDIA_MAX_LIVE_HANDLES + 1), false]
  ])('judges %s', (_name, result, expected) => {
    expect(accepted(mediaPickResultSchema, result)).toBe(expected)
  })

  it('refuses an item the page could not act on', () => {
    for (const bad of [
      { ...item, handle: '' },
      { ...item, handle: 'h'.repeat(BRIDGE_MEDIA_HANDLE_MAX_CHARS + 1) },
      { ...item, mime: 'image' },
      { ...item, mime: 'data:image/png;base64,AAAA' },
      { ...item, byteLength: -1 },
      { ...item, byteLength: 1.5 },
      { ...item, byteLength: CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1 },
      { ...item, width: 0 },
      { ...item, height: -2 }
    ]) {
      expect(accepted(mediaPickResultSchema, { items: [bad] }), JSON.stringify(bad)).toBe(false)
    }
  })
})

describe('what a chunk read may ask for', () => {
  it('derives its byte length from the upload path, never from a second number', () => {
    expect(BRIDGE_MEDIA_READ_MAX_BYTES).toBe(
      Math.floor(MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS / 4) * 3
    )
  })

  it('takes a read at the cap and refuses one past it', () => {
    expect(accepted(mediaReadParamsSchema, at)).toBe(true)
    expect(accepted(mediaReadParamsSchema, { ...at, length: at.length + 1 })).toBe(false)
  })

  it('refuses a read that names nothing a file has', () => {
    for (const params of [
      { handle: HANDLE, offset: 0, length: 0 },
      { handle: HANDLE, offset: -1, length: 16 },
      { handle: HANDLE, offset: 1.5, length: 16 },
      { handle: HANDLE, offset: CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1, length: 16 },
      { handle: '', offset: 0, length: 16 },
      { handle: HANDLE, offset: 0 },
      { handle: HANDLE, offset: 0, length: 16, encoding: 'hex' }
    ]) {
      expect(accepted(mediaReadParamsSchema, params), JSON.stringify(params)).toBe(false)
    }
  })

  it.each([
    ['base64 at the chunk cap', { base64, eof: false }, true],
    ['one char past it', { base64: `${base64}a`, eof: true }, false],
    ['an empty last chunk', { base64: '', eof: true }, true],
    ['a chunk that is not base64', { base64: '!!', eof: true }, false]
  ])('holds the answer: %s', (_name, result, expected) => {
    expect(accepted(mediaReadResultSchema, result)).toBe(expected)
  })
})

describe('what a release may ask for and answer', () => {
  it('names one handle and says whether it held one', () => {
    expect(accepted(mediaReleaseParamsSchema, { handle: HANDLE })).toBe(true)
    expect(accepted(mediaReleaseParamsSchema, { handle: HANDLE, all: true })).toBe(false)
    expect(accepted(mediaReleaseResultSchema, { released: false })).toBe(true)
    expect(accepted(mediaReleaseResultSchema, { released: 'no' })).toBe(false)
  })
})
