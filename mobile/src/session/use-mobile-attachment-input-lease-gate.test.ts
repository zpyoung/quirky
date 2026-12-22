import { mountHook } from '../test-support/mounted-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMobileAttachmentInputLeaseGate } from './use-mobile-attachment-input-lease-gate'

function baseRefs() {
  return {
    connState: { current: 'connected' },
    activeHandle: { current: 'terminal-1' },
    tabType: { current: 'terminal' },
    leaseReady: { current: true }
  }
}

function renderGate(args: { leaseReady: boolean }) {
  const refs = baseRefs()
  refs.leaseReady.current = args.leaseReady
  const showToast = vi.fn()
  const hook = mountHook(
    () =>
      useMobileAttachmentInputLeaseGate({
        flushPendingLiveInputBeforeExternalSend: () => Promise.resolve(true),
        connStateRef: refs.connState,
        activeHandleRef: refs.activeHandle,
        activeSessionTabTypeRef: refs.tabType,
        nativeChatInputLeaseReadyRef: refs.leaseReady,
        showToast
      }),
    undefined
  )
  return { refs, showToast, gate: (handle: string) => hook.current(handle) }
}

describe('useMobileAttachmentInputLeaseGate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('passes immediately when the lease is ready and the target is active', async () => {
    const { gate, showToast } = renderGate({ leaseReady: true })

    await expect(gate('terminal-1')).resolves.toBe(true)
    expect(showToast).not.toHaveBeenCalled()
  })

  it('waits out a lease-not-ready window and then sends', async () => {
    const { gate, refs, showToast } = renderGate({ leaseReady: false })

    const result = gate('terminal-1')
    await vi.advanceTimersByTimeAsync(200)
    refs.leaseReady.current = true
    await vi.advanceTimersByTimeAsync(100)
    await expect(result).resolves.toBe(true)
    expect(showToast).not.toHaveBeenCalled()
  })

  it('surfaces a toast when the lease never recovers', async () => {
    const { gate, showToast } = renderGate({ leaseReady: false })

    const result = gate('terminal-1')
    await vi.advanceTimersByTimeAsync(3200)
    await expect(result).resolves.toBe(false)
    expect(showToast).toHaveBeenCalledWith('Attach failed (reconnecting)', 1500)
  })

  it('drops silently when the target changes while waiting for the lease', async () => {
    const { gate, refs, showToast } = renderGate({ leaseReady: false })

    const result = gate('terminal-1')
    // The lease recovers for a different tab, so the attach must not reach the stale handle.
    await vi.advanceTimersByTimeAsync(200)
    refs.activeHandle.current = 'terminal-2'
    refs.leaseReady.current = true
    await vi.advanceTimersByTimeAsync(100)
    await expect(result).resolves.toBe(false)
    expect(showToast).not.toHaveBeenCalled()
  })

  it('drops silently when the connection is lost while waiting', async () => {
    const { gate, refs, showToast } = renderGate({ leaseReady: false })

    const result = gate('terminal-1')
    await vi.advanceTimersByTimeAsync(200)
    refs.connState.current = 'reconnecting'
    await vi.advanceTimersByTimeAsync(3200)
    await expect(result).resolves.toBe(false)
    expect(showToast).not.toHaveBeenCalled()
  })
})
