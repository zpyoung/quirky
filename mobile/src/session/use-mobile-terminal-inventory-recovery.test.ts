import { act, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'
import {
  useMobileTerminalInventoryRecovery,
  useMobileTerminalInventoryRecoveryBridge,
  type MobileTerminalInventoryRefreshOptions
} from './use-mobile-terminal-inventory-recovery'

const lifecycle = vi.hoisted(() => ({ appState: 'active' }))

vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return lifecycle.appState
    }
  }
}))

const client = rpcTestClient([])
const fetchTerminals = vi.fn(
  async (_options?: MobileTerminalInventoryRefreshOptions): Promise<boolean> => true
)

type Recovery = MountedHook<string, ReturnType<typeof useMobileTerminalInventoryRecovery>>
let recovery: Recovery

function useRecovery(scopeKey: string) {
  return useMobileTerminalInventoryRecovery({
    client,
    connState: 'connected',
    fetchTerminals,
    scopeKey
  })
}

type BridgeProps = { scopeKey: string; connect: boolean; request: () => void }

async function mountBridge(initial: BridgeProps) {
  let signal: (() => void) | null = null
  const hook = await mountHookAsync(({ scopeKey, connect, request }: BridgeProps) => {
    const bridge = useMobileTerminalInventoryRecoveryBridge(scopeKey)
    useEffect(() => {
      signal = bridge.signalTerminalInventoryRecovery
      return connect ? bridge.registerTerminalInventoryRecoveryAction(request) : undefined
    }, [bridge, connect, request])
  }, initial)
  return { rerender: hook.rerenderAsync, signal: () => signal }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

const request = () => act(() => recovery.current.requestTerminalInventoryRecovery())
const requestTwice = () =>
  act(() => {
    recovery.current.requestTerminalInventoryRecovery()
    recovery.current.requestTerminalInventoryRecovery()
  })
const resume = () =>
  act(() => {
    recovery.current.activateTerminalInventoryRecovery()
    recovery.current.resumePendingTerminalInventoryRecovery()
  })

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('useMobileTerminalInventoryRecovery', () => {
  async function mount(scopeKey = 'host::worktree-a'): Promise<void> {
    recovery = await mountHookAsync(useRecovery, scopeKey)
    act(() => recovery.current.activateTerminalInventoryRecovery())
  }

  beforeEach(() => {
    vi.useFakeTimers()
    lifecycle.appState = 'active'
    fetchTerminals.mockReset()
    fetchTerminals.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('queues a bridge signal until the recovery action connects', async () => {
    const connected = vi.fn()
    const bridge = await mountBridge({ scopeKey: 'scope-a', connect: false, request: connected })

    const preConnectSignal = bridge.signal()
    expect(preConnectSignal).toEqual(expect.any(Function))
    act(() => preConnectSignal?.())
    expect(connected).not.toHaveBeenCalled()

    await bridge.rerender({ scopeKey: 'scope-a', connect: true, request: connected })
    expect(connected).toHaveBeenCalledExactlyOnceWith()
  })

  it('ignores a stale bridge signal after the committed scope changes', async () => {
    const requestA = vi.fn()
    const requestB = vi.fn()
    const bridge = await mountBridge({ scopeKey: 'scope-a', connect: true, request: requestA })
    const staleSignal = bridge.signal()

    await bridge.rerender({ scopeKey: 'scope-b', connect: true, request: requestB })
    act(() => staleSignal?.())
    expect(requestA).not.toHaveBeenCalled()
    expect(requestB).not.toHaveBeenCalled()

    act(() => bridge.signal()?.())
    expect(requestB).toHaveBeenCalledExactlyOnceWith()
  })

  it('coalesces signals before confirmation into the scheduled pass', async () => {
    const firstPass = deferredPromise<boolean>()
    const confirmation = deferredPromise<boolean>()
    fetchTerminals
      .mockImplementationOnce(() => firstPass.promise)
      .mockImplementationOnce(() => confirmation.promise)
    await mount()

    requestTwice()
    expect(fetchTerminals).toHaveBeenCalledTimes(1)

    await act(async () => {
      firstPass.resolve(true)
      await flush()
      recovery.current.requestTerminalInventoryRecovery()
      await vi.advanceTimersByTimeAsync(750)
    })
    expect(fetchTerminals).toHaveBeenCalledTimes(2)

    await act(async () => {
      confirmation.resolve(true)
      await flush()
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(fetchTerminals).toHaveBeenCalledTimes(2)
  })

  it.each(['failure', 'rejection'] as const)(
    'retries one queued signal after a first-pass %s',
    async (outcome) => {
      const firstPass = deferredPromise<boolean>()
      fetchTerminals.mockImplementationOnce(() => firstPass.promise).mockResolvedValueOnce(false)
      await mount()

      requestTwice()
      await act(async () => {
        if (outcome === 'failure') {
          firstPass.resolve(false)
        } else {
          firstPass.reject(new Error('transport lost'))
        }
        await flush()
      })

      expect(fetchTerminals).toHaveBeenCalledTimes(2)
      await advance(10_000)
      expect(fetchTerminals).toHaveBeenCalledTimes(2)
    }
  )

  it('runs one follow-up cycle for signals received during confirmation', async () => {
    const confirmation = deferredPromise<boolean>()
    fetchTerminals
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => confirmation.promise)
      .mockResolvedValueOnce(false)
    await mount()

    request()
    await act(async () => {
      await flush()
      await vi.advanceTimersByTimeAsync(750)
      recovery.current.requestTerminalInventoryRecovery()
      recovery.current.requestTerminalInventoryRecovery()
      confirmation.resolve(false)
      await flush()
    })

    expect(fetchTerminals).toHaveBeenCalledTimes(3)
    await advance(10_000)
    expect(fetchTerminals).toHaveBeenCalledTimes(3)
  })

  it('retains one cycle across lifecycle suspension and fences the old pass', async () => {
    const oldPass = deferredPromise<boolean>()
    fetchTerminals.mockImplementationOnce(() => oldPass.promise).mockResolvedValueOnce(false)
    await mount()

    act(() => {
      recovery.current.requestTerminalInventoryRecovery()
      recovery.current.suspendTerminalInventoryRecovery(true)
    })
    await act(async () => {
      oldPass.resolve(false)
      await flush()
    })
    expect(fetchTerminals).toHaveBeenCalledTimes(1)

    resume()
    await act(flush)
    expect(fetchTerminals).toHaveBeenCalledTimes(2)
  })

  it('drops queued work when the recovery scope changes', async () => {
    const oldPass = deferredPromise<boolean>()
    fetchTerminals.mockImplementationOnce(() => oldPass.promise)
    await mount()

    requestTwice()
    await act(async () => {
      recovery.rerender('host::worktree-b')
    })
    await act(async () => {
      oldPass.resolve(false)
      await flush()
    })
    resume()

    expect(fetchTerminals).toHaveBeenCalledTimes(1)
  })

  it('does not let an old inventory completion move the new scope deadline', async () => {
    const oldPass = deferredPromise<boolean>()
    let reportPhysicalStart: ((startedAt: number) => void) | undefined
    fetchTerminals.mockImplementationOnce(async (options) => {
      reportPhysicalStart = options?.onPhysicalRequestStarted
      return oldPass.promise
    })
    await mount('scope-a')
    vi.setSystemTime(100)
    const oldRefresh = recovery.current.refreshTerminalInventory
    expect(oldRefresh).toEqual(expect.any(Function))
    const oldRequest = oldRefresh!()
    await flush()
    reportPhysicalStart?.(100)
    expect(recovery.current.isCertifiedTerminalSweepDue(100)).toBe(false)

    await act(async () => {
      recovery.rerender('scope-b')
      await flush()
    })
    expect(recovery.current.isCertifiedTerminalSweepDue(100)).toBe(true)

    reportPhysicalStart?.(100)
    oldPass.resolve(true)
    await oldRequest
    await flush()
    expect(recovery.current.isCertifiedTerminalSweepDue(100)).toBe(true)
  })
})
