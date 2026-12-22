import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState } from '../transport/types'
import type { SessionTabsApplyOutcome } from './mobile-session-tabs-stream-health'
import { useMobileSessionTabsReconciliation } from './use-mobile-session-tabs-reconciliation'
import type { MobileTerminalInventoryRefreshOptions } from './use-mobile-terminal-inventory-recovery'

const lifecycle = vi.hoisted(() => ({
  appState: 'active',
  focused: true,
  listeners: new Set<(state: string) => void>()
}))

vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return lifecycle.appState
    },
    addEventListener(_event: string, listener: (state: string) => void) {
      lifecycle.listeners.add(listener)
      return { remove: () => lifecycle.listeners.delete(listener) }
    }
  }
}))

vi.mock('expo-router', async () => {
  const React = await import('react')
  return {
    useFocusEffect(effect: () => void | (() => void)): void {
      React.useEffect(() => (lifecycle.focused ? effect() : undefined), [effect, lifecycle.focused])
    }
  }
})

type TestResult = {
  type?: 'snapshot' | 'updated' | 'error' | 'end'
  snapshotVersion: number
  tabs: string[]
}

const fetchTerminals = vi.fn(async (options?: MobileTerminalInventoryRefreshOptions) => {
  options?.onPhysicalRequestStarted?.(Date.now())
  return true
})
const unsubscribe = vi.fn()
let recoveryNeeded = false
let clearRecoveryAt = Number.POSITIVE_INFINITY
let streamListener: ((payload: unknown) => void) | null = null
let connectionState: ConnectionState = 'connected'
let clientConnectionState: ConnectionState = 'connected'
let client: ReturnType<typeof rpcTestClient>
let currentClient: ReturnType<typeof rpcTestClient>
let currentWorktreeId = 'repo::worktree'
let currentScopeKey = 'host::repo::worktree'
let hook: MountedHook<undefined, ReturnType<typeof useReconciliation>>

function listingClient() {
  let listSequence = 0
  const listing = rpcTestClient(() => {
    listSequence += 1
    return rpcOk({ snapshotVersion: listSequence, tabs: [`tab-${listSequence}`] })
  })
  listing.getState.mockImplementation(() => clientConnectionState)
  listing.subscribe.mockImplementation((_method, _params, listener) => {
    streamListener = listener
    return unsubscribe
  })
  return listing
}

function applyWithRecovery(value: TestResult): SessionTabsApplyOutcome<string> {
  if (Date.now() >= clearRecoveryAt) {
    recoveryNeeded = false
  }
  return { accepted: true, effectiveTabs: value.tabs }
}

const consumeAcceptedSessionTabs = vi.fn()
const hasRecoveryNeed = () => recoveryNeeded

function useReconciliation() {
  return useMobileSessionTabsReconciliation<TestResult, string>({
    client: currentClient,
    connState: connectionState,
    worktreeId: currentWorktreeId,
    applySessionTabs: applyWithRecovery,
    consumeAcceptedSessionTabs,
    fetchTerminals,
    terminalInventoryRecoveryScopeKey: currentScopeKey,
    hasRecoveryNeed
  })
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

async function settle(run: () => void): Promise<void> {
  await act(async () => {
    run()
    await flush()
  })
}

const rerender = () => settle(() => hook.rerender(undefined))
const requestRecovery = () => settle(() => hook.current.requestTerminalInventoryRecovery())
const emitStream = (payload: TestResult) => settle(() => streamListener?.(payload))

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function setAppState(state: string): Promise<void> {
  lifecycle.appState = state
  await settle(() => {
    for (const listener of lifecycle.listeners) {
      listener(state)
    }
  })
}

function expectedRecoveryInventoryOptions() {
  return expect.objectContaining({
    allowEmptyLoaded: true,
    onPhysicalRequestStarted: expect.any(Function)
  })
}

describe('useMobileSessionTabsReconciliation', () => {
  async function mount(): Promise<void> {
    hook = await mountHookAsync(useReconciliation, undefined)
    await act(flush)
  }

  /** Mounts with a certified stream and forgets the startup traffic. */
  async function mountCertified(): Promise<void> {
    await mount()
    await emitStream({ type: 'updated', snapshotVersion: 1, tabs: ['tab-1'] })
    client.sendRequest.mockClear()
    fetchTerminals.mockClear()
  }

  async function mountWithPendingConfirmation(): Promise<void> {
    await mountCertified()
    await requestRecovery()
    expect(fetchTerminals).toHaveBeenCalledTimes(1)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    lifecycle.appState = 'active'
    lifecycle.focused = true
    lifecycle.listeners.clear()
    connectionState = 'connected'
    clientConnectionState = 'connected'
    client = listingClient()
    currentClient = client
    currentWorktreeId = 'repo::worktree'
    currentScopeKey = 'host::repo::worktree'
    recoveryNeeded = false
    clearRecoveryAt = Number.POSITIVE_INFINITY
    fetchTerminals.mockReset()
    fetchTerminals.mockImplementation(async (options?: MobileTerminalInventoryRefreshOptions) => {
      options?.onPhysicalRequestStarted?.(Date.now())
      return true
    })
    unsubscribe.mockClear()
  })

  afterEach(() => {
    streamListener = null
    vi.useRealTimers()
  })

  it('runs one terminal health sweep and zero tab lists in a certified warm minute', async () => {
    await mountCertified()

    await advance(60_000)

    expect(client.sendRequest).not.toHaveBeenCalled()
    expect(fetchTerminals).toHaveBeenCalledTimes(1)
  })

  it('backs off a failed certified terminal sweep for another minute', async () => {
    await mountCertified()
    fetchTerminals.mockResolvedValue(false)

    await advance(60_000)
    expect(fetchTerminals).toHaveBeenCalledTimes(1)

    await advance(58_000)
    expect(fetchTerminals).toHaveBeenCalledTimes(1)

    await advance(2_000)
    expect(fetchTerminals).toHaveBeenCalledTimes(2)
  })

  it('coalesces terminal teardown into two separated inventory passes', async () => {
    await mountCertified()

    await settle(() => {
      hook.current.requestTerminalInventoryRecovery()
      hook.current.requestTerminalInventoryRecovery()
      hook.current.requestTerminalInventoryRecovery()
    })

    expect(fetchTerminals).toHaveBeenCalledExactlyOnceWith(expectedRecoveryInventoryOptions())
    await advance(749)
    expect(fetchTerminals).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(fetchTerminals).toHaveBeenCalledTimes(2)
    expect(fetchTerminals).toHaveBeenLastCalledWith(expectedRecoveryInventoryOptions())
  })

  it('moves the certified sweep deadline after teardown recovery', async () => {
    await mountCertified()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000)
      hook.current.requestTerminalInventoryRecovery()
      await flush()
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(fetchTerminals).toHaveBeenCalledTimes(2)
    expect(fetchTerminals).toHaveBeenNthCalledWith(1, expectedRecoveryInventoryOptions())
    expect(fetchTerminals).toHaveBeenNthCalledWith(2, expectedRecoveryInventoryOptions())
  })

  it.each(['failure', 'rejection'] as const)(
    'does not confirm terminal absence after an unverifiable first-pass %s',
    async (outcome) => {
      await mountCertified()
      if (outcome === 'failure') {
        fetchTerminals.mockResolvedValueOnce(false)
      } else {
        fetchTerminals.mockRejectedValueOnce(new Error('transport lost'))
      }

      await requestRecovery()
      await advance(750)

      expect(fetchTerminals).toHaveBeenCalledExactlyOnceWith(expectedRecoveryInventoryOptions())
    }
  )

  it.each(['background', 'blur', 'disconnect', 'socket-loss', 'unmount'] as const)(
    'cancels terminal inventory confirmation on %s',
    async (lifecycleChange) => {
      await mountWithPendingConfirmation()

      if (lifecycleChange === 'background') {
        await setAppState('background')
      } else if (lifecycleChange === 'blur') {
        lifecycle.focused = false
        await rerender()
      } else if (lifecycleChange === 'disconnect') {
        connectionState = 'disconnected'
        await rerender()
      } else if (lifecycleChange === 'socket-loss') {
        clientConnectionState = 'disconnected'
      } else {
        await settle(() => hook.unmount())
      }

      await advance(750)
      expect(fetchTerminals).toHaveBeenCalledTimes(1)
    }
  )

  it('resumes a pending terminal confirmation after returning to the foreground', async () => {
    await mountWithPendingConfirmation()

    await setAppState('background')
    await advance(750)
    expect(fetchTerminals).toHaveBeenCalledTimes(1)

    await setAppState('active')
    await advance(750)

    expect(fetchTerminals).toHaveBeenCalledTimes(4)
    expect(fetchTerminals).toHaveBeenNthCalledWith(3, expectedRecoveryInventoryOptions())
    expect(fetchTerminals).toHaveBeenNthCalledWith(4, expectedRecoveryInventoryOptions())
  })

  it('resumes pending terminal recovery after a silent socket reconnect', async () => {
    await mountWithPendingConfirmation()

    clientConnectionState = 'disconnected'
    await advance(750)
    expect(fetchTerminals).toHaveBeenCalledTimes(1)

    clientConnectionState = 'connected'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_250)
      await vi.advanceTimersByTimeAsync(750)
    })

    expect(fetchTerminals).toHaveBeenCalledTimes(3)
    expect(fetchTerminals).toHaveBeenNthCalledWith(2, expectedRecoveryInventoryOptions())
    expect(fetchTerminals).toHaveBeenNthCalledWith(3, expectedRecoveryInventoryOptions())
  })

  it('resumes a pending terminal confirmation after controller replacement', async () => {
    await mountWithPendingConfirmation()

    // A spread is a distinct client identity over the same request and stream spies.
    currentClient = { ...client }
    await rerender()
    expect(fetchTerminals).toHaveBeenCalledTimes(3)

    await advance(750)
    expect(fetchTerminals).toHaveBeenCalledTimes(4)
    expect(fetchTerminals).toHaveBeenLastCalledWith(expectedRecoveryInventoryOptions())
  })

  it('drops pending terminal confirmation when the route identity changes', async () => {
    await mountWithPendingConfirmation()

    currentWorktreeId = 'repo::other-worktree'
    currentScopeKey = 'host::repo::other-worktree'
    await rerender()
    await advance(750)

    expect(fetchTerminals).toHaveBeenCalledTimes(2)
    expect(fetchTerminals).toHaveBeenLastCalledWith(
      expect.objectContaining({ onPhysicalRequestStarted: expect.any(Function) })
    )
  })

  it('starts replacement-tab polling after confirmed terminal inventory absence', async () => {
    await mountCertified()
    clearRecoveryAt = 4_000
    let successfulEmptyInventories = 0
    let terminalPruned = false
    fetchTerminals.mockImplementation(async () => {
      successfulEmptyInventories += 1
      if (successfulEmptyInventories === 2) {
        terminalPruned = true
        recoveryNeeded = true
      }
      return true
    })

    await requestRecovery()
    expect(terminalPruned).toBe(false)

    await advance(750)
    expect(successfulEmptyInventories).toBe(2)
    expect(terminalPruned).toBe(true)

    await advance(5_250)

    expect(client.sendRequest).toHaveBeenCalledTimes(2)
    expect(recoveryNeeded).toBe(false)
  })

  it('runs an immediate list plus five fallback lists over ten probing seconds', async () => {
    await mount()

    await advance(10_000)

    expect(client.sendRequest).toHaveBeenCalledTimes(6)
    expect(fetchTerminals).toHaveBeenCalledTimes(6)
  })

  it('runs an immediate list plus five fallback lists after stream degradation', async () => {
    await mountCertified()
    await emitStream({ type: 'error', snapshotVersion: 1, tabs: [] })

    await advance(10_000)

    expect(client.sendRequest).toHaveBeenCalledTimes(6)
    expect(fetchTerminals).toHaveBeenCalledTimes(5)
  })

  it('does no reconciliation work while backgrounded or blurred', async () => {
    lifecycle.appState = 'background'
    await mount()
    await emitStream({ type: 'snapshot', snapshotVersion: 1, tabs: ['tab-1'] })
    await advance(60_000)
    expect(client.sendRequest).not.toHaveBeenCalled()
    expect(fetchTerminals).not.toHaveBeenCalled()

    lifecycle.appState = 'active'
    lifecycle.focused = false
    await rerender()
    await advance(60_000)
    expect(client.sendRequest).not.toHaveBeenCalled()
    expect(fetchTerminals).not.toHaveBeenCalled()
  })

  it('reconciles immediately on resume even while the stream is certified', async () => {
    await mount()
    await emitStream({ type: 'updated', snapshotVersion: 1, tabs: ['tab-1'] })
    await setAppState('background')
    client.sendRequest.mockClear()
    fetchTerminals.mockClear()
    await advance(60_000)
    await setAppState('active')

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(fetchTerminals).toHaveBeenCalledTimes(1)
  })

  it('reconciles immediately when a certified route regains focus', async () => {
    await mount()
    await emitStream({ type: 'updated', snapshotVersion: 1, tabs: ['tab-1'] })
    lifecycle.focused = false
    await rerender()
    client.sendRequest.mockClear()
    fetchTerminals.mockClear()

    lifecycle.focused = true
    await rerender()

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(fetchTerminals).toHaveBeenCalledTimes(1)
  })

  it('polls five times through a ten-second close tombstone and then stops', async () => {
    await mountCertified()
    recoveryNeeded = true
    clearRecoveryAt = 10_000

    await advance(12_000)

    expect(client.sendRequest).toHaveBeenCalledTimes(5)
    expect(fetchTerminals).toHaveBeenCalledTimes(5)
    expect(recoveryNeeded).toBe(false)
  })

  it('keeps the controller and physical subscription stable across route rerenders', async () => {
    await mount()
    const initialListener = streamListener

    await rerender()

    expect(client.subscribe).toHaveBeenCalledTimes(1)
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(streamListener).toBe(initialListener)
  })
})
