import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFixedKeyLegacyHandshakeForTest } from '../../../shared/paired-e2ee-fixed-key-test-fixture'
import { routeWebRuntimeConnectionFrame } from './web-runtime-connection-frame-router'

// Admission tests drive the real frame router over a fixed-key legacy channel.
type LiveFixture = {
  timeouts: number[]
}
const liveFixtures: LiveFixture[] = []
type FrameResponse = {
  id: string
  ok: boolean
  result?: unknown
  error?: { code: string; message: string; data?: unknown }
  _meta?: { runtimeId: string }
}
function callerNotAllowed(id: string): FrameResponse {
  return {
    id,
    ok: false,
    error: {
      code: 'unauthorized',
      message: 'Caller is not allowed to call this method.',
      data: { reason: 'caller_not_allowed' }
    },
    _meta: { runtimeId: 'runtime-1' }
  }
}

function genericUnauthorized(id: string, data?: unknown): FrameResponse {
  return {
    id,
    ok: false,
    error: {
      code: 'unauthorized',
      message: 'Unauthorized.',
      ...(data === undefined ? {} : { data })
    },
    _meta: { runtimeId: 'runtime-1' }
  }
}

function successResponse(id: string): FrameResponse {
  return { id, ok: true, result: { status: 'ok' }, _meta: { runtimeId: 'runtime-1' } }
}
function createFixture() {
  const handshake = createFixedKeyLegacyHandshakeForTest(new Uint8Array(32).fill(7))
  const pending = new Map()
  const subscriptions = new Map()
  const authRejected = vi.fn()
  const timeouts: number[] = []
  liveFixtures.push({ timeouts })
  function addPending(id: string, method: string) {
    const resolve = vi.fn()
    const reject = vi.fn()
    const timeout = window.setTimeout(() => undefined, 60000)
    timeouts.push(timeout)
    pending.set(id, { method, resolve, reject, timeout })
    return { resolve, reject }
  }
  function addSubscription(id: string, method: string) {
    const onResponse = vi.fn()
    const onClose = vi.fn()
    subscriptions.set(id, {
      id,
      method,
      params: {},
      callbacks: { onResponse, onClose },
      needsReplay: false
    })
    return { onResponse, onClose }
  }
  async function send(response: FrameResponse) {
    await routeWebRuntimeConnectionFrame(
      handshake.channel.sealText(JSON.stringify(response)),
      undefined,
      {
        getState: () => 'connected',
        getHandshake: () => handshake,
        getSocket: () => null,
        pending,
        subscriptions,
        sendAuth: vi.fn(),
        setConnected: vi.fn(),
        authRejected
      }
    )
  }
  return { pending, subscriptions, authRejected, addPending, addSubscription, send }
}
describe('web runtime admission for method-level caller_not_allowed', () => {
  beforeEach(() => {
    liveFixtures.length = 0
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis)
    })
  })
  afterEach(() => {
    for (const fixture of liveFixtures) {
      for (const timeout of fixture.timeouts) {
        window.clearTimeout(timeout)
      }
    }
    liveFixtures.length = 0
    vi.unstubAllGlobals()
  })

  it('delivers caller_not_allowed to the correlated request without rejecting the pairing', async () => {
    const fixture = createFixture()
    const denied = fixture.addPending('req-denied', 'denied-method')
    const other = fixture.addPending('req-other', 'other-method')
    const response = callerNotAllowed('req-denied')

    await fixture.send(response)

    expect(denied.resolve).toHaveBeenCalledTimes(1)
    expect(denied.resolve).toHaveBeenCalledWith(response)
    expect(denied.reject).not.toHaveBeenCalled()
    expect(fixture.authRejected).not.toHaveBeenCalled()
    expect(fixture.pending.has('req-denied')).toBe(false)
    expect(fixture.pending.has('req-other')).toBe(true)

    const otherResponse = successResponse('req-other')
    await fixture.send(otherResponse)

    expect(other.resolve).toHaveBeenCalledTimes(1)
    expect(other.resolve).toHaveBeenCalledWith(otherResponse)
    expect(fixture.authRejected).not.toHaveBeenCalled()
  })
  it('delivers caller_not_allowed to the correlated subscription without rejecting the pairing', async () => {
    const fixture = createFixture()
    const denied = fixture.addSubscription('sub-denied', 'denied-subscription')
    const other = fixture.addSubscription('sub-other', 'other-subscription')
    const response = callerNotAllowed('sub-denied')

    await fixture.send(response)

    expect(denied.onResponse).toHaveBeenCalledTimes(1)
    expect(denied.onResponse).toHaveBeenCalledWith(response)
    expect(fixture.authRejected).not.toHaveBeenCalled()
    expect(fixture.subscriptions.has('sub-denied')).toBe(false)
    expect(fixture.subscriptions.has('sub-other')).toBe(true)

    const otherResponse = successResponse('sub-other')
    await fixture.send(otherResponse)

    expect(other.onResponse).toHaveBeenCalledTimes(1)
    expect(other.onResponse).toHaveBeenCalledWith(otherResponse)
    expect(fixture.authRejected).not.toHaveBeenCalled()
  })

  it('treats generic unauthorized as terminal, delivering nothing to the correlated call', async () => {
    const responses = [
      genericUnauthorized('req-denied'),
      genericUnauthorized('req-denied', { reason: 'device_revoked' })
    ]
    for (const response of responses) {
      const fixture = createFixture()
      const denied = fixture.addPending('req-denied', 'denied-method')
      const subscription = fixture.addSubscription('sub-denied', 'denied-subscription')

      await fixture.send(response)

      expect(fixture.authRejected).toHaveBeenCalledTimes(1)
      expect(fixture.authRejected).toHaveBeenCalledWith({
        kind: 'rejected',
        type: null,
        errorCode: 'unauthorized'
      })
      expect(denied.resolve).not.toHaveBeenCalled()
      expect(denied.reject).not.toHaveBeenCalled()
      expect(subscription.onResponse).not.toHaveBeenCalled()
    }
  })

  it('treats an unknown request id as terminal, with no bypass to unrelated calls', async () => {
    const responses = [callerNotAllowed('req-unknown'), genericUnauthorized('req-unknown')]
    for (const response of responses) {
      const fixture = createFixture()
      const knownPending = fixture.addPending('req-known', 'known-method')
      const knownSubscription = fixture.addSubscription('sub-known', 'known-subscription')

      await fixture.send(response)

      expect(fixture.authRejected).toHaveBeenCalledTimes(1)
      expect(fixture.authRejected).toHaveBeenCalledWith({
        kind: 'rejected',
        type: null,
        errorCode: 'unauthorized'
      })
      expect(knownPending.resolve).not.toHaveBeenCalled()
      expect(knownSubscription.onResponse).not.toHaveBeenCalled()
      expect(fixture.pending.has('req-known')).toBe(true)
      expect(fixture.subscriptions.has('sub-known')).toBe(true)
    }
  })
})
