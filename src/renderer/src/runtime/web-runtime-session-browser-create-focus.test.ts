import {
  createBrowser,
  deferredReply,
  pageReply,
  queuedReplies,
  repliesByMethod,
  rpcOk,
  sessionRequest,
  sessionMocks as mocks,
  snapshotReply,
  useBrowserCreateEnvironment
} from './web-runtime-session-module-mocks-fixture'
import { describe, expect, it, vi } from 'vitest'
import { activateWebRuntimeSessionTab } from './web-runtime-session-tab-lifecycle'
import { peekWebSessionFocusIntent } from './web-session-focus-intent'
import {
  ENVIRONMENT_ID,
  RUNTIME_EXECUTION_HOST_ID,
  WORKTREE_ID,
  makeSnapshot
} from './web-runtime-session-test-harness'
import { stubBrowserCreateRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

const WORKTREE = `id:${WORKTREE_ID}`
const URL = 'https://example.com/'

function focusIntent() {
  return peekWebSessionFocusIntent({ environmentId: ENVIRONMENT_ID }, WORKTREE_ID)
}

function bridge<Call>(call: Call): Call {
  stubBrowserCreateRuntimeEnvironmentBridge(call)
  return call
}

/** Lets a test walk the store through user selections while the create is in flight. */
function recordStoreSelections() {
  let state = mocks.getState()
  let listener: ((next: typeof state, previous: typeof state) => void) | null = null
  mocks.getState.mockImplementation(() => state)
  mocks.subscribe.mockImplementation((nextListener) => {
    listener = nextListener
    return vi.fn()
  })
  return {
    isSubscribed: () => listener !== null,
    visit(...patches: ((current: typeof state) => Record<string, unknown>)[]): void {
      let previous = state
      for (const patch of patches) {
        const next = { ...previous, ...patch(previous) }
        listener!(next, previous)
        previous = next
      }
      state = previous
    }
  }
}

const EDITOR_A_B_A = [
  (state: { unifiedTabsByWorktree: Record<string, unknown[]> }) => ({
    activeFileIdByWorktree: { [WORKTREE_ID]: '/worktree/other.html' },
    unifiedTabsByWorktree: {
      [WORKTREE_ID]: [
        ...state.unifiedTabsByWorktree[WORKTREE_ID],
        { id: 'other-editor-tab', entityId: '/worktree/other.html', contentType: 'editor' }
      ]
    }
  }),
  () => ({ activeFileIdByWorktree: { [WORKTREE_ID]: '/worktree/index.html' } })
]

describe('createWebRuntimeSessionBrowserTab', () => {
  useBrowserCreateEnvironment()

  it('applies an empty host snapshot without retaining delayed browser focus', async () => {
    const snapshot = makeSnapshot()
    const list = deferredReply()
    const runtimeCall = bridge(queuedReplies(pageReply()).mockReturnValueOnce(list.promise))

    const pendingCreate = createBrowser({ url: URL })

    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledTimes(2))
    expect(mocks.subscribe).toHaveBeenCalledOnce()
    expect(focusIntent()).toEqual({
      hostTabId: 'remote-browser-page-1',
      expectedCurrentLocalTabId: 'local-editor-tab'
    })
    list.resolve(rpcOk(snapshot))
    await expect(pendingCreate).resolves.toBe(true)
    await vi.waitFor(() => expect(mocks.applyWebSessionTabsSnapshot).toHaveBeenCalledTimes(1))

    expect(runtimeCall).toHaveBeenNthCalledWith(
      1,
      sessionRequest('browser.tabCreate', {
        worktree: WORKTREE,
        url: URL,
        profileId: undefined,
        // Why: a user-initiated "New Browser Tab" focuses the new tab, which on a
        // headless host marks it active in the session snapshot.
        activate: true,
        // Why: without this the host moved every paired device — and its own UI — onto a tab
        // only this client asked for.
        navigation: 'caller',
        waitForRegistration: false
      })
    )
    expect(runtimeCall).toHaveBeenNthCalledWith(
      2,
      sessionRequest('session.tabs.list', { worktree: WORKTREE })
    )
    expect(mocks.applyWebSessionTabsSnapshot).toHaveBeenCalledWith(
      { state: 'before', activeWorktreeId: WORKTREE_ID },
      snapshot,
      ENVIRONMENT_ID
    )
    expect(mocks.acceptReplayedWebSessionTabsSnapshot).toHaveBeenCalledWith(
      ENVIRONMENT_ID,
      WORKTREE_ID
    )
    expect(mocks.acceptReplayedWebSessionTabsSnapshot.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.applyWebSessionTabsSnapshot.mock.invocationCallOrder[0]!
    )
    expect(focusIntent()).toBeNull()
    // Why: the optimistic tab must be runtime-backed — a local browser tab here would be the
    // confusing split-ownership fallback the paired create path deliberately refuses.
    expect(mocks.createBrowserTab).toHaveBeenCalledWith(
      WORKTREE_ID,
      URL,
      expect.objectContaining({ activate: true, browserRuntimeEnvironmentId: ENVIRONMENT_ID })
    )
  })

  it('does not let a slow browser create replace a newer browser selection', async () => {
    const create = deferredReply()
    mocks.resolveHostSessionTabIdForWebSessionTab.mockReturnValue('newer-host-browser')
    const runtimeCall = bridge(
      repliesByMethod({
        'browser.tabCreate': () => create.promise,
        'session.tabs.activate': () => rpcOk()
      })
    )

    const pendingCreate = createBrowser()
    await vi.waitFor(() =>
      expect(
        runtimeCall.mock.calls.some(([request]) => request.method === 'browser.tabCreate')
      ).toBe(true)
    )
    await activateWebRuntimeSessionTab({ worktreeId: WORKTREE_ID, tabId: 'newer-local-browser' })
    create.resolve(pageReply('created-host-browser'))
    await expect(pendingCreate).resolves.toBe(true)

    expect(focusIntent()).toEqual({ hostTabId: 'newer-host-browser' })
  })

  it('does not focus a slow browser create after an editor A-B-A selection', async () => {
    const create = deferredReply()
    const selections = recordStoreSelections()
    bridge(repliesByMethod({ 'browser.tabCreate': () => create.promise }))

    const pendingCreate = createBrowser()
    await vi.waitFor(() => expect(selections.isSubscribed()).toBe(true))
    selections.visit(...EDITOR_A_B_A)
    create.resolve(pageReply('created-host-browser'))
    await expect(pendingCreate).resolves.toBe(true)

    expect(focusIntent()).toBeNull()
  })

  it.each([
    { label: 'an editor A-B-A selection', visits: EDITOR_A_B_A },
    {
      label: 'leaving and returning to the worktree',
      visits: [
        () => ({ activeWorktreeId: 'repo::/other-worktree' }),
        () => ({ activeWorktreeId: WORKTREE_ID })
      ]
    },
    {
      label: 'leaving and returning to the runtime owner',
      visits: [
        () => ({ activeWorkspaceExecutionHostId: 'local' }),
        () => ({ activeWorkspaceExecutionHostId: RUNTIME_EXECUTION_HOST_ID })
      ]
    }
  ])('does not focus after $label during reconciliation', async ({ visits }) => {
    const list = deferredReply()
    const selections = recordStoreSelections()
    const runtimeCall = bridge(
      queuedReplies(pageReply('created-host-browser')).mockReturnValueOnce(list.promise)
    )

    const pendingCreate = createBrowser()
    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledTimes(2))
    selections.visit(...visits)
    list.resolve(snapshotReply())
    await expect(pendingCreate).resolves.toBe(true)

    expect(focusIntent()).toBeNull()
  })

  it('keeps the requested worktree selected while the browser snapshot catches up', async () => {
    const snapshot = makeSnapshot()
    const setStateResults: unknown[] = []
    let focusState = {
      ...mocks.getState(),
      activeWorktreeId: 'landing',
      activeWorkspaceExecutionHostId: 'local'
    }
    mocks.getState.mockImplementation(() => focusState)
    mocks.setActiveWorktree.mockImplementation((worktreeId, executionHostId) => {
      focusState = {
        ...focusState,
        activeWorktreeId: worktreeId,
        activeWorkspaceExecutionHostId: executionHostId
      }
    })
    let mockState: Record<string, unknown> = { state: 'before-stage', activeWorktreeId: 'landing' }
    mocks.setState.mockImplementation((updater: (state: unknown) => Record<string, unknown>) => {
      const result = updater(mockState)
      setStateResults.push(result)
      if (result && result !== mockState) {
        mockState = { ...mockState, ...result }
      }
    })
    bridge(
      queuedReplies(pageReply()).mockImplementationOnce(async () => {
        mockState = { ...mockState, activeWorktreeId: 'other-worktree' }
        return rpcOk(snapshot)
      })
    )

    await expect(createBrowser({ url: URL })).resolves.toBe(true)

    await vi.waitFor(() => expect(mocks.applyWebSessionTabsSnapshot).toHaveBeenCalledTimes(1))

    expect(mocks.setActiveWorktree).toHaveBeenCalledWith(WORKTREE_ID, RUNTIME_EXECUTION_HOST_ID)
    expect(mocks.applyWebSessionTabsSnapshot).toHaveBeenCalledWith(
      { state: 'before-stage', activeWorktreeId: 'other-worktree' },
      snapshot,
      ENVIRONMENT_ID
    )
    expect(setStateResults.at(-1)).toEqual({ state: 'after' })
  })

  it('does not reselect an already active browser worktree on the same runtime', async () => {
    bridge(queuedReplies(pageReply(), snapshotReply()))

    await expect(createBrowser({ url: URL })).resolves.toBe(true)

    expect(mocks.setActiveWorktree).not.toHaveBeenCalled()
  })

  it('can create a browser tab without selecting the target worktree', async () => {
    mocks.setState.mockImplementation((updater: (state: unknown) => unknown) => {
      updater({ state: 'before-stage', activeWorktreeId: 'main-worktree' })
    })
    bridge(queuedReplies(pageReply(), snapshotReply()))

    await expect(createBrowser({ url: URL, selectWorktree: false })).resolves.toBe(true)

    expect(mocks.setActiveWorktree).not.toHaveBeenCalled()
    expect(mocks.focusBrowserTabInWorktree).not.toHaveBeenCalled()
  })

  it('does not focus a staged browser tab when the user leaves before host create resolves', async () => {
    const state = mocks.getState()
    delete state.activeWorkspaceExecutionHostId
    bridge(
      vi
        .fn()
        .mockImplementationOnce(async () => {
          state.activeWorktreeId = 'other-worktree'
          return pageReply()
        })
        .mockResolvedValueOnce(snapshotReply())
    )

    await expect(createBrowser({ url: URL })).resolves.toBe(true)

    expect(mocks.focusBrowserTabInWorktree).not.toHaveBeenCalled()
    expect(mocks.setActiveWorktree).toHaveBeenCalledWith(WORKTREE_ID, RUNTIME_EXECUTION_HOST_ID)
    await vi.waitFor(() => expect(mocks.setState).toHaveBeenCalledTimes(1))
  })

  it('does not require a staged browser page before the host snapshot catches up', async () => {
    mocks.createBrowserTab.mockReturnValue({ id: 'local-browser-workspace-1' })
    bridge(queuedReplies(pageReply(), snapshotReply()))

    await expect(createBrowser({ url: URL })).resolves.toBe(true)

    await vi.waitFor(() => expect(mocks.applyWebSessionTabsSnapshot).toHaveBeenCalledTimes(1))
    expect(mocks.setRemoteBrowserPageHandle).not.toHaveBeenCalled()
  })
})
