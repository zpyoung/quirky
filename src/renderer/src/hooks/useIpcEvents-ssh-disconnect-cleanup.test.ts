import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildStoreState } from './ipc-events-agent-status-store-test-fixtures'
import { mountIpcEvents } from './ipc-events-agent-status-window-test-fixtures'

describe('useIpcEvents SSH disconnect cleanup', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('clears remote agent and port state when an SSH connection fully disconnects', async () => {
    const setSshConnectionState = vi.fn()
    const setSshTargetsMetadata = vi.fn()
    const clearRemovedSshTargetState = vi.fn()
    const targetRemovedListenerRef: { current: ((data: { targetId: string }) => void) | null } = {
      current: null
    }
    const pendingListTargets: {
      resolve: (targets: { id: string; label: string }[]) => void
      reject: (err: unknown) => void
    }[] = []
    let listTargetsCallCount = 0
    const listTargets = vi.fn(() => {
      listTargetsCallCount += 1
      if (listTargetsCallCount === 1) {
        return Promise.resolve([{ id: 'conn-1', label: 'Remote' }])
      }
      return new Promise<{ id: string; label: string }[]>((resolve, reject) => {
        pendingListTargets.push({ resolve, reject })
      })
    })
    const sshStateListenerRef: {
      current: ((data: { targetId: string; state: unknown }) => void) | null
    } = {
      current: null
    }
    const sshTargetLabels = new Map<string, string>([['conn-1', 'Remote']])
    const storeState = buildStoreState({
      setSshConnectionState,
      setSshTargetsMetadata,
      clearRemoteDetectedAgents: vi.fn(),
      clearRemovedSshTargetState,
      sshConnectionStates: new Map(),
      repos: [{ id: 'repo-1', connectionId: 'conn-1' }],
      worktreesByRepo: {
        'repo-1': [{ id: 'wt-1', repoId: 'repo-1' }]
      },
      tabsByWorktree: {
        'wt-1': [
          { id: 'tab-1', ptyId: 'pty-1', worktreeId: 'wt-1', title: 'Terminal 1' },
          { id: 'tab-2', ptyId: null, worktreeId: 'wt-1', title: 'Terminal 2' }
        ]
      },
      sshTargetLabels
    })

    await mountIpcEvents(
      {
        getState: () => storeState,
        setState: vi.fn((updater: (state: typeof storeState) => typeof storeState) =>
          updater(storeState)
        )
      },
      {
        ssh: {
          listTargets,
          onStateChanged: (listener: (data: { targetId: string; state: unknown }) => void) => {
            sshStateListenerRef.current = listener
            return () => {}
          },
          onTargetRemoved: (listener: (data: { targetId: string }) => void) => {
            targetRemovedListenerRef.current = listener
            return () => {}
          }
        }
      }
    )
    await Promise.resolve()

    if (typeof sshStateListenerRef.current !== 'function') {
      throw new Error('Expected ssh state listener to be registered')
    }

    sshStateListenerRef.current({
      targetId: 'conn-1',
      state: { status: 'disconnected', error: null, reconnectAttempt: 0 }
    })

    expect(setSshConnectionState).toHaveBeenCalledWith(
      'conn-1',
      expect.objectContaining({ status: 'disconnected' })
    )
    expect(storeState.clearRemoteDetectedAgents).toHaveBeenCalledWith('conn-1')

    setSshConnectionState.mockClear()
    sshStateListenerRef.current({
      targetId: 'conn-removed',
      state: { status: 'disconnected', error: null, reconnectAttempt: 0 }
    })
    expect(pendingListTargets).toHaveLength(1)
    pendingListTargets.shift()!.resolve([])
    await Promise.resolve()
    await Promise.resolve()

    expect(setSshConnectionState).not.toHaveBeenCalled()
    expect(clearRemovedSshTargetState).toHaveBeenCalledWith('conn-removed')

    // removal by any client (Settings, CLI, paired client) clears the target's live state
    clearRemovedSshTargetState.mockClear()
    targetRemovedListenerRef.current?.({ targetId: 'conn-1' })
    expect(clearRemovedSshTargetState).toHaveBeenCalledWith('conn-1')

    clearRemovedSshTargetState.mockClear()
    setSshConnectionState.mockClear()

    const connectingState = {
      targetId: 'conn-new',
      status: 'connecting',
      error: null,
      reconnectAttempt: 0
    }
    const errorState = {
      targetId: 'conn-new',
      status: 'error',
      error: 'Connection failed',
      reconnectAttempt: 0
    }
    sshStateListenerRef.current({
      targetId: 'conn-new',
      state: connectingState
    })
    sshStateListenerRef.current({
      targetId: 'conn-new',
      state: errorState
    })

    expect(pendingListTargets).toHaveLength(2)
    const resolveConnectingTargets = pendingListTargets.shift()!.resolve
    const resolveErrorTargets = pendingListTargets.shift()!.resolve
    const targets = [{ id: 'conn-new', label: 'New remote' }]
    resolveErrorTargets(targets)
    await Promise.resolve()
    await Promise.resolve()
    resolveConnectingTargets(targets)
    await Promise.resolve()
    await Promise.resolve()

    expect(clearRemovedSshTargetState).not.toHaveBeenCalled()
    expect(setSshTargetsMetadata).toHaveBeenCalledWith(targets)
    expect(setSshConnectionState).toHaveBeenCalledTimes(1)
    expect(setSshConnectionState).toHaveBeenCalledWith('conn-new', errorState)

    setSshTargetsMetadata.mockClear()
    setSshConnectionState.mockClear()

    const staleState = {
      targetId: 'conn-known-late',
      status: 'connecting',
      error: null,
      reconnectAttempt: 0
    }
    const latestState = {
      targetId: 'conn-known-late',
      status: 'error',
      error: 'Connection failed',
      reconnectAttempt: 1
    }
    sshStateListenerRef.current({
      targetId: 'conn-known-late',
      state: staleState
    })
    expect(pendingListTargets).toHaveLength(1)
    sshTargetLabels.set('conn-known-late', 'Late remote')
    sshStateListenerRef.current({
      targetId: 'conn-known-late',
      state: latestState
    })
    pendingListTargets.shift()!.resolve([{ id: 'conn-known-late', label: 'Late remote' }])
    await Promise.resolve()
    await Promise.resolve()

    expect(setSshTargetsMetadata).not.toHaveBeenCalled()
    expect(setSshConnectionState).toHaveBeenCalledTimes(1)
    expect(setSshConnectionState).toHaveBeenCalledWith('conn-known-late', latestState)

    setSshConnectionState.mockClear()
    const refreshFailureState = {
      targetId: 'conn-refresh-failure',
      status: 'connecting',
      error: null,
      reconnectAttempt: 0
    }
    sshStateListenerRef.current({
      targetId: 'conn-refresh-failure',
      state: refreshFailureState
    })
    expect(pendingListTargets).toHaveLength(1)
    pendingListTargets.shift()!.reject(new Error('first refresh failed'))
    await Promise.resolve()
    expect(pendingListTargets).toHaveLength(1)
    pendingListTargets.shift()!.reject(new Error('second refresh failed'))
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(setSshConnectionState).toHaveBeenCalledTimes(1)
    expect(setSshConnectionState).toHaveBeenCalledWith('conn-refresh-failure', refreshFailureState)
  })
})
