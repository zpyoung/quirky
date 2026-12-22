import {
  calledMethods,
  deferredReply,
  repliesByMethod,
  rpcError,
  rpcOk,
  sessionMocks as mocks,
  sessionRequest,
  type RuntimeRequest
} from './web-runtime-session-module-mocks-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeWebRuntimeTerminal,
  setWebRuntimeTabProps,
  splitWebRuntimeTerminal,
  updateWebRuntimePaneLayout
} from './web-runtime-terminal-actions'
import { resetWebSessionCloseIntentForTests } from './web-session-close-intent'
import {
  peekWebSessionFocusIntent,
  resetWebSessionFocusIntentForTests
} from './web-session-focus-intent'
import { toWebTerminalSurfaceTabId } from '../../../shared/terminal-surface-id'
import { replaceRuntimeEnvironmentRevisions } from './runtime-environment-revision'
import { ENVIRONMENT_ID, WORKTREE_ID, makeSnapshot } from './web-runtime-session-test-harness'
import { stubRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

const activateTabAndFocusPane = vi.hoisted(() => vi.fn())

vi.mock('../lib/activate-tab-and-focus-pane', () => ({ activateTabAndFocusPane }))

const SOURCE_PTY = 'remote:web-env-1@@terminal-1'
const SPLIT_SOURCE = {
  worktreeId: WORKTREE_ID,
  tabId: toWebTerminalSurfaceTabId('tab-1'),
  leafId: 'leaf-1'
}
const TAB_1 = toWebTerminalSurfaceTabId('tab-1')

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  resetWebSessionCloseIntentForTests()
  resetWebSessionFocusIntentForTests()
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

function bridge<Call>(call: Call): Call {
  stubRuntimeEnvironmentBridge({ call })
  return call
}

function splitSourceState(
  hostTabId: string,
  leafId = 'leaf-1',
  activeHostTabId = hostTabId
): Record<string, unknown> {
  const tabId = toWebTerminalSurfaceTabId(hostTabId)
  const activeTabId = toWebTerminalSurfaceTabId(activeHostTabId)
  const tabs = [
    { id: tabId, worktreeId: WORKTREE_ID, contentType: 'terminal', ptyId: SOURCE_PTY },
    ...(activeTabId === tabId
      ? []
      : [{ id: activeTabId, worktreeId: WORKTREE_ID, contentType: 'terminal' }])
  ]
  return {
    activeWorktreeId: WORKTREE_ID,
    activeWorkspaceExecutionHostId: 'runtime:web-env-1',
    activeTabType: 'terminal',
    activeTabTypeByWorktree: { [WORKTREE_ID]: 'terminal' },
    activeTabIdByWorktree: { [WORKTREE_ID]: activeTabId },
    tabsByWorktree: { [WORKTREE_ID]: tabs },
    unifiedTabsByWorktree: { [WORKTREE_ID]: tabs },
    groupsByWorktree: {},
    terminalLayoutsByTabId: {
      [tabId]: { activeLeafId: leafId, ptyIdsByLeafId: { [leafId]: SOURCE_PTY } },
      ...(activeTabId === tabId ? {} : { [activeTabId]: { activeLeafId: 'active-leaf' } })
    }
  }
}

function stubSplitSourceTab(hostTabId: string): void {
  mocks.getState.mockReturnValue(splitSourceState(hostTabId))
}

function splitReply(leafId?: string, tabId = 'tab-1', handle = 'terminal-2') {
  return rpcOk({
    split: { handle, tabId, paneRuntimeId: -1, ...(leafId ? { leafId } : {}) }
  })
}

const listReply = () =>
  rpcOk({ ...makeSnapshot(), snapshotVersion: 2, activeGroupId: null, activeTabType: 'terminal' })

/** Holds every split and list reply; `resolveList` answers only the newest list. */
function heldSplits() {
  const splits: ((reply: unknown) => void)[] = []
  let list = deferredReply()
  const call = bridge(
    repliesByMethod({
      'terminal.split': () => new Promise((resolve) => splits.push(resolve)),
      'session.tabs.list': () => (list = deferredReply()).promise
    })
  )
  return { call, splits, resolveList: () => list.resolve(listReply()) }
}

function answeredSplit(reply: unknown) {
  return bridge(repliesByMethod({ 'terminal.split': () => reply, 'session.tabs.list': listReply }))
}

function split(
  direction: 'horizontal' | 'vertical' = 'vertical',
  source = SPLIT_SOURCE,
  ptyId = SOURCE_PTY
): boolean {
  return splitWebRuntimeTerminal(ptyId, direction, source)
}

function focusIntent(pairingRevision?: number) {
  return peekWebSessionFocusIntent({ environmentId: ENVIRONMENT_ID, pairingRevision }, WORKTREE_ID)
}

describe('splitWebRuntimeTerminal', () => {
  beforeEach(() => {
    vi.stubGlobal('__QUIRKY_WEB_CLIENT__', true)
  })

  it('sends the split to the host pane', async () => {
    const runtimeCall = bridge(vi.fn().mockResolvedValue(splitReply()))

    expect(split('horizontal')).toBe(true)

    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledTimes(1))
    expect(runtimeCall).toHaveBeenCalledWith({
      ...sessionRequest('terminal.split', { terminal: 'terminal-1', direction: 'horizontal' }),
      expectedEnvironmentPairingRevision: undefined
    })
  })

  it('does not track rejected host split RPCs', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const runtimeCall = bridge(
      vi.fn().mockResolvedValue(rpcError('terminal_exited', 'Terminal exited'))
    )

    expect(split()).toBe(true)

    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(1))
    expect(mocks.trackTerminalPaneSplit).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('records the exact host-created leaf before replaying the mirrored layout', async () => {
    stubSplitSourceTab('tab-1')
    replaceRuntimeEnvironmentRevisions([{ id: ENVIRONMENT_ID, createdAt: 7 }])
    const runtimeCall = answeredSplit(splitReply('leaf-2'))

    expect(split()).toBe(true)

    await vi.waitFor(() =>
      expect(focusIntent(7)).toEqual({
        hostTabId: 'tab-1',
        leafId: 'leaf-2',
        expectedCurrentLocalTabId: TAB_1
      })
    )
    expect(mocks.acceptReplayedWebSessionTabsSnapshot).toHaveBeenCalledWith(
      ENVIRONMENT_ID,
      WORKTREE_ID
    )
    expect(activateTabAndFocusPane).toHaveBeenCalledWith(TAB_1, 'leaf-2')
    expect(runtimeCall).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'terminal.split', expectedEnvironmentPairingRevision: 7 })
    )
  })

  it('uses the gesture pane when a stale layout also records the source PTY', async () => {
    const staleTabId = toWebTerminalSurfaceTabId('tab-stale')
    const sourceTabId = toWebTerminalSurfaceTabId('tab-source')
    const tabs = [staleTabId, sourceTabId].map((id) => ({
      id,
      worktreeId: WORKTREE_ID,
      contentType: 'terminal',
      ptyId: SOURCE_PTY
    }))
    mocks.getState.mockReturnValue({
      ...splitSourceState('tab-source', 'leaf-source'),
      tabsByWorktree: { [WORKTREE_ID]: tabs },
      unifiedTabsByWorktree: { [WORKTREE_ID]: tabs },
      ptyIdsByTabId: { [sourceTabId]: [SOURCE_PTY] },
      terminalLayoutsByTabId: {
        [staleTabId]: {
          activeLeafId: 'leaf-stale',
          ptyIdsByLeafId: { 'leaf-stale': SOURCE_PTY }
        },
        [sourceTabId]: {
          activeLeafId: 'leaf-source',
          ptyIdsByLeafId: { 'leaf-source': SOURCE_PTY }
        }
      }
    })
    answeredSplit(splitReply('leaf-created', 'tab-source'))

    expect(
      split('vertical', { worktreeId: WORKTREE_ID, tabId: sourceTabId, leafId: 'leaf-source' })
    ).toBe(true)

    await vi.waitFor(() =>
      expect(activateTabAndFocusPane).toHaveBeenCalledWith(sourceTabId, 'leaf-created')
    )
  })

  it('keeps the latest split focus intent when responses complete out of order', async () => {
    stubSplitSourceTab('tab-1')
    const { splits, resolveList } = heldSplits()

    expect(split()).toBe(true)
    expect(split()).toBe(true)
    await vi.waitFor(() => expect(splits).toHaveLength(2))

    splits[1]?.(splitReply('leaf-b'))
    await vi.waitFor(() =>
      expect(focusIntent()).toMatchObject({ hostTabId: 'tab-1', leafId: 'leaf-b' })
    )

    splits[0]?.(splitReply('leaf-a'))
    await Promise.resolve()
    await Promise.resolve()
    const intentAfterOlderCompletion = focusIntent()

    resolveList()
    expect(intentAfterOlderCompletion).toMatchObject({ hostTabId: 'tab-1', leafId: 'leaf-b' })
    await vi.waitFor(() => expect(activateTabAndFocusPane).toHaveBeenCalledWith(TAB_1, 'leaf-b'))
    expect(activateTabAndFocusPane).not.toHaveBeenCalledWith(TAB_1, 'leaf-a')
  })

  it('lets a newer split with an unreconciled source supersede older focus', async () => {
    stubSplitSourceTab('tab-1')
    const { call, splits } = heldSplits()
    expect(split()).toBe(true)
    await vi.waitFor(() => expect(splits).toHaveLength(1))
    const staleSource = {
      worktreeId: WORKTREE_ID,
      tabId: toWebTerminalSurfaceTabId('tab-missing'),
      leafId: 'leaf-missing'
    }
    expect(split('vertical', staleSource, 'remote:web-env-1@@terminal-missing')).toBe(true)
    await vi.waitFor(() => expect(splits).toHaveLength(2))
    splits[0]?.(splitReply('leaf-a'))
    // The absence checks below pass trivially until the older response has been handled.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(focusIntent()).toBeNull()
    expect(calledMethods(call)).not.toContain('session.tabs.list')
    expect(activateTabAndFocusPane).not.toHaveBeenCalled()
    splits[1]?.(splitReply('leaf-b'))
  })

  it('does not let an older snapshot completion clear or focus over a newer split', async () => {
    stubSplitSourceTab('tab-1')
    const { splits, resolveList } = heldSplits()

    for (const [index, leafId] of ['leaf-a', 'leaf-b'].entries()) {
      expect(split()).toBe(true)
      await vi.waitFor(() => expect(splits).toHaveLength(index + 1))
      splits[index]?.(splitReply(leafId))
      await vi.waitFor(() => expect(focusIntent()).toMatchObject({ leafId }))
    }

    resolveList()
    await vi.waitFor(() => expect(activateTabAndFocusPane).toHaveBeenCalledWith(TAB_1, 'leaf-b'))
    expect(activateTabAndFocusPane).not.toHaveBeenCalledWith(TAB_1, 'leaf-a')
  })

  it('does not claim focus from an old host that omits the leaf identity', async () => {
    stubSplitSourceTab('tab-1')
    const runtimeCall = bridge(vi.fn().mockResolvedValue(splitReply()))

    expect(split()).toBe(true)

    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledOnce())
    expect(focusIntent()).toBeNull()
    expect(mocks.acceptReplayedWebSessionTabsSnapshot).not.toHaveBeenCalled()
  })

  it('focuses a split invoked from a non-focused group tab when the viewer stays put', async () => {
    mocks.getState.mockReturnValue(splitSourceState('tab-1', 'leaf-1', 'tab-2'))
    answeredSplit(splitReply('leaf-2'))

    expect(split()).toBe(true)

    await vi.waitFor(() => expect(activateTabAndFocusPane).toHaveBeenCalledWith(TAB_1, 'leaf-2'))
    expect(focusIntent()).toMatchObject({
      hostTabId: 'tab-1',
      leafId: 'leaf-2',
      expectedCurrentLocalTabId: toWebTerminalSurfaceTabId('tab-2')
    })
  })

  it('does not steal focus after the viewer switches tabs while the host splits', async () => {
    stubSplitSourceTab('tab-1')
    const { call, splits } = heldSplits()

    expect(split()).toBe(true)
    await vi.waitFor(() => expect(call).toHaveBeenCalledOnce())
    mocks.getState.mockReturnValue(splitSourceState('tab-2'))
    splits[0]?.(splitReply('leaf-2'))

    await vi.waitFor(() => expect(call).toHaveBeenCalledOnce())
    expect(focusIntent()).toBeNull()
    expect(mocks.acceptReplayedWebSessionTabsSnapshot).not.toHaveBeenCalled()
    expect(activateTabAndFocusPane).not.toHaveBeenCalled()
  })

  it('drops a completed split intent after the environment re-pairs', async () => {
    stubSplitSourceTab('tab-1')
    replaceRuntimeEnvironmentRevisions([{ id: ENVIRONMENT_ID, createdAt: 7 }])
    const { call, splits } = heldSplits()

    expect(split()).toBe(true)
    await vi.waitFor(() => expect(call).toHaveBeenCalledOnce())
    replaceRuntimeEnvironmentRevisions([{ id: ENVIRONMENT_ID, createdAt: 9 }])
    splits[0]?.(splitReply('leaf-2'))

    await vi.waitFor(() => expect(call).toHaveBeenCalledOnce())
    expect(focusIntent(9)).toBeNull()
    expect(mocks.acceptReplayedWebSessionTabsSnapshot).not.toHaveBeenCalled()
  })

  it('drops local focus when the environment re-pairs during snapshot replay', async () => {
    stubSplitSourceTab('tab-1')
    replaceRuntimeEnvironmentRevisions([{ id: ENVIRONMENT_ID, createdAt: 7 }])
    const { call, splits, resolveList } = heldSplits()

    expect(split()).toBe(true)
    await vi.waitFor(() => expect(splits).toHaveLength(1))
    splits[0]?.(splitReply('leaf-2'))
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2))
    replaceRuntimeEnvironmentRevisions([{ id: ENVIRONMENT_ID, createdAt: 9 }])
    resolveList()

    await vi.waitFor(() => expect(focusIntent(7)).toBeNull())
    expect(activateTabAndFocusPane).not.toHaveBeenCalled()
  })
})

describe('splitting and closing remote panes', () => {
  beforeEach(() => {
    vi.stubGlobal('__QUIRKY_WEB_CLIENT__', true)
  })

  it('delegates remote pane close to the host runtime', async () => {
    const runtimeCall = bridge(
      vi
        .fn()
        .mockResolvedValue(
          rpcOk({ close: { handle: 'terminal-1', tabId: 'tab-1', ptyKilled: true } })
        )
    )

    expect(closeWebRuntimeTerminal(SOURCE_PTY)).toBe(true)

    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledTimes(1))
    expect(runtimeCall).toHaveBeenCalledWith(
      sessionRequest('terminal.close', { terminal: 'terminal-1' })
    )
  })

  it.each([
    { action: 'split', run: (ptyId: string) => split('horizontal', SPLIT_SOURCE, ptyId) },
    { action: 'close', run: (ptyId: string) => closeWebRuntimeTerminal(ptyId) }
  ])(
    '$action ignores local panes but delegates remote runtime panes from desktop or web clients',
    async ({ run }) => {
      const runtimeCall = bridge(vi.fn().mockResolvedValue(splitReply()))

      expect(run('pty-local-1')).toBe(false)
      vi.stubGlobal('__QUIRKY_WEB_CLIENT__', false)
      expect(run(SOURCE_PTY)).toBe(true)

      await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledTimes(1))
    }
  )
})

const REPO_ID = 'repo'
type OwnerRow = { hostId: 'local' | `runtime:${string}`; runtimeOwnerEnvironmentId?: string }
const LOCAL_ROW: OwnerRow = { hostId: 'local' }
const RUNTIME_ROW: OwnerRow = {
  hostId: `runtime:${ENVIRONMENT_ID}`,
  runtimeOwnerEnvironmentId: ENVIRONMENT_ID
}

function ownedBy(...rows: OwnerRow[]): Record<string, unknown> {
  return {
    repos: rows.map((row) => ({ id: REPO_ID, executionHostId: row.hostId })),
    worktreesByRepo: {
      [REPO_ID]: rows.map((row) => ({ id: WORKTREE_ID, repoId: REPO_ID, ...row }))
    }
  }
}

describe('setWebRuntimeTabProps', () => {
  beforeEach(() => {
    vi.stubGlobal('__QUIRKY_WEB_CLIENT__', false)
    mocks.getState.mockReturnValue(ownedBy(RUNTIME_ROW))
  })

  it.each([
    {
      name: 'pushes pin to the host for a remote tab',
      tabId: 'web-terminal-host-tab-1',
      props: { isPinned: true },
      hostTabId: 'host-tab-1'
    },
    {
      name: 'maps mirrored browser/editor unified ids before setting host tab props',
      tabId: 'local-browser-unified',
      props: { color: '#3b82f6' },
      hostTabId: 'host-browser-unified'
    }
  ])('$name', async ({ tabId, props, hostTabId }) => {
    mocks.resolveHostSessionTabIdForWebSessionTab.mockImplementation(
      (_state, args: { tabId: string }) =>
        args.tabId === 'local-browser-unified' ? 'host-browser-unified' : null
    )
    const runtimeCall = bridge(vi.fn().mockResolvedValue(rpcOk({ updated: true })))

    expect(setWebRuntimeTabProps({ worktreeId: WORKTREE_ID, tabId, ...props })).toBe(true)

    await vi.waitFor(() => expect(runtimeCall).toHaveBeenCalledTimes(1))
    expect(runtimeCall).toHaveBeenCalledWith(
      sessionRequest('session.tabs.setTabProps', {
        worktree: `id:${WORKTREE_ID}`,
        tabId: hostTabId,
        ...props
      })
    )
  })

  it('no-ops for a worktree with no runtime environment (local tab)', () => {
    mocks.getState.mockReturnValue(ownedBy(LOCAL_ROW))
    const runtimeCall = bridge(vi.fn())

    expect(
      setWebRuntimeTabProps({ worktreeId: WORKTREE_ID, tabId: 'local-tab', color: '#fff' })
    ).toBe(false)
    expect(runtimeCall).not.toHaveBeenCalled()
  })

  it('refuses a local twin of the paired server instead of pushing to either host', () => {
    mocks.getState.mockReturnValue(ownedBy(LOCAL_ROW, RUNTIME_ROW))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const runtimeCall = bridge(vi.fn())

    expect(
      setWebRuntimeTabProps({ worktreeId: WORKTREE_ID, tabId: 'twin-tab', isPinned: true })
    ).toBe(false)
    expect(runtimeCall).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]).toContain(WORKTREE_ID)
    warn.mockRestore()
  })

  it('does not push an unstamped row to the focused server', () => {
    mocks.getState.mockReturnValue({
      settings: { activeRuntimeEnvironmentId: ENVIRONMENT_ID },
      runtimeEnvironments: [{ id: ENVIRONMENT_ID }],
      runtimeEnvironmentCatalogHydrated: true,
      repos: [{ id: REPO_ID }],
      worktreesByRepo: { [REPO_ID]: [{ id: WORKTREE_ID, repoId: REPO_ID }] }
    })
    const runtimeCall = bridge(vi.fn())

    expect(
      setWebRuntimeTabProps({ worktreeId: WORKTREE_ID, tabId: 'local-tab', isPinned: true })
    ).toBe(false)
    expect(runtimeCall).not.toHaveBeenCalled()
  })
})

describe('updateWebRuntimePaneLayout params', () => {
  const LAYOUT = {
    worktreeId: WORKTREE_ID,
    tabId: 'host-tab-1',
    root: {
      type: 'split' as const,
      direction: 'vertical' as const,
      ratio: 0.4,
      first: { type: 'leaf' as const, leafId: 'leaf-a' },
      second: { type: 'leaf' as const, leafId: 'leaf-b' }
    },
    expandedLeafId: null,
    chatLeafId: null,
    titlesByLeafId: { 'leaf-a': 'build' }
  }

  beforeEach(() => {
    mocks.getState.mockReturnValue(ownedBy(RUNTIME_ROW))
  })

  it('sends exactly the layout params', async () => {
    const runtimeCall = bridge(vi.fn(async (_request: RuntimeRequest) => rpcOk({ updated: true })))

    await expect(updateWebRuntimePaneLayout(LAYOUT)).resolves.toBe(true)

    expect(calledMethods(runtimeCall)).toEqual(['session.tabs.updatePaneLayout'])
    expect(Object.keys(runtimeCall.mock.calls[0][0].params).sort()).toEqual(
      ['chatLeafId', 'expandedLeafId', 'root', 'tabId', 'titlesByLeafId', 'worktree'].sort()
    )
  })

  it('refuses a local twin of the paired server and pushes nothing', async () => {
    mocks.getState.mockReturnValue(ownedBy(LOCAL_ROW, RUNTIME_ROW))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const runtimeCall = bridge(vi.fn())

    await expect(updateWebRuntimePaneLayout(LAYOUT)).resolves.toBe(false)
    expect(runtimeCall).not.toHaveBeenCalled()
    expect(warn.mock.calls[0]).toContain(WORKTREE_ID)
    warn.mockRestore()
  })
})
