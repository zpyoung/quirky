import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import { ptyDispatcherMocks } from './store-pty-dispatcher-mock-fixture'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import {
  answerRuntimeRpc,
  liveResumeAnchor,
  reportAgent,
  resetSleepDoubles,
  seedSleepStore,
  type SleepSeed
} from './store-sleep-fixture'
import { WT1 } from './store-workspace-scenario-fixture'

const mockApi = createStoreCascadesMockApi()
const { unregisterPtyDataHandlers } = ptyDispatcherMocks

type Store = ReturnType<typeof seedSleepStore>

const verified = (ptyIds: string[]) => ({
  stoppedPtyIds: ptyIds,
  livePtyIds: ptyIds,
  postStopVerified: true
})

function onStopExact(reply: () => unknown = () => verified(['pty-1'])): void {
  answerRuntimeRpc(mockApi, ({ method }) => (method === 'terminal.stopExact' ? reply() : undefined))
}

function seedRuntimeCodex(seed: SleepSeed = {}): Store {
  return seedSleepStore({ runtime: 'runtime-1', ptyIds: [], tab: { title: 'Codex' }, ...seed })
}

const reportDone = (store: Store, prompt = 'resume live') =>
  reportAgent(store, 'tab-1:live', { state: 'done', prompt, session: 'live-session' })

const sleepExactly = (
  store: Store,
  expectedRuntimePtyIds = ['pty-1'],
  shutdownReason?: 'auto-hibernate-completed-agent'
) =>
  store.getState().shutdownWorktreeTerminals(WT1, {
    keepIdentifiers: true,
    sleepingPaneKeys: ['tab-1:live'],
    expectedRuntimePtyIds,
    ...(shutdownReason ? { shutdownReason } : {})
  })

describe('shutdownWorktreeTerminals (sleep) — exact runtime stop', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSleepDoubles(mockApi)
  })

  it('commits sleep state after exact runtime stop for runtime-backed PTYs', async () => {
    const store = seedRuntimeCodex()
    onStopExact()
    reportAgent(store, 'tab-1:live', {
      state: 'working',
      prompt: 'resume live',
      at: Date.now(),
      session: 'live-session'
    })

    await sleepExactly(store)

    expect(mockApi.runtimeEnvironments.call).toHaveBeenCalledWith(
      expect.objectContaining({
        selector: 'runtime-1',
        method: 'terminal.stopExact',
        params: expect.objectContaining({ expectedPtyIds: ['pty-1'], keepHistory: true })
      })
    )
    expect(store.getState().sleepingAgentSessionsByPaneKey['tab-1:live']).toMatchObject({
      origin: 'worktree-sleep',
      providerSession: { key: 'session_id', id: 'live-session' }
    })
    expect(store.getState().agentStatusByPaneKey['tab-1:live']).toBeUndefined()
    expect(mockApi.pty.kill).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the post-check is inconclusive',
      () => ({
        ...verified(['pty-1']),
        postStopVerified: false,
        postStopFailure: 'terminal_liveness_unavailable'
      }),
      'terminal_liveness_unavailable'
    ],
    [
      'the reply omits post-check proof',
      () => ({ stoppedPtyIds: ['pty-1'], livePtyIds: ['pty-1'] }),
      'exact_terminal_stop_unverified'
    ],
    [
      'the stop fails',
      () => {
        throw new Error('stop failed')
      },
      'stop failed'
    ]
  ])('does not commit sleep state when %s', async (_title, reply, message) => {
    const store = seedRuntimeCodex()
    onStopExact(reply)
    reportDone(store)

    await expect(sleepExactly(store)).rejects.toThrow(message)

    // Why: done resumable agent keeps its origin:'live' anchor (#9454); a failed stop rolls back to it, not undefined, and never commits worktree-sleep.
    expect(store.getState().sleepingAgentSessionsByPaneKey['tab-1:live']).toMatchObject(
      liveResumeAnchor('live-session')
    )
    expect(store.getState().agentStatusByPaneKey['tab-1:live']).toBeDefined()
    expect(store.getState().suppressedPtyExitIds['pty-1']).toBeUndefined()
    expect(unregisterPtyDataHandlers).not.toHaveBeenCalledWith(['pty-1'])
    expect(mockApi.pty.kill).not.toHaveBeenCalled()
  })

  it('does not commit sleep state when exact runtime stop returns the wrong set', async () => {
    const store = seedRuntimeCodex()
    onStopExact(() => ({ ...verified(['pty-1']), livePtyIds: ['pty-1', 'pty-shell'] }))
    store
      .getState()
      .setAgentStatus('tab-1:live', { state: 'done', prompt: 'resume live', agentType: 'codex' })

    await expect(sleepExactly(store)).rejects.toThrow('exact_terminal_stop_mismatch')

    expect(store.getState().sleepingAgentSessionsByPaneKey['tab-1:live']).toBeUndefined()
    expect(store.getState().agentStatusByPaneKey['tab-1:live']).toBeDefined()
    expect(mockApi.pty.kill).not.toHaveBeenCalled()
  })

  it('clears exact-stop exit suppression when a slept PTY ID wakes live again', async () => {
    const store = seedRuntimeCodex({ ptyIds: ['remote:runtime-1@@pty-1'] })
    onStopExact()
    reportDone(store)

    await sleepExactly(store)
    expect(store.getState().suppressedPtyExitIds['remote:runtime-1@@pty-1']).toBe(true)
    expect(store.getState().suppressedPtyExitIds['pty-1']).toBeUndefined()

    store.getState().updateTabPtyId('tab-1', 'remote:runtime-1@@pty-1')

    expect(store.getState().suppressedPtyExitIds['remote:runtime-1@@pty-1']).toBeUndefined()
  })

  it('suppresses only the scoped remote PTY identity before exact runtime stop resolves', async () => {
    const store = seedRuntimeCodex({ ptyIds: ['remote:env-1@@terminal-1'] })
    let sawWrappedSuppressedDuringStop = false
    let sawRawSuppressedDuringStop = false
    onStopExact(() => {
      sawWrappedSuppressedDuringStop = store
        .getState()
        .consumeSuppressedPtyExit('remote:env-1@@terminal-1')
      sawRawSuppressedDuringStop = store.getState().consumeSuppressedPtyExit('terminal-1')
      return verified(['terminal-1'])
    })
    reportDone(store)

    await sleepExactly(store, ['terminal-1'])

    expect(sawWrappedSuppressedDuringStop).toBe(true)
    expect(store.getState().suppressedPtyExitIds['remote:runtime-1@@terminal-1']).toBeUndefined()
    expect(sawRawSuppressedDuringStop).toBe(false)
    expect(unregisterPtyDataHandlers).toHaveBeenCalledWith(['remote:env-1@@terminal-1'])
    expect(unregisterPtyDataHandlers).not.toHaveBeenCalledWith(['terminal-1'])
  })

  it('still kills a local renderer PTY whose id matches a remote exact-stop handle', async () => {
    const ptyIds = ['remote:runtime-1@@terminal-1', 'terminal-1']
    const store = seedSleepStore({ runtime: 'runtime-1', ptyIds })
    onStopExact(() => verified(['terminal-1']))

    await store.getState().shutdownWorktreeTerminals(WT1, { expectedRuntimePtyIds: ['terminal-1'] })

    expect(mockApi.pty.kill).toHaveBeenCalledWith('terminal-1', { keepHistory: false })
    expect(unregisterPtyDataHandlers).toHaveBeenCalledWith([
      'remote:runtime-1@@terminal-1',
      'terminal-1'
    ])
  })

  it('does not consume a colliding raw PTY guard when a scoped remote PTY wakes', () => {
    const store = seedSleepStore({ ptyIds: [], tab: { title: 'Codex' } })
    store.getState().suppressPtyExit('remote:env-1@@terminal-1')
    store.getState().suppressPtyExit('terminal-1')

    store.getState().updateTabPtyId('tab-1', 'remote:env-1@@terminal-1')

    expect(store.getState().suppressedPtyExitIds['remote:env-1@@terminal-1']).toBeUndefined()
    expect(store.getState().suppressedPtyExitIds['terminal-1']).toBe(true)
  })

  it('migrates legacy remote lifecycle state to the scoped PTY identity on attach', () => {
    const legacyPtyId = 'remote:terminal-1'
    const scopedPtyId = 'remote:env-1@@terminal-1'
    const notice = { previousAccountLabel: 'old', nextAccountLabel: 'new' }
    const store = seedSleepStore({
      ptyIds: [legacyPtyId],
      tab: { ptyId: legacyPtyId },
      state: {
        suppressedPtyExitIds: { [legacyPtyId]: true },
        pendingPaneAccountRestarts: { [legacyPtyId]: 'codex' },
        codexRestartNoticeByPtyId: { [legacyPtyId]: notice },
        migrationUnsupportedByPtyId: {
          [legacyPtyId]: {
            ptyId: legacyPtyId,
            paneKey: 'tab-1:leaf-1',
            reason: 'legacy-numeric-pane-key',
            source: 'local',
            updatedAt: 1
          }
        }
      }
    })

    store.getState().updateTabPtyId('tab-1', scopedPtyId)
    const state = store.getState()

    expect(state.ptyIdsByTabId['tab-1']).toEqual([scopedPtyId])
    expect(state.tabsByWorktree[WT1][0]?.ptyId).toBe(scopedPtyId)
    expect(state.suppressedPtyExitIds[legacyPtyId]).toBeUndefined()
    expect(state.suppressedPtyExitIds[scopedPtyId]).toBeUndefined()
    expect(state.pendingPaneAccountRestarts).toEqual({ [scopedPtyId]: 'codex' })
    expect(state.codexRestartNoticeByPtyId[scopedPtyId]).toEqual({
      previousAccountLabel: 'old',
      nextAccountLabel: 'new'
    })
    expect(state.migrationUnsupportedByPtyId[scopedPtyId]?.ptyId).toBe(scopedPtyId)
  })

  it('commits the pre-stop sleeping record when exact-stop exit clears live status', async () => {
    const store = seedRuntimeCodex()
    onStopExact(() => {
      store.getState().removeAgentStatus('tab-1:live')
      return verified(['pty-1'])
    })
    reportAgent(store, 'tab-1:live', {
      state: 'working',
      prompt: 'resume live',
      at: Date.now(),
      session: 'live-session'
    })

    await sleepExactly(store)

    expect(store.getState().sleepingAgentSessionsByPaneKey['tab-1:live']).toMatchObject({
      origin: 'worktree-sleep',
      providerSession: { key: 'session_id', id: 'live-session' }
    })
  })

  it('commits pre-stop retained evidence when exact-stop clears live status during hibernation', async () => {
    const store = seedRuntimeCodex()
    onStopExact(() => {
      store.getState().removeAgentStatus('tab-1:live')
      return verified(['pty-1'])
    })
    reportAgent(store, 'tab-1:live', {
      state: 'done',
      prompt: 'resume live',
      lastAssistantMessage: 'done',
      session: 'live-session'
    })

    await sleepExactly(store, ['pty-1'], 'auto-hibernate-completed-agent')

    expect(store.getState().agentStatusByPaneKey['tab-1:live']).toBeUndefined()
    expect(store.getState().retainedAgentsByPaneKey['tab-1:live']).toMatchObject({
      worktreeId: WT1,
      entry: {
        prompt: 'resume live',
        lastAssistantMessage: 'done',
        providerSession: { key: 'session_id', id: 'live-session' }
      }
    })
  })

  it('does not commit stale pre-stop evidence when exact-stop changes live status', async () => {
    const store = seedRuntimeCodex()
    onStopExact(() => {
      reportAgent(store, 'tab-1:live', {
        state: 'working',
        prompt: 'still active',
        at: 1500,
        session: 'live-session'
      })
      return verified(['pty-1'])
    })
    reportDone(store, 'stale done')

    await sleepExactly(store, ['pty-1'], 'auto-hibernate-completed-agent')

    expect(store.getState().agentStatusByPaneKey['tab-1:live']).toBeUndefined()
    expect(store.getState().retainedAgentsByPaneKey['tab-1:live']).toBeUndefined()
    expect(store.getState().retentionSuppressedPaneKeys['tab-1:live']).toBe(true)
  })
})
