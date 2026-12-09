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
