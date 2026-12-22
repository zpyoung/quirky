import {
  advertiseCapabilities,
  calledMethods,
  closedReply,
  createBrowser,
  pageReply,
  queuedReplies,
  repliesByMethod,
  sessionMocks as mocks,
  snapshotReply,
  useBrowserCreateEnvironment,
  type RuntimeCallMock,
  type RuntimeRequest
} from './web-runtime-session-module-mocks-fixture'
import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { discardStagedWebRuntimeBrowserTab } from './web-runtime-browser-tab-staging'
import type * as BrowserMaterializationModule from './web-runtime-browser-materialization'
import {
  ENVIRONMENT_ID,
  WORKTREE_ID,
  stagedBrowserTabMocks,
  stagedBrowserWorkspaces
} from './web-runtime-session-test-harness'
import { stubBrowserCreateRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

/** The strip's cleanup close, as the store leaves things: workspace, pages and handles all gone. */
function closeStagedWorkspace(workspaceId: string): void {
  const state = mocks.getState()
  for (const page of state.browserPagesByWorkspace[workspaceId] ?? []) {
    delete state.remoteBrowserPageHandlesByPageId[page.id]
  }
  delete state.browserPagesByWorkspace[workspaceId]
  for (const worktreeId of Object.keys(state.browserTabsByWorktree)) {
    state.browserTabsByWorktree[worktreeId] = state.browserTabsByWorktree[worktreeId].filter(
      (workspace: { id: string }) => workspace.id !== workspaceId
    )
  }
}

/** Browser rows this client did not stage, as a host snapshot writes them. */
function addHostRows(workspaceId: string, pageId: string, remotePageId: string): void {
  const state = mocks.getState()
  state.browserPagesByWorkspace[workspaceId] = [
    { id: pageId, workspaceId, url: 'https://example.com/' }
  ]
  state.browserTabsByWorktree[WORKTREE_ID] = [
    ...(state.browserTabsByWorktree[WORKTREE_ID] ?? []),
    { id: workspaceId, worktreeId: WORKTREE_ID, activePageId: pageId, pageIds: [pageId] }
  ]
  state.remoteBrowserPageHandlesByPageId[pageId] = {
    environmentId: ENVIRONMENT_ID,
    remotePageId
  }
}

/** A snapshot taking the staged rows over in place: the flag goes, the workspace row stays. */
function adoptStagedRows(remotePageId?: string): string {
  const state = mocks.getState()
  const pageId = Object.keys(state.remoteBrowserPageHandlesByPageId)[0]!
  state.remoteBrowserPageHandlesByPageId[pageId] = {
    environmentId: ENVIRONMENT_ID,
    remotePageId: remotePageId ?? pageId
  }
  return pageId
}

function closedHostPages(runtimeCall: RuntimeCallMock): string[] {
  return runtimeCall.mock.calls
    .filter(([request]) => request.method === 'browser.tabClose')
    .map(([request]) => request.params.page ?? '')
}

function bridge<Call>(call: Call): Call {
  stubBrowserCreateRuntimeEnvironmentBridge(call)
  return call
}

const neverAnswers = (_request: RuntimeRequest): Promise<unknown> => new Promise(() => {})

/** Runs `onCreate` inside the create RPC, then answers it with a host-minted id. */
function hostMintsPageId(onCreate: () => void): RuntimeCallMock {
  return bridge(
    queuedReplies()
      .mockImplementationOnce(() => {
        onCreate()
        return Promise.resolve(pageReply('host-minted-page'))
      })
      .mockResolvedValueOnce(snapshotReply())
  )
}

describe('createWebRuntimeSessionBrowserTab optimistic staging', () => {
  useBrowserCreateEnvironment()

  it('shows the tab before the create RPC answers', async () => {
    // Never resolves: everything asserted below has to be true off the click alone.
    const runtimeCall = bridge(vi.fn(neverAnswers))

    void createBrowser({ url: 'https://example.com/' })

    expect(stagedBrowserWorkspaces(mocks)).toEqual([
      { workspaceId: 'staged-workspace-1', pageId: expect.any(String), staged: true }
    ])
    // Why waitFor: the create consults the main process for its placement first, so the RPC lands a
    // few microtasks after the click that already staged the tab above.
    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledOnce())
  })

  it('stages under the very page id it asks the host to mint', async () => {
    advertiseCapabilities([
      BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
      BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
    ])
    const runtimeCall = bridge(vi.fn(neverAnswers))

    void createBrowser()
    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledOnce())

    // Sharing the id is what lets the snapshot adopt these rows instead of adding a second tab.
    const requestedPageId = runtimeCall.mock.calls[0]?.[0].params.page
    expect(requestedPageId).toMatch(/^[0-9a-f-]{36}$/)
    expect(stagedBrowserWorkspaces(mocks)[0]?.pageId).toBe(requestedPageId)
    expect(mocks.setRemoteBrowserPageHandle).toHaveBeenCalledWith(requestedPageId, {
      environmentId: ENVIRONMENT_ID,
      remotePageId: requestedPageId,
      staged: true
    })
  })

  it('repoints the staged tab when the host mints its own page id', async () => {
    bridge(queuedReplies(pageReply('host-minted-page'), snapshotReply()))

    await expect(createBrowser()).resolves.toBe(true)

    const stagedPageId = stagedBrowserWorkspaces(mocks)[0]?.pageId
    expect(mocks.setRemoteBrowserPageHandle).toHaveBeenLastCalledWith(stagedPageId, {
      environmentId: ENVIRONMENT_ID,
      remotePageId: 'host-minted-page',
      staged: true
    })
    expect(stagedBrowserTabMocks.closeBrowserTab).not.toHaveBeenCalled()
  })

  it('drops the staged tab when a snapshot already mirrored the host page', async () => {
    // A subscription snapshot beat the create response and mirrored the host page under its own
    // ids; keeping the staged tab too would leave two tabs for one page.
    hostMintsPageId(() => addHostRows('mirrored-workspace', 'mirrored-page', 'host-minted-page'))

    await expect(createBrowser()).resolves.toBe(true)

    expect(stagedBrowserWorkspaces(mocks)).toEqual([
      { workspaceId: 'mirrored-workspace', pageId: 'mirrored-page', staged: false }
    ])
  })

  it('unwinds a staged tab without offering it to the reopen stack', async () => {
    bridge(vi.fn().mockRejectedValue(new Error('offline')))

    await expect(createBrowser()).rejects.toThrow(
      'did not confirm whether the browser tab was created'
    )

    expect(stagedBrowserTabMocks.closeBrowserTab).toHaveBeenCalledWith('staged-workspace-1', {
      reason: 'cleanup'
    })
    // Why: the create path owns retiring the host page, so the local unwind must not fire a
    // second browser.tabClose through the handle.
    expect(
      stagedBrowserTabMocks.removeRemoteBrowserPageHandle.mock.invocationCallOrder[0]
    ).toBeLessThan(stagedBrowserTabMocks.closeBrowserTab.mock.invocationCallOrder[0]!)
    expect(stagedBrowserWorkspaces(mocks)).toEqual([])
  })

  // Why: re-staging a page the snapshot already published would hide it from persistence and
  // suppress its stream, for a tab the user can see and is already using.
  it('leaves a page the snapshot adopted mid-flight alone', async () => {
    hostMintsPageId(() => adoptStagedRows('host-minted-page'))

    await expect(createBrowser()).resolves.toBe(true)

    expect(stagedBrowserWorkspaces(mocks)).toEqual([
      { workspaceId: 'staged-workspace-1', pageId: expect.any(String), staged: false }
    ])
    expect(mocks.setRemoteBrowserPageHandle).toHaveBeenCalledTimes(1)
    expect(stagedBrowserTabMocks.closeBrowserTab).not.toHaveBeenCalled()
  })

  // Why: the strip's X on a staged tab can only unwind local rows — the host page did not exist
  // when the user clicked. Without this the create finishes into a snapshot that re-adds the tab
  // the user just closed, and the host keeps a page nobody can see.
  it('retires the host page when the staged tab is closed before the create answers', async () => {
    mocks.hasMaterializedWebRuntimeBrowserPage.mockReturnValue(false)
    const runtimeCall = bridge(
      repliesByMethod({
        'browser.tabCreate': () => {
          closeStagedWorkspace('staged-workspace-1')
          return pageReply('host-page-1')
        },
        'browser.tabClose': closedReply
      })
    )

    await expect(createBrowser()).resolves.toBe(false)

    // Why: the sequence is the assertion. Left to run on, the create waits out the materialization
    // timeout and refreshes the snapshot first — and that refresh, taken while the host page is
    // still open, is what re-adds the tab the user just closed under a fresh workspace id.
    expect(calledMethods(runtimeCall)).toEqual([
      'browser.tabCreate',
      'browser.tabClose',
      'session.tabs.list'
    ])
    expect(closedHostPages(runtimeCall)).toEqual(['host-page-1'])
    expect(stagedBrowserWorkspaces(mocks)).toEqual([])
    // Why: the cancelling close already dropped the handle, so the unwind must not fire a second
    // teardown for rows that are gone.
    expect(stagedBrowserTabMocks.closeBrowserTab).not.toHaveBeenCalled()
  })

  // Why: materialization asks whether *some* workspace in the worktree carries the page, not whether
  // the staged one does. A host that mirrors the page under its own workspace id answers yes for a
  // tab the user already X-ed, so a single pre-wait liveness check lets the create report success and
  // walk past the cleanup that owes the host a tabClose.
  it('cancels when the close lands while the host mirrors the page under its own workspace', async () => {
    const { hasMaterializedWebRuntimeBrowserPage: realPredicate } = await vi.importActual<
      typeof BrowserMaterializationModule
    >('./web-runtime-browser-materialization')
    mocks.hasMaterializedWebRuntimeBrowserPage.mockImplementation(realPredicate)
    const state = mocks.getState()
    let cancelled = false
    const runtimeCall = bridge(
      repliesByMethod({
        'browser.tabCreate': () => pageReply('host-page-1'),
        'browser.tabClose': () => {
          closeStagedWorkspace('host-workspace-9')
          state.unifiedTabsByWorktree[WORKTREE_ID] = state.unifiedTabsByWorktree[
            WORKTREE_ID
          ].filter((tab: { entityId: string }) => tab.entityId !== 'host-workspace-9')
          return closedReply()
        },
        // The X lands after the pre-wait check has already passed, and the host's own snapshot row
        // arrives in the same window — exactly the state the materialization wait sits in.
        'session.tabs.list': () => {
          if (!cancelled) {
            cancelled = true
            closeStagedWorkspace('staged-workspace-1')
            addHostRows('host-workspace-9', 'host-page-1', 'host-page-1')
            state.unifiedTabsByWorktree[WORKTREE_ID] = [
              ...state.unifiedTabsByWorktree[WORKTREE_ID],
              { id: 'host-workspace-9-tab', entityId: 'host-workspace-9', contentType: 'browser' }
            ]
          }
          return snapshotReply()
        }
      })
    )

    await expect(createBrowser()).resolves.toBe(false)

    expect(calledMethods(runtimeCall)).toEqual([
      'browser.tabCreate',
      'session.tabs.list',
      'browser.tabClose',
      'session.tabs.list'
    ])
    expect(closedHostPages(runtimeCall)).toEqual(['host-page-1'])
    expect(stagedBrowserWorkspaces(mocks)).toEqual([])
  })

  // Why: with a known-id host nothing rehomes, so `staged` still points at rows a snapshot may
  // have adopted by the time a later failure unwinds. Those rows are the host's now, and the
  // unwind must not take a tab the user is looking at down with it.
  it('leaves rows a snapshot already adopted alone when the unwind runs', () => {
    addHostRows('adopted-workspace', 'adopted-page', 'adopted-page')

    discardStagedWebRuntimeBrowserTab({
      workspaceId: 'adopted-workspace',
      pageId: 'adopted-page',
      clientHosted: false
    })

    expect(stagedBrowserTabMocks.closeBrowserTab).not.toHaveBeenCalled()
    expect(stagedBrowserWorkspaces(mocks)).toEqual([
      { workspaceId: 'adopted-workspace', pageId: 'adopted-page', staged: false }
    ])
  })

  // Why: adoption and cancellation both clear the staged flag, so the flag cannot tell them apart.
  // Reading adoption as a cancel would close the tab the user is already looking at.
  it('does not read a snapshot adopting the staged rows mid-create as a cancel', async () => {
    // The host's snapshot lands first and takes the staged rows over in place.
    const runtimeCall = bridge(
      repliesByMethod({ 'browser.tabCreate': () => pageReply(adoptStagedRows()) })
    )

    await expect(createBrowser()).resolves.toBe(true)

    expect(closedHostPages(runtimeCall)).toEqual([])
    expect(stagedBrowserWorkspaces(mocks)).toEqual([
      { workspaceId: 'staged-workspace-1', pageId: expect.any(String), staged: false }
    ])
  })

  // Why: without browser.tab-create-known-id.v1 every create rehomes onto a host-minted id, and
  // that is the path where a mixed-up mapping would silently rekey one click's tab onto another's.
  it('keeps three rapid creates distinct when the host mints every page id', async () => {
    let hostPageCounter = 0
    bridge(
      repliesByMethod({
        'browser.tabCreate': () => pageReply(`host-page-${(hostPageCounter += 1)}`)
      })
    )

    const creates = [1, 2, 3].map(() => createBrowser())
    await expect(Promise.all(creates)).resolves.toEqual([true, true, true])

    const workspaces = stagedBrowserWorkspaces(mocks)
    expect(workspaces.map((entry) => entry.workspaceId)).toEqual([
      'staged-workspace-1',
      'staged-workspace-2',
      'staged-workspace-3'
    ])
    const state = mocks.getState()
    const rehomedTo = workspaces.map(
      (entry) => state.remoteBrowserPageHandlesByPageId[entry.pageId]?.remotePageId
    )
    expect(new Set(rehomedTo)).toEqual(new Set(['host-page-1', 'host-page-2', 'host-page-3']))
    expect(stagedBrowserTabMocks.closeBrowserTab).not.toHaveBeenCalled()
  })

  it('keeps three rapid creates as three distinct staged tabs', async () => {
    advertiseCapabilities([
      BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
      BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
    ])
    bridge(repliesByMethod({ 'browser.tabCreate': (request) => pageReply(request.params.page) }))

    const creates = [1, 2, 3].map(() => createBrowser())
    await expect(Promise.all(creates)).resolves.toEqual([true, true, true])

    const workspaces = stagedBrowserWorkspaces(mocks)
    expect(workspaces.map((entry) => entry.workspaceId)).toEqual([
      'staged-workspace-1',
      'staged-workspace-2',
      'staged-workspace-3'
    ])
    expect(new Set(workspaces.map((entry) => entry.pageId)).size).toBe(3)
    expect(stagedBrowserTabMocks.closeBrowserTab).not.toHaveBeenCalled()
  })
})
