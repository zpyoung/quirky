import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rpcTestClient } from '../test-support/rpc-test-client'
import { MOBILE_WEB_BUNDLE_WINDOW_STALL_MS, fetchMobileWebBundle } from './mobile-web-bundle-fetch'
import {
  bundleWindow,
  encodeBase64,
  noiseBytes,
  publishedBundle
} from './mobile-web-bundle-host.test-fixture'
import { isMobileWebBundleTransportFailure } from './mobile-web-bundle-operations'
import type { RpcClient } from './rpc-client'
import { RpcClientRequestTracker } from './rpc-client-request-tracker'
import type { RpcRequestFrame } from './rpc-envelope-fields'
import type { RpcResponse } from './types'

vi.mock('expo-crypto', async () =>
  (await import('./mobile-web-bundle-host.test-fixture')).expoCryptoDigestStub()
)

// The phone pages whatever grid the host names, so a small one keeps hashing and base64 cheap; the
// link's cost per window is modelled in time below, not derived from the payload's size.
const RANGE_GRID = 1024
const ONE_WAY_LATENCY_MS = 150
/** One 384 KiB window sealed at ~40 KB/s, the slow relayed path #29697 reported. */
const WINDOW_TRANSFER_MS = 17_000

/**
 * A host behind one ordered link: replies leave in the order they were made and each window
 * occupies the link for `windowTransferMs`, as on the desktop's E2EE socket. Requests go through
 * the phone's real request tracker, so its per-request timeout is the one a real fetch runs under.
 * `windowTransferMs: null` is a link that stops carrying anything after the manifest.
 */
function slowLinkHost(files: Record<string, Uint8Array>, windowTransferMs: number | null) {
  const manifest = publishedBundle(files, 'image/png')
  const answer = (frame: RpcRequestFrame): unknown => {
    if (frame.method === 'mobileWeb.bundle.manifest') {
      return { manifest, chunkBytes: 48 * 1024, rangeBytes: RANGE_GRID }
    }
    const { header, slice } = bundleWindow(manifest.buildId, files, frame.params, RANGE_GRID)
    return { ...header, encoding: 'identity', dataBase64: encodeBase64(slice) }
  }

  let linkFreeAt = 0
  let nextId = 0
  let delivered = 0
  const tracker: RpcClientRequestTracker = new RpcClientRequestTracker({
    nextId: () => `rpc-${(nextId += 1)}`,
    getState: () => 'connected',
    waitForConnected: async () => {},
    sendFrame: (frame) => {
      const response: RpcResponse = {
        id: frame.id,
        ok: true,
        result: answer(frame),
        _meta: { runtimeId: 'r' }
      }
      const isManifest = frame.method === 'mobileWeb.bundle.manifest'
      if (!isManifest && windowTransferMs === null) {
        return true
      }
      const now = Date.now()
      const startsAt = Math.max(now + ONE_WAY_LATENCY_MS, linkFreeAt)
      linkFreeAt = isManifest ? startsAt : startsAt + (windowTransferMs ?? 0)
      setTimeout(
        () => {
          delivered += 1
          tracker.resolve(response)
        },
        linkFreeAt + ONE_WAY_LATENCY_MS - now
      )
      return true
    }
  })
  const client: RpcClient = {
    ...rpcTestClient([]),
    sendRequest: (method, params, options) => tracker.sendRequest(method, params, options)
  }
  return { client, delivered: () => delivered, pending: () => tracker.size() }
}

/** Twelve windows: four assets of three, the shape of the bundle's larger images. */
function bundleFiles(): Record<string, Uint8Array> {
  return Object.fromEntries(
    [0, 1, 2, 3].map((seed) => [`assets/image-${seed}.png`, noiseBytes(RANGE_GRID * 3, seed)])
  )
}

async function settle<T>(
  promise: Promise<T>
): Promise<{ value?: T; error?: unknown; settledAt: number }> {
  const outcome = promise.then(
    (value) => ({ value, settledAt: Date.now() }),
    (error: unknown) => ({ error, settledAt: Date.now() })
  )
  await vi.runAllTimersAsync()
  return outcome
}

describe('fetchMobileWebBundle over a slow link', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('finishes when every reply lands within the stall budget but four queued ones do not', async () => {
    // Each window lands 17s after the one before it, so the fourth read in flight waits ~68s.
    const files = bundleFiles()
    const host = slowLinkHost(files, WINDOW_TRANSFER_MS)

    const outcome = await settle(fetchMobileWebBundle({ client: host.client }))

    expect(outcome.error).toBeUndefined()
    expect(outcome.value?.assets.size).toBe(4)
    for (const [path, content] of Object.entries(files)) {
      expect(outcome.value?.assets.get(path)).toEqual(content)
    }
  })

  it('fails as a lost link once no window has landed for the stall budget', async () => {
    const host = slowLinkHost(bundleFiles(), null)
    const startedAt = Date.now()

    const outcome = await settle(fetchMobileWebBundle({ client: host.client }))

    expect(isMobileWebBundleTransportFailure(outcome.error)).toBe(true)
    expect(String(outcome.error)).toContain('stalled')
    // The manifest's round trip, then the stall budget; not the ten-minute per-read backstop.
    expect(outcome.settledAt - startedAt).toBeLessThan(MOBILE_WEB_BUNDLE_WINDOW_STALL_MS + 1_000)
    expect(host.delivered()).toBe(1)
    // The stalled reads still pending afterwards hold the reassembly buffers, so they must not
    // outlive the fetch by long either.
    expect(host.pending()).toBe(0)
    expect(Date.now() - startedAt).toBeLessThanOrEqual(6 * MOBILE_WEB_BUNDLE_WINDOW_STALL_MS)
  })
})
