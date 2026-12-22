import { describe, expect, it } from 'vitest'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import {
  MOBILE_WEB_BUNDLE_SCHEMA_VERSION,
  MOBILE_WEB_PAGE_VERSION
} from '../../../src/shared/mobile-web-bundle/manifest-contract'
import {
  evaluateMobileWebBundleCompat,
  MOBILE_WEB_PAGE_VERSION_FLOOR,
  SUPPORTED_MOBILE_WEB_BUNDLE_SCHEMA_VERSIONS,
  type MobileWebBundleCompatManifest,
  type MobileWebBundleCompatVerdict,
  type MobileWebBundleHostStatus
} from './mobile-web-bundle-compat'

const CAPABLE: readonly string[] = ['browser.screencast.v1', MOBILE_WEB_BUNDLE_CAPABILITY]

/** `HostStatusReply` keeps every member present and possibly undefined, so a host that answered
 *  neither version is this rather than `{}`. */
const ANSWERED_NEITHER: MobileWebBundleHostStatus = {
  protocolVersion: undefined,
  minCompatibleMobileVersion: undefined
}

function manifest(
  overrides: Partial<MobileWebBundleCompatManifest> = {}
): MobileWebBundleCompatManifest {
  return {
    schemaVersion: 1,
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeProtocolVersion: 2,
    pageVersion: 1,
    ...overrides
  }
}

const OK = { kind: 'ok', manifestChecked: true }
const host = (protocolVersion: number, minCompatibleMobileVersion: number) => ({
  protocolVersion,
  minCompatibleMobileVersion
})
const protocolWindow = (
  runtimeProtocolVersion: number,
  minCompatibleRuntimeProtocolVersion: number
) => manifest({ runtimeProtocolVersion, minCompatibleRuntimeProtocolVersion })

function evaluate(input: {
  hostCapabilities?: readonly string[]
  hostStatus?: MobileWebBundleHostStatus
  manifest?: MobileWebBundleCompatManifest | null
}): MobileWebBundleCompatVerdict {
  return evaluateMobileWebBundleCompat({
    hostCapabilities: input.hostCapabilities ?? CAPABLE,
    hostStatus: input.hostStatus ?? { protocolVersion: 3, minCompatibleMobileVersion: 2 },
    manifest: input.manifest === undefined ? manifest() : input.manifest
  })
}

describe('evaluateMobileWebBundleCompat', () => {
  it('opens a bundle whose window contains the host', () => {
    expect(evaluate({})).toEqual(OK)
  })

  it('answers the capability question before a manifest exists', () => {
    expect(evaluate({ manifest: null })).toEqual({ kind: 'ok', manifestChecked: false })
    expect(evaluate({ hostCapabilities: [], manifest: null })).toEqual({
      kind: 'blocked',
      reason: 'bundle-unavailable'
    })
  })

  it('never requires a page newer than the one built beside this shell', () => {
    expect(MOBILE_WEB_PAGE_VERSION_FLOOR).toBeLessThanOrEqual(MOBILE_WEB_PAGE_VERSION)
  })

  it('blocks a host that ships no bundle', () => {
    expect(evaluate({ hostCapabilities: ['browser.screencast.v1'] })).toEqual({
      kind: 'blocked',
      reason: 'bundle-unavailable'
    })
  })

  // A schema below the known one is just as unreadable as one above it.
  it.each([2, 0])('blocks manifest schema %i, which this shell does not know', (schemaVersion) => {
    expect(evaluate({ manifest: manifest({ schemaVersion }) })).toMatchObject({
      kind: 'blocked',
      reason: 'bundle-shell-too-old',
      schemaVersion
    })
  })

  it('blocks a host older than the bundle it serves', () => {
    expect(
      evaluate({
        hostStatus: host(1, 0),
        manifest: manifest({ minCompatibleRuntimeProtocolVersion: 2 })
      })
    ).toEqual({
      kind: 'blocked',
      reason: 'bundle-incompatible',
      side: 'desktop',
      hostProtocolVersion: 1,
      requiredHostProtocolVersion: 2
    })
  })

  it('blocks a bundle older than the host expects', () => {
    expect(evaluate({ hostStatus: host(9, 4), manifest: protocolWindow(3, 0) })).toEqual({
      kind: 'blocked',
      reason: 'bundle-incompatible',
      side: 'mobile',
      bundleRuntimeProtocolVersion: 3,
      requiredBundleRuntimeProtocolVersion: 4
    })
  })

  it('reports the missing capability first when the host also fails every later check', () => {
    expect(
      evaluate({
        hostCapabilities: [],
        hostStatus: host(0, 99),
        manifest: manifest({ schemaVersion: 7, minCompatibleRuntimeProtocolVersion: 5 })
      })
    ).toEqual({ kind: 'blocked', reason: 'bundle-unavailable' })
  })

  it('reports an unknown schema before reading the protocol window inside it', () => {
    expect(
      evaluate({
        hostStatus: host(0, 99),
        manifest: manifest({ schemaVersion: 2, minCompatibleRuntimeProtocolVersion: 5 })
      })
    ).toMatchObject({ reason: 'bundle-shell-too-old' })
  })

  it('reports the desktop side before the mobile side when both windows miss', () => {
    expect(evaluate({ hostStatus: host(1, 99), manifest: protocolWindow(3, 5) })).toMatchObject({
      reason: 'bundle-incompatible',
      side: 'desktop'
    })
  })

  it('treats an omitted host protocolVersion as the oldest host that could have answered', () => {
    expect(
      evaluate({
        hostStatus: ANSWERED_NEITHER,
        manifest: manifest({ minCompatibleRuntimeProtocolVersion: 1 })
      })
    ).toEqual({
      kind: 'blocked',
      reason: 'bundle-incompatible',
      side: 'desktop',
      hostProtocolVersion: 0,
      requiredHostProtocolVersion: 1
    })
  })

  it('treats an omitted host minCompatibleMobileVersion as no floor at all', () => {
    expect(evaluate({ hostStatus: ANSWERED_NEITHER, manifest: protocolWindow(0, 0) })).toEqual(OK)
  })

  it('opens at the boundary of both windows, so equality is not a block', () => {
    expect(evaluate({ hostStatus: host(2, 3), manifest: protocolWindow(3, 2) })).toEqual(OK)
    // One below either boundary is the block the equality case sits next to.
    expect(evaluate({ hostStatus: host(1, 3), manifest: protocolWindow(3, 2) })).toMatchObject({
      reason: 'bundle-incompatible',
      side: 'desktop'
    })
    expect(evaluate({ hostStatus: host(2, 4), manifest: protocolWindow(3, 2) })).toMatchObject({
      reason: 'bundle-incompatible',
      side: 'mobile'
    })
  })

  it('supports the schema the desktop writes today, so a current bundle opens', () => {
    expect(SUPPORTED_MOBILE_WEB_BUNDLE_SCHEMA_VERSIONS).toContain(MOBILE_WEB_BUNDLE_SCHEMA_VERSION)
  })
})

/** The shell requires a page at least as new as itself; an older desktop is walled, never served. */
describe('the page floor', () => {
  const tooOld = (pageVersion: number) => ({
    kind: 'blocked',
    reason: 'bundle-incompatible',
    side: 'desktop',
    pageVersion,
    requiredPageVersion: 1
  })

  it('walls a desktop whose page is older than this shell, as a desktop to update', () => {
    expect(evaluate({ manifest: manifest({ pageVersion: 0 }) })).toEqual(tooOld(0))
  })

  it('reads a manifest with no page version as older than the floor', () => {
    const { pageVersion: _omitted, ...unversioned } = manifest()
    expect(evaluate({ manifest: unversioned })).toEqual(tooOld(0))
  })

  it.each([1, 7])('opens page version %i, at or above the floor', (pageVersion) => {
    expect(evaluate({ manifest: manifest({ pageVersion }) })).toEqual(OK)
  })
})
