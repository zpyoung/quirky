import { beforeEach, describe, expect, it, vi } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import { ptyDispatcherMocks } from './store-pty-dispatcher-mock-fixture'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import { shutdownBufferCaptures } from '@/components/terminal-pane/shutdown-buffer-captures'
import { answerRuntimeRpc, resetSleepDoubles, seedSleepStore } from './store-sleep-fixture'
import { WT1 } from './store-workspace-scenario-fixture'

const orderHarness = vi.hoisted(() => {
  const events: string[] = []
  return {
    events,
    settleDeferred: vi.fn(() => events.push('deferred-exit-settlement'))
  }
})

vi.mock('@/components/terminal-pane/pty-shutdown-exit-deferral', () => ({
  clearCommittedPtyShutdownSettlements: vi.fn(),
  hasCommittedPtyShutdownSettlement: vi.fn(() => false),
  markCommittedPtyShutdowns: vi.fn(),
  noteCommittedPtyShutdownSettlements: vi.fn(),
  settleDeferredPtyShutdownExits: orderHarness.settleDeferred
}))

const mockApi = createStoreCascadesMockApi()

describe('shutdownWorktreeTerminals ordering', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    orderHarness.events.length = 0
    resetSleepDoubles(mockApi)
  })

  it('orders capture, guards, handlers, owner stop, renderer kill, commit, cleanup, and exit settlement', async () => {
    const store = seedSleepStore({
      runtime: 'runtime-1',
      tab: { ptyId: 'pty-1' },
      state: {
        dropAgentStatusByWorktree: vi.fn(() => orderHarness.events.push('agent-cleanup')),
        clearPaneForegroundAgentByWorktree: vi.fn()
      }
    })
    shutdownBufferCaptures.set('tab-1', () => orderHarness.events.push('buffer-capture'))
    const unsubscribe = store.subscribe((state, previous) => {
      if (!previous.pendingPtyShutdownIds['pty-1'] && state.pendingPtyShutdownIds['pty-1']) {
        orderHarness.events.push('shutdown-guard-publication')
      }
      if (previous.ptyIdsByTabId['tab-1']?.length && state.ptyIdsByTabId['tab-1']?.length === 0) {
        orderHarness.events.push('terminal-state-cleanup')
      }
    })
    ptyDispatcherMocks.unregisterPtyDataHandlers.mockImplementationOnce(() => {
      orderHarness.events.push('handler-unregister')
      return [
        {
          ptyId: 'pty-1',
          commit: () => orderHarness.events.push('handler-commit'),
          rollback: vi.fn()
        }
      ]
    })
    answerRuntimeRpc(mockApi, ({ method }) => {
      if (method !== 'terminal.sleep') {
        return undefined
      }
      orderHarness.events.push('owner-runtime-rpc')
      return { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true }
    })
    mockApi.pty.kill.mockImplementationOnce(async () => {
      orderHarness.events.push('renderer-kill')
    })

    await store.getState().shutdownWorktreeTerminals(WT1, { keepIdentifiers: true })
    expect(orderHarness.events).toEqual([
      'buffer-capture',
      'shutdown-guard-publication',
      'handler-unregister',
      'owner-runtime-rpc',
      'renderer-kill',
      'handler-commit',
      'terminal-state-cleanup',
      'agent-cleanup',
      'deferred-exit-settlement'
    ])
    unsubscribe()
  })
})
