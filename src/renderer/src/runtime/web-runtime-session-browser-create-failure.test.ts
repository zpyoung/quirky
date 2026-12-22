import {
  advertiseCapabilities,
  calledMethods,
  closedReply,
  createBrowser,
  deferredReply,
  pageReply,
  queuedReplies,
  repliesByMethod,
  rpcError,
  sessionRequest,
  sessionMocks as mocks,
  snapshotReply,
  useBrowserCreateEnvironment
} from './web-runtime-session-module-mocks-fixture'
import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { isWebSessionBrowserPlacementGroupReserved } from './web-session-browser-placement'
import { peekWebSessionFocusIntent } from './web-session-focus-intent'
import {
  ENVIRONMENT_ID,
  SECOND_ENVIRONMENT_ID,
  WORKTREE_ID,
  stagedBrowserWorkspaces
} from './web-runtime-session-test-harness'
import { stubBrowserCreateRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

const GROUP = 'client-preview-group'
const WORKTREE = `id:${WORKTREE_ID}`

function isGroupReserved(): boolean {
  return isWebSessionBrowserPlacementGroupReserved({ worktreeId: WORKTREE_ID, groupId: GROUP })
}

function bridge<Call>(call: Call): Call {
  stubBrowserCreateRuntimeEnvironmentBridge(call)
  return call
}

describe('createWebRuntimeSessionBrowserTab', () => {
  useBrowserCreateEnvironment()

  it('does not create a browser on the default server when the source has no owner', async () => {
    const runtimeCall = bridge(vi.fn())

    await expect(createBrowser({ environmentId: null })).resolves.toBe(false)
    expect(runtimeCall).not.toHaveBeenCalled()
    expect(mocks.createBrowserTab).not.toHaveBeenCalled()
  })

  it('rejects before RPC when the selected runtime does not advertise screencast', async () => {
    advertiseCapabilities([])
    const runtimeCall = bridge(vi.fn())

    await expect(createBrowser()).rejects.toThrow('does not support browser streaming')

    expect(runtimeCall).not.toHaveBeenCalled()
    expect(mocks.createBrowserTab).not.toHaveBeenCalled()
  })

  it.each([
    'remote_runtime_unavailable',
    'runtime_timeout',
    'invalid_runtime_response',
    'runtime_error'
  ])('reports a browser-create %s as ambiguous without retrying', async (code) => {
    const runtimeCall = bridge(vi.fn().mockResolvedValue(rpcError(code, 'response lost')))

    await expect(createBrowser({ url: 'https://example.com/' })).rejects.toThrow(
      'did not confirm whether the browser tab was created'
    )

    expect(runtimeCall).toHaveBeenCalledOnce()
    // The optimistic tab is staged on click, so an ambiguous failure has to unwind it.
    expect(mocks.createBrowserTab).toHaveBeenCalledOnce()
    expect(stagedBrowserWorkspaces(mocks)).toEqual([])
  })

  it('cleans up a known page identity when the create acknowledgement is lost', async () => {
    advertiseCapabilities([
      BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
      BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
    ])
    const runtimeCall = bridge(
      queuedReplies(
        rpcError('runtime_timeout', 'response lost'),
        rpcError('browser_tab_not_found', 'page was not created')
      )
    )

    await expect(
      createBrowser({ url: 'https://example.com/', waitForRegistration: true })
    ).resolves.toBe(false)

    const createPage = runtimeCall.mock.calls[0]?.[0].params.page
    expect(createPage).toMatch(/^[0-9a-f-]{36}$/)
    expect(runtimeCall).toHaveBeenNthCalledWith(
      2,
      sessionRequest('browser.tabClose', { worktree: WORKTREE, page: createPage })
    )
  })

  it('materializes an owner-pinned tab without waiting for its navigation', async () => {
    advertiseCapabilities([
      BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
      BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
    ])
    const navigation = deferredReply()
    const runtimeCall = bridge(
      repliesByMethod({
        'browser.tabCreate': (request) => pageReply(request.params.page),
        'browser.goto': () => navigation.promise
      })
    )

    await expect(
      createBrowser({ url: 'https://example.com/slow', waitForRegistration: true })
    ).resolves.toBe(true)

    expect(calledMethods(runtimeCall)).toEqual([
      'browser.tabCreate',
      'browser.goto',
      'session.tabs.list'
    ])
    expect(runtimeCall.mock.calls[0]?.[0].params).toMatchObject({
      url: undefined,
      waitForRegistration: true
    })
    expect(runtimeCall.mock.calls[1]?.[0].params).toMatchObject({
      page: runtimeCall.mock.calls[0]?.[0].params.page,
      url: 'https://example.com/slow'
    })
    navigation.resolve({ id: 'goto', ok: true, result: { url: 'https://example.com/slow' } })
  })

  it.each(['browser_error', 'invalid_argument', 'method_not_found'])(
    'reports a definitive browser-create %s as a soft failure',
    async (code) => {
      const runtimeCall = bridge(
        vi.fn().mockResolvedValue(rpcError(code, 'host rejected before creation'))
      )

      await expect(createBrowser({ url: 'https://example.com/' })).resolves.toBe(false)

      expect(runtimeCall).toHaveBeenCalledOnce()
      expect(stagedBrowserWorkspaces(mocks)).toEqual([])
    }
  )

  it('accepts subscription materialization when the eager reconciliation fails', async () => {
    const runtimeCall = bridge(
      queuedReplies(pageReply(), rpcError('remote_runtime_timeout', 'session tabs timed out'))
    )

    await expect(createBrowser()).resolves.toBe(true)

    expect(mocks.hasMaterializedWebRuntimeBrowserPage).toHaveBeenCalledWith(
      expect.anything(),
      ENVIRONMENT_ID,
      WORKTREE_ID,
      'remote-browser-page-1',
      undefined
    )
    expect(runtimeCall).toHaveBeenCalledTimes(2)
  })

  it('waits for an acknowledged server page to reach the renderer store', async () => {
    let currentState = { ...mocks.getState(), materialized: false }
    let publishStoreState: ((state: typeof currentState) => void) | undefined
    const unsubscribe = vi.fn()
    mocks.getState.mockImplementation(() => currentState)
    mocks.subscribe.mockImplementation((listener: (state: typeof currentState) => void) => {
      publishStoreState = listener
      return unsubscribe
    })
    mocks.hasMaterializedWebRuntimeBrowserPage.mockImplementation(
      (state: typeof currentState) => state.materialized
    )
    const runtimeCall = bridge(queuedReplies(pageReply(), snapshotReply()))

    const creation = createBrowser({ focusOnCreate: false })
    await vi.waitFor(() => expect(publishStoreState).toBeTypeOf('function'))
    currentState = { ...currentState, materialized: true }
    publishStoreState?.(currentState)

    await expect(creation).resolves.toBe(true)
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(calledMethods(runtimeCall)).toEqual(['browser.tabCreate', 'session.tabs.list'])
  })

  it('reports ambiguous failure when exact host cleanup is not confirmed', async () => {
    mocks.hasMaterializedWebRuntimeBrowserPage.mockReturnValue(false)
    bridge(
      queuedReplies(
        pageReply(),
        rpcError('remote_runtime_timeout', 'session tabs timed out'),
        rpcError('remote_runtime_timeout', 'close timed out')
      )
    )

    await expect(
      createBrowser({ clientTargetGroupId: GROUP, clientTargetGroupCreated: true })
    ).rejects.toThrow('could not recover the failed browser creation')

    expect(stagedBrowserWorkspaces(mocks)).toEqual([])
    expect(mocks.closeEmptyGroup).toHaveBeenCalledWith(WORKTREE_ID, GROUP)
  })

  it('cleans up when applying the host snapshot fails before materialization', async () => {
    mocks.hasMaterializedWebRuntimeBrowserPage.mockReturnValue(false)
    mocks.applyWebSessionTabsSnapshot.mockImplementationOnce(() => {
      throw new Error('store reconcile failed')
    })
    const runtimeCall = bridge(
      queuedReplies(pageReply(), snapshotReply(), closedReply(), snapshotReply())
    )

    await expect(createBrowser()).resolves.toBe(false)

    expect(calledMethods(runtimeCall)).toEqual([
      'browser.tabCreate',
      'session.tabs.list',
      'browser.tabClose',
      'session.tabs.list'
    ])
  })

  it('keeps client presentation fields out of the RPC shape', async () => {
    const runtimeCall = bridge(queuedReplies(pageReply(), snapshotReply()))

    await expect(
      createBrowser({
        url: 'https://example.com/?q=private',
        selectWorktree: false,
        stagedTitle: 'Search Google',
        stagedFocusAddressBar: false
      })
    ).resolves.toBe(true)

    // The staged fields dress the optimistic tab; they must never reach the host.
    expect(mocks.createBrowserTab).toHaveBeenCalledWith(
      WORKTREE_ID,
      'https://example.com/?q=private',
      expect.objectContaining({ title: 'Search Google', focusAddressBar: false })
    )
    expect(runtimeCall.mock.calls[0][0].params).not.toHaveProperty('stagedTitle')
    expect(runtimeCall.mock.calls[0][0].params).not.toHaveProperty('stagedFocusAddressBar')
  })

  it('can log remote browser failure without retaining downstream details', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    bridge(vi.fn().mockRejectedValue(new Error('failed https://example.com/?q=private')))

    await expect(
      createBrowser({
        url: 'https://example.com/?q=private',
        failureLogMode: 'operation-only'
      })
    ).rejects.toThrow('did not confirm whether the browser tab was created')

    expect(consoleWarn).toHaveBeenCalledWith(
      '[web-runtime-session] failed to open browser tab at create (unknown)'
    )
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('private')
  })
})

describe('createWebRuntimeSessionBrowserTab split placement', () => {
  useBrowserCreateEnvironment()

  const unfocused = (environmentId: string, clientTargetGroupCreated: boolean) =>
    createBrowser({
      environmentId,
      clientTargetGroupId: GROUP,
      clientTargetGroupCreated,
      focusOnCreate: false
    })

  function advertiseBothEnvironments(): void {
    advertiseCapabilities(
      [BROWSER_SCREENCAST_RUNTIME_CAPABILITY],
      ENVIRONMENT_ID,
      SECOND_ENVIRONMENT_ID
    )
  }

  /** Numbers pages by create order; only the second one ever reaches the renderer store. */
  function onlySecondPageMaterializes(list: (listCount: number) => unknown, close: () => unknown) {
    const counts = { create: 0, list: 0 }
    const call = bridge(
      repliesByMethod({
        'browser.tabCreate': () => pageReply(`remote-browser-page-${(counts.create += 1)}`),
        'session.tabs.list': () => list((counts.list += 1)),
        'browser.tabClose': close
      })
    )
    mocks.hasMaterializedWebRuntimeBrowserPage.mockImplementation(
      (_state, _environmentId, _worktreeId, remotePageId) =>
        remotePageId === 'remote-browser-page-2'
    )
    return { call, counts }
  }

  it('creates an unfocused browser while preserving its requested split', async () => {
    Object.assign(mocks.getState(), {
      browserPagesByWorkspace: {
        'host-browser-workspace': [
          { id: 'host-browser-page', workspaceId: 'host-browser-workspace' }
        ]
      },
      remoteBrowserPageHandlesByPageId: {
        'host-browser-page': {
          environmentId: ENVIRONMENT_ID,
          remotePageId: 'remote-browser-page-1'
        }
      },
      unifiedTabsByWorktree: { [WORKTREE_ID]: [] }
    })
    const runtimeCall = bridge(queuedReplies(pageReply(), snapshotReply()))

    await expect(createBrowser({ clientTargetGroupId: GROUP, focusOnCreate: false })).resolves.toBe(
      true
    )

    expect(runtimeCall).toHaveBeenNthCalledWith(
      1,
      sessionRequest('browser.tabCreate', {
        worktree: WORKTREE,
        url: undefined,
        profileId: undefined,
        activate: false,
        navigation: 'caller',
        waitForRegistration: false
      })
    )
    expect(mocks.subscribe).not.toHaveBeenCalled()
    expect(peekWebSessionFocusIntent({ environmentId: ENVIRONMENT_ID }, WORKTREE_ID)).toBeNull()
    expect(mocks.acceptReplayedWebSessionTabsSnapshot).toHaveBeenCalledWith(
      ENVIRONMENT_ID,
      WORKTREE_ID
    )
    expect(isGroupReserved()).toBe(false)
    // The optimistic tab is staged into the requested split, not the active group.
    expect(mocks.createBrowserTab).toHaveBeenCalledWith(
      WORKTREE_ID,
      'about:blank',
      expect.objectContaining({
        activate: false,
        browserRuntimeEnvironmentId: ENVIRONMENT_ID,
        targetGroupId: GROUP
      })
    )
    expect(mocks.closeEmptyGroup).not.toHaveBeenCalled()
  })

  it('releases and removes a newly-created split when host creation is ambiguous', async () => {
    bridge(vi.fn().mockRejectedValue(new Error('offline')))

    await expect(
      createBrowser({ clientTargetGroupId: GROUP, clientTargetGroupCreated: true })
    ).rejects.toThrow('did not confirm whether the browser tab was created')

    expect(mocks.closeEmptyGroup).toHaveBeenCalledWith(WORKTREE_ID, GROUP)
    expect(isGroupReserved()).toBe(false)
  })

  it('cleans up and reports failure when the created browser cannot reconcile', async () => {
    mocks.hasMaterializedWebRuntimeBrowserPage.mockReturnValue(false)
    const runtimeCall = bridge(
      queuedReplies(
        pageReply(),
        rpcError('remote_runtime_timeout', 'session tabs timed out'),
        closedReply(),
        snapshotReply()
      )
    )

    await expect(unfocused(ENVIRONMENT_ID, true)).resolves.toBe(false)

    expect(runtimeCall).toHaveBeenNthCalledWith(
      3,
      sessionRequest('browser.tabClose', { worktree: WORKTREE, page: 'remote-browser-page-1' })
    )
    expect(stagedBrowserWorkspaces(mocks)).toEqual([])
    expect(mocks.closeEmptyGroup).toHaveBeenCalledWith(WORKTREE_ID, GROUP)
    expect(isGroupReserved()).toBe(false)
  })

  it('keeps a split reserved after ownership moves to an overlapping browser creation', async () => {
    advertiseBothEnvironments()
    const lists = [deferredReply(), deferredReply()]
    const { counts } = onlySecondPageMaterializes(
      (listCount) => lists[listCount - 1]?.promise ?? snapshotReply(),
      closedReply
    )

    const first = unfocused(ENVIRONMENT_ID, true)
    await vi.waitFor(() => expect(counts.list).toBe(1))
    const second = unfocused(SECOND_ENVIRONMENT_ID, false)
    await vi.waitFor(() => expect(counts.create).toBe(2))
    expect(isGroupReserved()).toBe(true)

    lists[0].resolve(rpcError('remote_runtime_timeout', 'first preview timed out'))
    await vi.waitFor(() => expect(counts.list).toBeGreaterThanOrEqual(2))
    lists[1].resolve(snapshotReply())
    await expect(second).resolves.toBe(true)
    await expect(first).resolves.toBe(false)
    expect(mocks.closeEmptyGroup).not.toHaveBeenCalled()
    expect(mocks.hasMaterializedWebRuntimeBrowserPage).toHaveBeenCalledWith(
      expect.anything(),
      SECOND_ENVIRONMENT_ID,
      WORKTREE_ID,
      'remote-browser-page-2',
      GROUP
    )
  })

  it('transfers empty-split cleanup when both overlapping creations fail', async () => {
    advertiseBothEnvironments()
    const creates = [deferredReply(), deferredReply()]
    bridge(vi.fn().mockReturnValueOnce(creates[0].promise).mockReturnValueOnce(creates[1].promise))

    const first = unfocused(ENVIRONMENT_ID, true)
    const second = unfocused(SECOND_ENVIRONMENT_ID, false)
    creates[0].reject(new Error('first host offline'))
    await expect(first).rejects.toThrow('did not confirm whether the browser tab was created')
    expect(mocks.closeEmptyGroup).not.toHaveBeenCalled()

    creates[1].reject(new Error('second host offline'))
    await expect(second).rejects.toThrow('did not confirm whether the browser tab was created')
    expect(mocks.closeEmptyGroup).toHaveBeenCalledOnce()
    expect(mocks.closeEmptyGroup).toHaveBeenCalledWith(WORKTREE_ID, GROUP)
  })

  it('rechecks split reservations after delayed host rollback', async () => {
    advertiseBothEnvironments()
    const close = deferredReply()
    const { call, counts } = onlySecondPageMaterializes(
      (listCount) =>
        listCount === 1
          ? rpcError('remote_runtime_timeout', 'first preview timed out')
          : snapshotReply(),
      () => close.promise
    )

    const first = unfocused(ENVIRONMENT_ID, true)
    await vi.waitFor(() => expect(calledMethods(call)).toContain('browser.tabClose'))
    const second = unfocused(SECOND_ENVIRONMENT_ID, false)
    await vi.waitFor(() => expect(counts.create).toBe(2))

    close.resolve(closedReply())
    await expect(second).resolves.toBe(true)
    await expect(first).resolves.toBe(false)
    expect(mocks.closeEmptyGroup).not.toHaveBeenCalled()
  })
})
