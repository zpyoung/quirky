import { describe, expect, it, vi } from 'vitest'
import { BRIDGE_MAX_MESSAGE_BYTES } from '../mobile-web-shell/bridge/bridge-caps'
import { BRIDGE_PROTOCOL_VERSION } from '../mobile-web-shell/bridge/bridge-envelope'
import { METADATA_KEYS } from '../transport/browser-screencast-protocol'
import { buildMobileBrowserScreencastRequest } from './browser-screencast-request'
import {
  BASE64_BYTES_PER_CHARACTER,
  base64Characters,
  binaryEventEnvelopeBytes,
  budgetedMobileViewDeviceScaleFactor,
  buildMobileBrowserScreencastRequest as buildOnWeb,
  mobileBrowserFrameAreaBudget,
  WORST_CASE_JPEG_BYTES_PER_PIXEL
} from './browser-screencast-request.web'

const PHONE = { width: 390, height: 712 }

function frameMessageBytes(areaPixels: number): number {
  const imageBytes = Math.ceil(areaPixels * WORST_CASE_JPEG_BYTES_PER_PIXEL)
  return base64Characters(imageBytes) + binaryEventEnvelopeBytes()
}

function mobileFrameArea(
  layout: { width: number; height: number },
  request: { deviceScaleFactor?: number } | null
): number {
  const scale = request?.deviceScaleFactor
  if (scale === undefined) {
    throw new Error('the request carried no device scale factor')
  }
  return Math.round(layout.width) * Math.round(layout.height) * scale * scale
}

describe('the mobile-view area budget', () => {
  // The reason the budget exists: the native request does not fit on this same phone.
  it('is needed: the native request overflows the frame cap on a phone', () => {
    const native = buildMobileBrowserScreencastRequest(PHONE, 2, 'mobile')

    expect(native?.deviceScaleFactor).toBe(2)
    expect(frameMessageBytes(mobileFrameArea(PHONE, native))).toBeGreaterThan(
      BRIDGE_MAX_MESSAGE_BYTES
    )
  })

  it('keeps the worst case frame inside one bridge message', () => {
    const budgeted = buildOnWeb(PHONE, 2, 'mobile')

    expect(frameMessageBytes(mobileFrameArea(PHONE, budgeted))).toBeLessThanOrEqual(
      BRIDGE_MAX_MESSAGE_BYTES
    )
  })

  it('asks for the scale the cap and the worst case together allow', () => {
    const expected = Math.sqrt(mobileBrowserFrameAreaBudget() / (PHONE.width * PHONE.height))

    const scale = budgetedMobileViewDeviceScaleFactor(PHONE)

    expect(scale).toBeLessThanOrEqual(expected)
    // Floored to two decimals, so it is the largest such scale rather than merely a safe one.
    expect(scale).toBeGreaterThan(expected - 0.01)
  })

  it('leaves web mode byte-identical to the native request', () => {
    expect(buildOnWeb(PHONE, 2, 'web')).toEqual(
      buildMobileBrowserScreencastRequest(PHONE, 2, 'web')
    )
    expect(buildOnWeb(PHONE, 2)).toEqual(buildMobileBrowserScreencastRequest(PHONE, 2))
  })

  it('never asks for more density than native, on a viewport the budget does not bind', () => {
    expect(budgetedMobileViewDeviceScaleFactor({ width: 200, height: 200 })).toBe(2)
  })

  it('stops at one device pixel per CSS pixel on a viewport no scale would fit', () => {
    expect(budgetedMobileViewDeviceScaleFactor({ width: 2000, height: 1400 })).toBe(1)
  })

  it('answers the native factor when there is no layout to budget against', () => {
    expect(budgetedMobileViewDeviceScaleFactor(null)).toBe(2)
    expect(buildOnWeb(null, 2, 'mobile')).toBeNull()
    expect(buildOnWeb({ width: 0, height: 712 }, 2, 'mobile')).toBeNull()
  })
})

describe('the budget derivation', () => {
  it('spends the whole cap that the envelope leaves', () => {
    const available = BRIDGE_MAX_MESSAGE_BYTES - binaryEventEnvelopeBytes()
    const expectedArea = Math.floor(
      (Math.floor(available / 4) * 3) / WORST_CASE_JPEG_BYTES_PER_PIXEL
    )

    expect(mobileBrowserFrameAreaBudget()).toBe(expectedArea)
    expect(Math.floor(available / 4) * 3).toBeLessThanOrEqual(
      Math.floor(available * BASE64_BYTES_PER_CHARACTER)
    )
  })

  // The budget spends the cap exactly, so it must count whole base64 groups, not a 3/4 ratio.
  it('counts base64 padding, which the ratio does not for every image size', () => {
    expect(base64Characters(3001)).toBe(4004)
    expect(Math.ceil(3001 / BASE64_BYTES_PER_CHARACTER)).toBe(4002)
    expect(Math.floor(4002 / 4) * 3).toBeLessThan(Math.floor(4002 * BASE64_BYTES_PER_CHARACTER))
  })

  it('leaves a frame of exactly the budgeted area inside the cap, padding included', () => {
    expect(frameMessageBytes(mobileBrowserFrameAreaBudget())).toBeLessThanOrEqual(
      BRIDGE_MAX_MESSAGE_BYTES
    )
  })

  it('measures the envelope rather than naming a number, and leaves it room to grow', () => {
    const envelope = binaryEventEnvelopeBytes()

    expect(envelope).toBeGreaterThan(200)
    expect(envelope).toBeLessThan(BRIDGE_MAX_MESSAGE_BYTES / 100)
  })
})

// The widest finite double: fixed notation just above 1e-6 with seventeen significant digits.
const WIDEST_JSON_DOUBLE = -0.000001234567890123456_7

function widestEnvelope(metadataValue: number): string {
  return JSON.stringify({
    v: BRIDGE_PROTOCOL_VERSION,
    type: 'event',
    id: 'a'.repeat(22),
    seq: Number.MAX_SAFE_INTEGER,
    binary: {
      b64: '',
      format: 'jpeg',
      frameSeq: Number.MAX_SAFE_INTEGER,
      metadata: Object.fromEntries(METADATA_KEYS.map((key) => [key, metadataValue]))
    }
  })
}

describe('the envelope bound', () => {
  it('is at least what a real frame event costs at its widest', () => {
    expect(binaryEventEnvelopeBytes()).toBeGreaterThanOrEqual(
      widestEnvelope(WIDEST_JSON_DOUBLE).length
    )
  })

  it('is a bound on every finite double, not on the one it was written with', () => {
    // Deterministic. Random bit patterns, then the band just above 1e-6 where fixed is widest.
    const bits = new ArrayBuffer(8)
    const asDouble = new Float64Array(bits)
    const asBits = new BigUint64Array(bits)
    let state = 0x9e37_79b9n
    const next = (): bigint => {
      state =
        (state * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) & 0xffff_ffff_ffff_ffffn
      return state
    }
    let widest = 0
    for (let index = 0; index < 200_000; index += 1) {
      asBits[0] = next()
      const value = asDouble[0]
      if (Number.isFinite(value)) {
        widest = Math.max(widest, JSON.stringify(value).length)
      }
      const nearTheBoundary = -(1e-6 + Number(next() % 9_000_000n) * 1e-12)
      widest = Math.max(widest, JSON.stringify(nearTheBoundary).length)
    }

    expect(widest).toBe(JSON.stringify(WIDEST_JSON_DOUBLE).length)
    expect(binaryEventEnvelopeBytes()).toBeGreaterThanOrEqual(
      widestEnvelope(WIDEST_JSON_DOUBLE).length
    )
  })

  it('is not loose: it is within a metadata field of what that costs', () => {
    const widest = widestEnvelope(WIDEST_JSON_DOUBLE).length

    expect(binaryEventEnvelopeBytes() - widest).toBeLessThan(
      JSON.stringify(WIDEST_JSON_DOUBLE).length
    )
  })
})

describe('web-mode request work', () => {
  it.each([undefined, 'web'] as const)('skips discarded mobile density work in %s view', (mode) => {
    const layouts = [
      { width: 360, height: 640 },
      { width: 390, height: 712 },
      { width: 402, height: 593 },
      { width: 319.49, height: 239.51 },
      { width: 1200, height: 1200 },
      { width: 2000, height: 1400 }
    ]
    const expected = layouts.map((layout) => buildMobileBrowserScreencastRequest(layout, 2, mode))
    const stringify = vi.spyOn(JSON, 'stringify')
    const sqrt = vi.spyOn(Math, 'sqrt')
    let actual: ReturnType<typeof buildOnWeb>[] = []
    let envelopeCalls = 0
    let sqrtCalls = 0
    try {
      actual = layouts.map((layout) => buildOnWeb(layout, 2, mode))
      envelopeCalls = stringify.mock.calls.length
      sqrtCalls = sqrt.mock.calls.length
    } finally {
      stringify.mockRestore()
      sqrt.mockRestore()
    }

    expect(actual).toEqual(expected)
    expect(actual.map((request) => Object.keys(request ?? {}))).toEqual(
      expected.map((request) => Object.keys(request ?? {}))
    )
    expect(actual.map((request) => JSON.stringify(request))).toEqual(
      expected.map((request) => JSON.stringify(request))
    )
    expect(envelopeCalls).toBe(0)
    expect(sqrtCalls).toBe(0)
  })
})
