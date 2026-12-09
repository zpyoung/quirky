import { afterEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { createRemoteBrowserGuestToolsTransport } from './remote-browser-guest-tools-transport'
import { RemoteBrowserInputQueue } from './remote-browser-input-queue'

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: vi.fn() }))
const rpc = vi.mocked(callRuntimeRpc)

function createPicker() {
  const queue = new RemoteBrowserInputQueue()
  const transport = createRemoteBrowserGuestToolsTransport({
    target: { kind: 'environment', environmentId: 'remote' },
    worktree: 'folder',
    remotePage: 'page',
    scopedRequests: true,
    inputQueue: queue
  })
  return { queue, transport }
}

afterEach(() => rpc.mockReset())

describe('streamed picker', () => {
  it('retires a queued arm without waiting behind earlier page input', async () => {
    const { queue, transport } = createPicker()
    const blocker = Promise.withResolvers<void>()
    void queue.enqueue(() => blocker.promise)
    rpc.mockResolvedValue({ cancelled: false })

    const arm = transport.setGrabMode({ browserPageId: 'page', enabled: true, requestId: 'old' })
    const cancelled = transport.cancelGrab({ browserPageId: 'page', requestId: 'old' })
    try {
      expect(rpc.mock.calls.map(([, method]) => method)).toEqual(['browser.grab.cancel'])
    } finally {
      blocker.resolve()
    }
    await cancelled
    await expect(arm).resolves.toMatchObject({ ok: false })
    expect(rpc.mock.calls.map(([, method]) => method)).toEqual(['browser.grab.cancel'])
  })

  it('does not send an expired Draw capture when earlier input drains; a fresh request still captures', async () => {
    const { queue, transport } = createPicker()
    const capture = transport.captureCleanPage
    if (!capture) {
      throw new Error('v2 picker must support clean capture')
    }
    const blocker = Promise.withResolvers<void>()
    void queue.enqueue(() => blocker.promise)
    const expired = new AbortController()
    const old = capture({ browserPageId: 'page', requestId: 'expired' }, expired.signal)
    expired.abort()
    rpc.mockResolvedValue({ dataUrl: 'data:image/jpeg;base64,YQ==', width: 320, height: 240 })
    blocker.resolve()

    await expect(old).resolves.toBeNull()
    await expect(
      capture({ browserPageId: 'page', requestId: 'retry' }, new AbortController().signal)
    ).resolves.toMatchObject({ width: 320, height: 240 })
    expect(rpc.mock.calls.map(([, method, params]) => [method, params])).toEqual([
      ['browser.grab.captureClean', { worktree: 'folder', page: 'page', requestId: 'retry' }]
    ])
  })

  it('bounds arrow navigation and skips a queued arrow after cancelling', async () => {
    const { queue, transport } = createPicker()
    const blocker = Promise.withResolvers<void>()
    void queue.enqueue(() => blocker.promise)
    rpc.mockResolvedValue({ cancelled: true })
    const navigate = transport.navigateGrabSelection
    if (!navigate) {
      throw new Error('v2 picker must support navigation')
    }

    const first = navigate({ browserPageId: 'page', direction: 'up' })
    const second = navigate({ browserPageId: 'page', direction: 'right' })
    const cancel = transport.cancelGrab({ browserPageId: 'page' })
    try {
      await expect(second).resolves.toMatchObject({ ok: false })
    } finally {
      blocker.resolve()
    }
    await cancel
    await expect(first).resolves.toMatchObject({ ok: false })
    expect(rpc.mock.calls.map(([, method]) => method)).toEqual(['browser.grab.cancel'])
  })
})
