import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTestStore,
  makeTab,
  makeWorktree,
  TEST_REPO
} from '../store/slices/store-test-helpers'
import type { AgentStatusBatchUpdate, AgentStatusUpdate } from '../store/slices/agent-status'
import type { AppState } from '../store/types'
import { makePaneKey } from '../../../shared/stable-pane-id'
import {
  buildStoreState,
  FUTURE_LEAF_ID,
  FUTURE_PANE_KEY,
  futureTab,
  singleLeafLayout,
  statusEvent,
  type AgentStatusSetData,
  type StoreLike
} from './ipc-events-agent-status-store-test-fixtures'
import {
  mountAgentStatusBridge,
  mountIpcEvents
} from './ipc-events-agent-status-window-test-fixtures'

/** A hydrated `tab-future` store whose status writes land in `agentStatusByPaneKey`. */
function createRecordingStatusStore(title: string, overrides: StoreLike = {}) {
  let storeState: StoreLike
  const statuses = (): Record<string, { updatedAt?: number } | undefined> => ({
    ...(storeState.agentStatusByPaneKey as Record<string, { updatedAt?: number }>)
  })
  const write = (update: AgentStatusUpdate): void => {
    storeState.agentStatusByPaneKey = {
      ...statuses(),
      [update.paneKey]: {
        ...update.payload,
        updatedAt: update.timing?.updatedAt,
        providerSession: update.metadata?.providerSession
      }
    }
  }
  const setAgentStatus = vi.fn(
    (
      paneKey: string,
      payload: AgentStatusUpdate['payload'],
      terminalTitle?: string,
      timing?: AgentStatusUpdate['timing'],
      routing?: AgentStatusUpdate['routing'],
      metadata?: AgentStatusUpdate['metadata']
    ) => write({ paneKey, payload, terminalTitle, timing, routing, metadata })
  )
  const setAgentStatuses = vi.fn((updates: readonly AgentStatusBatchUpdate[]) =>
    updates.map((update) => {
      if (update.kind === 'providerSession') {
        const next = statuses()
        delete next[update.paneKey]
        storeState.agentStatusByPaneKey = next
        return true
      }
      if (update.kind === 'programStatus') {
        return true
      }
      const existing = statuses()[update.paneKey]
      const updatedAt = update.timing?.updatedAt
      if (
        existing?.updatedAt !== undefined &&
        updatedAt !== undefined &&
        updatedAt < existing.updatedAt
      ) {
        return false
      }
      write(update)
      return true
    })
  )
  const removeAgentStatus = vi.fn((paneKey: string) => {
    const next = statuses()
    delete next[paneKey]
    storeState.agentStatusByPaneKey = next
  })
  storeState = buildStoreState({
    setAgentStatus,
    setAgentStatuses,
    removeAgentStatus,
    workspaceSessionReady: true,
    tabsByWorktree: futureTab(title),
    terminalLayoutsByTabId: singleLeafLayout('tab-future', FUTURE_LEAF_ID),
    ...overrides
  })
  return { storeState, setAgentStatus, setAgentStatuses, removeAgentStatus }
}

function hydrateFutureTab(storeState: StoreLike): void {
  storeState.tabsByWorktree = futureTab('Future Tab')
  storeState.terminalLayoutsByTabId = singleLeafLayout('tab-future', FUTURE_LEAF_ID)
}

describe('useIpcEvents agent status queue ordering', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // Why: each live status event is its own IPC task, so N events used to pay
  // N full render passes (STA-3328 mechanism 2). The leading event must stay
  // synchronous (zero added latency); followers within the burst window must
  // apply together on one later task, in arrival order.
  it('applies a burst leading-edge first, then coalesces the rest into one deferred batch', async () => {
    vi.useFakeTimers()
    const recordAgentProviderSession = vi.fn()
    const { storeState, setAgentStatus, setAgentStatuses } = createRecordingStatusStore(
      'Future Tab',
      { recordAgentProviderSession }
    )
    const bridge = await mountAgentStatusBridge(storeState)

    bridge.emit(statusEvent(1_700_000_000_000, { prompt: 'first' }))
    expect(setAgentStatus).toHaveBeenCalledTimes(1)
    expect(setAgentStatuses).not.toHaveBeenCalled()

    bridge.emit(statusEvent(1_700_000_000_001, { prompt: 'second' }))
    bridge.emit(statusEvent(1_700_000_000_002, { prompt: 'third' }))
    bridge.emit(
      statusEvent(1_700_000_000_003, {
        prompt: 'provider identity',
        agentType: 'pi',
        providerSession: { key: 'session_id', id: 'pi-session' },
        providerSessionOnly: true
      })
    )
    expect(setAgentStatus).toHaveBeenCalledTimes(1)
    expect(setAgentStatuses).not.toHaveBeenCalled()

    vi.advanceTimersByTime(40)
    expect(setAgentStatus).toHaveBeenCalledTimes(1)
    expect(setAgentStatuses).toHaveBeenCalledTimes(1)
    expect(setAgentStatuses.mock.calls[0][0]).toEqual([
      expect.objectContaining({
        paneKey: FUTURE_PANE_KEY,
        payload: expect.objectContaining({ prompt: 'second' })
      }),
      expect.objectContaining({
        paneKey: FUTURE_PANE_KEY,
        payload: expect.objectContaining({ prompt: 'third' })
      }),
      expect.objectContaining({
        kind: 'providerSession',
        paneKey: FUTURE_PANE_KEY,
        agent: 'pi',
        providerSession: { key: 'session_id', id: 'pi-session' }
      })
    ])
    expect(recordAgentProviderSession).not.toHaveBeenCalled()
  })

  it('keeps a live event enqueued by a synchronous batch subscriber for the next flush', async () => {
    vi.useFakeTimers()
    let reentered = false
    let bridge: Awaited<ReturnType<typeof mountAgentStatusBridge>> | undefined
    const setAgentStatuses = vi.fn((updates: readonly AgentStatusUpdate[]) => {
      if (!reentered) {
        reentered = true
        bridge?.emit(statusEvent(1_700_000_000_002, { prompt: 'reentered' }))
      }
      return updates.map(() => true)
    })
    const { storeState } = createRecordingStatusStore('Future Tab', { setAgentStatuses })
    bridge = await mountAgentStatusBridge(storeState)

    bridge.emit(statusEvent(1_700_000_000_000, { prompt: 'leading' }))
    bridge.emit(statusEvent(1_700_000_000_001, { prompt: 'queued' }))

    vi.advanceTimersByTime(40)
    expect(setAgentStatuses).toHaveBeenCalledTimes(1)
    expect(setAgentStatuses.mock.calls[0][0][0].payload.prompt).toBe('queued')

    vi.advanceTimersByTime(40)
    expect(setAgentStatuses).toHaveBeenCalledTimes(2)
    expect(setAgentStatuses.mock.calls[1][0][0].payload.prompt).toBe('reentered')
  })

  it('projects synthetic pane titles across ordered same-pane batch updates', async () => {
    vi.useFakeTimers()
    const updateTabTitle = vi.fn()
    const { storeState, setAgentStatus, setAgentStatuses } = createRecordingStatusStore('Codex', {
      updateTabTitle
    })
    const updateTabTitles = vi.mocked(storeState.updateTabTitles as AppState['updateTabTitles'])
    const bridge = await mountAgentStatusBridge(storeState)
    const emit = (receivedAt: number, state: AgentStatusSetData['state']): void =>
      bridge.emit(statusEvent(receivedAt, { state, prompt: state, agentType: 'pi' }))

    emit(1_700_000_000_000, 'working')
    emit(1_700_000_000_001, 'waiting')
    emit(1_700_000_000_002, 'waiting')
    emit(1_700_000_000_003, 'done')
    emit(1_700_000_000_002, 'waiting')
    vi.advanceTimersByTime(40)

    const piUpdate = (state: string, terminalTitle: string): unknown =>
      expect.objectContaining({
        payload: expect.objectContaining({ agentType: 'pi', state }),
        terminalTitle
      })
    expect(setAgentStatus).toHaveBeenCalledTimes(1)
    expect(setAgentStatuses).toHaveBeenCalledTimes(1)
    expect(setAgentStatuses.mock.calls[0][0]).toEqual([
      piUpdate('waiting', 'Pi - action required'),
      piUpdate('waiting', 'Pi - action required'),
      piUpdate('done', 'Pi ready')
    ])
    expect(setAgentStatuses.mock.results[0].value).toEqual([true, true, true])
    expect(updateTabTitle).toHaveBeenCalledOnce()
    expect(updateTabTitle).toHaveBeenCalledWith('tab-future', 'Pi ready')
    expect(updateTabTitles).toHaveBeenCalledTimes(1)
    expect(bridge.observeCompletion).toHaveBeenCalledTimes(4)
  })

  it('projects ordered tab titles across panes in an inactive split snapshot', async () => {
    const tabId = 'tab-inactive-split'
    const worktreeId = 'wt-inactive-split'
    const waitingPaneKey = makePaneKey(tabId, '00000000-0000-4000-8000-000000000001')
    const donePaneKey = makePaneKey(tabId, '00000000-0000-4000-8000-000000000002')
    const getSnapshot = vi.fn().mockResolvedValue([
      statusEvent(1_700_000_000_000, {
        paneKey: waitingPaneKey,
        worktreeId,
        state: 'waiting',
        prompt: 'waiting turn',
        agentType: 'pi'
      }),
      statusEvent(1_700_000_000_001, {
        paneKey: donePaneKey,
        worktreeId,
        state: 'done',
        prompt: 'completed turn',
        agentType: 'pi'
      })
    ])
    const store = createTestStore()
    store.setState({
      workspaceSessionReady: true,
      repos: [TEST_REPO],
      worktreesByRepo: {
        [TEST_REPO.id]: [makeWorktree({ id: worktreeId, repoId: TEST_REPO.id })]
      },
      tabsByWorktree: {
        [worktreeId]: [makeTab({ id: tabId, worktreeId, title: 'My Project' })]
      },
      terminalLayoutsByTabId: {
        [tabId]: { root: null, activeLeafId: null, expandedLeafId: null, ptyIdsByLeafId: {} }
      },
      activeWorktreeId: null,
      settings: { ...store.getState().settings, terminalFontSize: 13 }
    } as Partial<AppState>)

    await mountIpcEvents(store, { getSnapshot })

    await vi.waitFor(() => {
      expect(store.getState().agentStatusByPaneKey[waitingPaneKey]?.state).toBe('waiting')
      expect(store.getState().agentStatusByPaneKey[donePaneKey]?.state).toBe('done')
      expect(store.getState().tabsByWorktree[worktreeId]?.[0]?.title).toBe('Pi ready')
    })
  })

  it('preserves queued set-clear order for working removal and done retention', async () => {
    vi.useFakeTimers()
    const { storeState, setAgentStatus, setAgentStatuses, removeAgentStatus } =
      createRecordingStatusStore('Future Tab')
    const bridge = await mountAgentStatusBridge(storeState)
    const emit = (
      receivedAt: number,
      prompt: string,
      state: AgentStatusSetData['state'] = 'working'
    ): void => bridge.emit(statusEvent(receivedAt, { state, prompt }))

    emit(1_700_000_000_000, 'leading')
    emit(1_700_000_000_001, 'queued')
    expect(setAgentStatus).toHaveBeenCalledTimes(1)

    bridge.clear({ paneKey: FUTURE_PANE_KEY })
    expect(removeAgentStatus).toHaveBeenCalledWith(FUTURE_PANE_KEY)
    expect(storeState.agentStatusByPaneKey).toEqual({})

    vi.advanceTimersByTime(40)
    expect(setAgentStatus).toHaveBeenCalledTimes(1)
    expect(setAgentStatuses).toHaveBeenCalledTimes(1)
    expect(storeState.agentStatusByPaneKey).toEqual({})

    emit(1_700_000_000_002, 'task')
    emit(1_700_000_000_003, 'task', 'done')
    expect(setAgentStatus).toHaveBeenCalledTimes(2)

    bridge.clear({ paneKey: FUTURE_PANE_KEY })

    expect(setAgentStatus).toHaveBeenCalledTimes(2)
    expect(setAgentStatuses).toHaveBeenCalledTimes(2)
    expect(setAgentStatuses.mock.calls[1][0][0]).toEqual(
      expect.objectContaining({ payload: expect.objectContaining({ state: 'done' }) })
    )
    expect(removeAgentStatus).toHaveBeenCalledTimes(1)
    expect(storeState.agentStatusByPaneKey).toEqual({
      [FUTURE_PANE_KEY]: expect.objectContaining({ state: 'done' })
    })
    vi.advanceTimersByTime(40)
    expect(setAgentStatus).toHaveBeenCalledTimes(2)
    expect(setAgentStatuses).toHaveBeenCalledTimes(2)
  })

  // Repro for crash 9fc89529 (RangeError: Maximum call stack size exceeded):
  // the store subscriber retries pending statuses synchronously on hydration.
  // flush -> applyAgentStatus -> store.setAgentStatus notifies subscribers
  // synchronously (like Zustand) -> subscriber -> flush again while the same
  // event is still queued -> infinite recursion. Model setAgentStatus with a
  // real synchronous notify so the re-entrancy is exercised end to end.
  it('does not recurse when flushing a pending status re-enters via the store subscriber', async () => {
    let bridge: Awaited<ReturnType<typeof mountAgentStatusBridge>> | undefined
    let setAgentStatusCalls = 0
    const storeState: StoreLike = buildStoreState({
      // Why: mirror Zustand — a state mutation notifies subscribers synchronously.
      setAgentStatus: (paneKey: string, entry: unknown) => {
        setAgentStatusCalls += 1
        storeState.agentStatusByPaneKey = {
          ...(storeState.agentStatusByPaneKey as Record<string, unknown>),
          [paneKey]: entry
        }
        bridge?.publish(storeState)
      },
      workspaceSessionReady: true,
      settings: { terminalFontSize: 13, notifications: { enabled: false } }
    })
    bridge = await mountAgentStatusBridge(storeState)

    // Event lands before the tab exists -> buffered as a pending retry.
    bridge.emit(statusEvent(1_700_000_000_100))
    expect(setAgentStatusCalls).toBe(0)

    // Tab hydrates; the next store update flushes the pending event. Without the
    // re-entrancy guard this overflows the stack instead of applying once.
    const beforeHydration = { ...storeState }
    hydrateFutureTab(storeState)

    expect(() => bridge?.publish(beforeHydration)).not.toThrow()
    // Applied exactly once — the re-entrant flush is a no-op, not a loop.
    expect(setAgentStatusCalls).toBe(1)
  })

  // Why: the pending queue is spliced before the fold, so a throwing fold would drop every
  // buffered event permanently. Before batching the queue was only replaced after the loop,
  // so a throw left it intact — keep that.
  it('keeps pending statuses queued when the retry fold throws', async () => {
    vi.useFakeTimers()
    let shouldThrow = true
    const setAgentStatuses = vi.fn((updates: readonly AgentStatusUpdate[]) => {
      if (shouldThrow) {
        shouldThrow = false
        throw new Error('fold blew up')
      }
      return updates.map(() => true)
    })
    const storeState: StoreLike = buildStoreState({
      setAgentStatus: vi.fn(),
      setAgentStatuses,
      workspaceSessionReady: true,
      settings: { terminalFontSize: 13, notifications: { enabled: false } }
    })
    const bridge = await mountAgentStatusBridge(storeState)

    bridge.emit(statusEvent(1_700_000_000_100, { prompt: 'buffered' }))

    // The timer-owned retry throws after clearing its handle.
    expect(() => vi.advanceTimersByTime(100)).toThrow('fold blew up')

    // Hydrate without publishing so only the re-armed timer can recover the event.
    hydrateFutureTab(storeState)

    vi.advanceTimersByTime(100)
    const replayedAfterThrow = setAgentStatuses.mock.calls
      .slice(1)
      .flatMap((call) => call[0].map((update) => update.payload.prompt))
    expect(replayedAfterThrow).toContain('buffered')
  })
})
