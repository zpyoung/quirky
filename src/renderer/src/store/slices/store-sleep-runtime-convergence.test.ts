import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import { ptyDispatcherMocks } from './store-pty-dispatcher-mock-fixture'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import { getDefaultSettings } from '../../../../shared/constants'
import { shutdownBufferCaptures } from '@/components/terminal-pane/shutdown-buffer-captures'
import {
  answerRuntimeRpc,
  resetSleepDoubles,
  rpcRefusal,
  seedSleepStore,
  type SleepSeed
} from './store-sleep-fixture'
import { createTestStore, makeRuntimeOwnedWorktree } from './store-test-helpers'
import { WT1, worktreeAt } from './store-workspace-scenario-fixture'

const mockApi = createStoreCascadesMockApi()
const { unregisterPtyDataHandlers, restorePtyDataHandlersAfterFailedShutdown } = ptyDispatcherMocks

type Store = ReturnType<typeof createTestStore>

const PTY = 'remote:runtime-1@@pty-1'

const seedRuntime = (seed: SleepSeed = {}) =>
  seedSleepStore({ runtime: 'runtime-1', ptyIds: [], ...seed })

const sleep = (store: Store) =>
  store.getState().shutdownWorktreeTerminals(WT1, { keepIdentifiers: true })

const calledWith = (args: object) =>
  expect(mockApi.runtimeEnvironments.call).toHaveBeenCalledWith(expect.objectContaining(args))

const notCalledWith = (args: object) =>
  expect(mockApi.runtimeEnvironments.call).not.toHaveBeenCalledWith(expect.objectContaining(args))

const unconverged = {
  stopped: 1,
  stoppedPtyIds: ['pty-1'],
  livePtyIds: ['pty-1'],
  postStopVerified: false,
  postStopFailure: 'terminal_worktree_sleep_still_live',
  remainingLivePtyIds: ['pty-1']
}

function onSleep(reply: () => unknown): void {
  answerRuntimeRpc(mockApi, ({ method }) => (method === 'terminal.sleep' ? reply() : undefined))
}

const listing = (terminals: object[], totalCount = 1, truncated = false) => ({
  terminals,
  totalCount,
  truncated
})

/** A runtime that predates `terminal.sleep`; `list` and `stop` answer the fallback calls. */
function answerLegacyRuntime(list: () => unknown, stop: () => void = () => {}): void {
  answerRuntimeRpc(mockApi, ({ method }) => {
    if (method === 'terminal.sleep') {
      throw rpcRefusal('method_not_found', 'Unknown method')
    }
    if (method === 'terminal.list') {
      return list()
    }
    if (method === 'terminal.stop') {
      stop()
    }
    return { stopped: 1 }
  })
}

describe('shutdownWorktreeTerminals (sleep) — runtime convergence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSleepDoubles(mockApi)
  })

  it('records terminal input even before agent sleep is enabled', () => {
    const store = createTestStore()

    store.getState().recordTerminalInput('tab-1:leaf-1', 1000)

    expect(store.getState().lastTerminalInputAtByPaneKey['tab-1:leaf-1']).toBe(1000)
  })

  it('asks sleep-time buffer capture to skip local scrollback serialization', async () => {
    const capture = vi.fn()
    const store = seedSleepStore({ tab: { ptyId: 'pty-1' } })
    shutdownBufferCaptures.set('tab-1', capture)

    await sleep(store)

    expect(capture).toHaveBeenCalledWith({ includeLocalBuffers: false })
  })

  it('does not stop the active runtime when sleeping an SSH-owned worktree', async () => {
    const ptyId = 'ssh:ssh-1@@pty-1'
    const store = seedSleepStore({
      ptyIds: [ptyId],
      tab: { ptyId },
      state: {
        settings: { ...getDefaultSettings('/tmp'), activeRuntimeEnvironmentId: 'runtime-1' },
        repos: [
          {
            id: 'repo1',
            path: '/repo1',
            displayName: 'Repo 1',
            badgeColor: '#000',
            addedAt: 0,
            connectionId: 'ssh-1'
          }
        ],
        worktreesByRepo: { repo1: [worktreeAt(WT1, { hostId: 'ssh:ssh-1' })] }
      }
    })

    await sleep(store)

    notCalledWith({ method: 'terminal.stop' })
    notCalledWith({ method: 'terminal.sleep' })
    expect(mockApi.pty.kill).toHaveBeenCalledWith(ptyId, { keepHistory: true })
  })

  it.each([
    ['holds the PTY id', ['pty-1'], 'pty-1'],
    ['has no hydrated PTY ids', [], null]
  ])('asks the owner runtime to converge when the client %s', async (_title, ptyIds, ptyId) => {
    const store = seedRuntime({ ptyIds, tab: { ptyId } })

    await sleep(store)

    calledWith({ selector: 'runtime-1', method: 'terminal.sleep' })
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([])
  })

  it('stops the explicit owner runtime when another host is focused', async () => {
    const store = seedSleepStore({
      tab: { ptyId: 'pty-1' },
      state: {
        settings: { ...getDefaultSettings('/tmp'), activeRuntimeEnvironmentId: 'focused-runtime' },
        repos: [
          {
            id: 'repo1',
            path: '/path/repo1',
            displayName: 'Repo 1',
            badgeColor: '#000',
            addedAt: 0,
            executionHostId: 'runtime:owner-runtime'
          }
        ],
        worktreesByRepo: {
          repo1: [
            makeRuntimeOwnedWorktree(
              { id: WT1, repoId: 'repo1', path: '/path/wt1' },
              'owner-runtime'
            )
          ]
        }
      }
    })

    await sleep(store)

    calledWith({ selector: 'owner-runtime', method: 'terminal.sleep' })
    notCalledWith({ selector: 'focused-runtime', method: 'terminal.sleep' })
  })

  it('keeps renderer sleep state retryable when the owner RPC fails', async () => {
    onSleep(() => {
      throw new Error('runtime graph unavailable')
    })
    const store = seedRuntime({ ptyIds: [PTY] })
    store.getState().setAgentStatus('tab-1:leaf-1', {
      state: 'working',
      prompt: 'keep running',
      agentType: 'codex'
    })

    await expect(sleep(store)).rejects.toThrow('runtime graph unavailable')

    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([PTY])
    expect(store.getState().agentStatusByPaneKey['tab-1:leaf-1']).toBeDefined()
    expect(store.getState().suppressedPtyExitIds[PTY]).toBeUndefined()
    expect(unregisterPtyDataHandlers).toHaveBeenCalledWith([PTY])
  })

  it('rejects an owner response that cannot prove physical convergence', async () => {
    onSleep(() => unconverged)

    await expect(sleep(seedRuntime())).rejects.toThrow('terminal_worktree_sleep_still_live')

    expect(unregisterPtyDataHandlers).toHaveBeenCalledWith([])
  })

  it.each([
    null,
    {},
    { postStopVerified: 'yes' },
    { postStopVerified: true, remainingLivePtyIds: 'pty-1' }
  ])('rejects malformed terminal.sleep response %#', async (sleepResult) => {
    // a resolved promise, so that `null` is not replaced by the default `{}` reply
    answerRuntimeRpc(mockApi, ({ method }) =>
      method === 'terminal.sleep' ? Promise.resolve(sleepResult) : undefined
    )

    await expect(sleep(seedRuntime())).rejects.toThrow(
      /terminal_worktree_sleep_(invalid_response|unverified)/
    )
    expect(unregisterPtyDataHandlers).toHaveBeenCalledWith([])
  })

  it('defers owner exit mutation until failed sleep verification rolls back', async () => {
    const store = seedRuntime({ ptyIds: [PTY], tab: { ptyId: PTY } })
    onSleep(() => {
      expect(store.getState().pendingPtyShutdownIds[PTY]).toBe(1)
      store.getState().clearTabPtyId('tab-1', PTY)
      return unconverged
    })

    await expect(sleep(store)).rejects.toThrow('terminal_worktree_sleep_still_live')
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([PTY])
    expect(store.getState().tabsByWorktree[WT1]?.[0]?.ptyId).toBe(PTY)
    expect(store.getState().pendingPtyShutdownIds[PTY]).toBeUndefined()
  })

  it('retains the exit guard until every concurrent renderer shutdown settles', async () => {
    let rejectSleep = (_error: Error): void => {}
    const pendingSleep = new Promise<never>((_resolve, reject) => {
      rejectSleep = reject
    })
    let sleepCallCount = 0
    onSleep(() => {
      sleepCallCount += 1
      return sleepCallCount === 1 ? Promise.reject(new Error('first owner failed')) : pendingSleep
    })
    const store = seedRuntime({ ptyIds: [PTY], tab: { ptyId: PTY } })

    const first = sleep(store)
    const firstRejection = expect(first).rejects.toThrow('first owner failed')
    const second = sleep(store)
    await firstRejection
    expect(store.getState().pendingPtyShutdownIds[PTY]).toBe(1)
    expect(store.getState().suppressedPtyExitIds[PTY]).toBe(true)
    store.getState().clearTabPtyId('tab-1', PTY)
    const secondRejection = expect(second).rejects.toThrow('owner timed out')
    rejectSleep(new Error('owner timed out'))

    await secondRejection
    expect(sleepCallCount).toBe(2)
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual([PTY])
    expect(store.getState().pendingPtyShutdownIds[PTY]).toBeUndefined()
  })

  it('falls back to terminal.stop only when an old runtime lacks terminal.sleep', async () => {
    answerLegacyRuntime(() => listing([{ connected: true, ptyId: null }]))

    await sleep(seedRuntime())

    calledWith({ method: 'terminal.sleep' })
    calledWith({ method: 'terminal.stop' })
    calledWith({
      method: 'terminal.list',
      params: expect.objectContaining({ requireFreshPtyLiveness: true })
    })
  })

  it('waits for delayed legacy runtime teardown before committing sleep', async () => {
    let listCount = 0
    let stopCount = 0
    answerLegacyRuntime(
      () => {
        listCount += 1
        return listing([{ connected: true, ptyId: listCount === 1 ? 'pty-1' : null }])
      },
      () => {
        stopCount += 1
      }
    )

    await sleep(seedRuntime())

    expect(listCount).toBe(2)
    expect(stopCount).toBe(2)
  })

  it('bounds the complete legacy fallback to one wall-clock deadline', async () => {
    let now = 1_000
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const observedTimeouts: { method: string; timeoutMs?: number }[] = []
    try {
      answerRuntimeRpc(mockApi, ({ method, timeoutMs }) => {
        observedTimeouts.push({ method, timeoutMs })
        if (method === 'terminal.sleep') {
          throw rpcRefusal('method_not_found', 'Unknown method')
        }
        now += 6_000
        return method === 'terminal.list'
          ? listing([{ connected: true, ptyId: 'pty-discovered' }])
          : { stopped: 1 }
      })

      await expect(sleep(seedRuntime())).rejects.toThrow(
        'terminal_worktree_sleep_legacy_unverified'
      )

      expect(observedTimeouts.filter(({ method }) => method === 'terminal.stop')).toEqual([
        { method: 'terminal.stop', timeoutMs: 15_000 },
        { method: 'terminal.stop', timeoutMs: 3_000 }
      ])
      expect(observedTimeouts.filter(({ method }) => method === 'terminal.list')).toEqual([
        { method: 'terminal.list', timeoutMs: 5_000 }
      ])
    } finally {
      dateNow.mockRestore()
    }
  })

  it('keeps legacy sleep retryable when fresh listing is truncated or malformed', async () => {
    vi.useFakeTimers()
    try {
      let listCount = 0
      answerLegacyRuntime(() => {
        listCount += 1
        return listCount <= 4 ? listing([{ connected: true, ptyId: null }], 2, true) : listing([{}])
      })

      const attempt = sleep(seedRuntime())
      const rejection = expect(attempt).rejects.toThrow('terminal_worktree_sleep_legacy_unverified')
      await vi.runAllTimersAsync()
      await rejection

      expect(listCount).toBe(8)
      expect(unregisterPtyDataHandlers).toHaveBeenCalledWith([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not fall back for non-compatibility runtime sleep failures', async () => {
    answerRuntimeRpc(mockApi, () => {
      throw rpcRefusal('terminal_liveness_unavailable', 'Daemon unavailable')
    })

    await expect(sleep(seedRuntime())).rejects.toThrow('Daemon unavailable')
    notCalledWith({ method: 'terminal.stop' })
  })

  it('rolls back renderer teardown when a local physical PTY kill rejects', async () => {
    const handlerSnapshots = [{ ptyId: 'pty-1', dataHandler: vi.fn() }]
    unregisterPtyDataHandlers.mockReturnValueOnce(handlerSnapshots)
    mockApi.pty.kill.mockRejectedValueOnce(new Error('physical stop failed'))
    const store = seedSleepStore()
    store.getState().setAgentStatus('tab-1:leaf-1', {
      state: 'working',
      prompt: 'still live',
      agentType: 'codex'
    })

    await expect(sleep(store)).rejects.toThrow('physical stop failed')

    expect(restorePtyDataHandlersAfterFailedShutdown).toHaveBeenCalledWith(handlerSnapshots)
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual(['pty-1'])
    expect(store.getState().agentStatusByPaneKey['tab-1:leaf-1']).toBeDefined()
    expect(store.getState().suppressedPtyExitIds['pty-1']).toBeUndefined()
  })

  it('waits for sibling local PTY kills before rolling back a failed shutdown', async () => {
    let resolveSlowKill = (): void => {}
    const slowKill = new Promise<void>((resolve) => {
      resolveSlowKill = resolve
    })
    const handlerSnapshots = [
      { ptyId: 'pty-fails', dataHandler: vi.fn() },
      { ptyId: 'pty-slow', dataHandler: vi.fn() }
    ]
    unregisterPtyDataHandlers.mockReturnValueOnce(handlerSnapshots)
    mockApi.pty.kill.mockImplementation((ptyId: string) =>
      ptyId === 'pty-fails' ? Promise.reject(new Error('physical stop failed')) : slowKill
    )
    const store = seedSleepStore({ ptyIds: ['pty-fails', 'pty-slow'] })

    const shutdown = sleep(store)
    const rejection = expect(shutdown).rejects.toThrow('physical stop failed')
    await vi.waitFor(() => expect(mockApi.pty.kill).toHaveBeenCalledTimes(2))
    expect(restorePtyDataHandlersAfterFailedShutdown).not.toHaveBeenCalled()
    expect(store.getState().pendingPtyShutdownIds['pty-slow']).toBe(1)

    resolveSlowKill()
    await rejection

    expect(restorePtyDataHandlersAfterFailedShutdown).toHaveBeenCalledWith([handlerSnapshots[0]])
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual(['pty-fails'])
    expect(store.getState().suppressedPtyExitIds['pty-slow']).toBe(true)
    expect(store.getState().suppressedPtyExitIds['pty-fails']).toBeUndefined()
    expect(store.getState().pendingPtyShutdownIds['pty-slow']).toBeUndefined()
  })
})
