import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildStoreState, type StoreLike } from './ipc-events-agent-status-store-test-fixtures'
import {
  mountIpcEvents,
  type MountIpcEventsOptions
} from './ipc-events-agent-status-window-test-fixtures'

const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 0))

async function drainIpcHandlers(): Promise<void> {
  await settle()
  await settle()
}

type RuntimeCallbacks = { onResponse: (response: unknown) => void }

/** Mounts against a runtime event stream the test can publish on. */
async function mountWithRuntimeStream(state: StoreLike, options: MountIpcEventsOptions = {}) {
  let onResponse: RuntimeCallbacks['onResponse'] | undefined
  const subscribe = vi.fn(async (_args: unknown, callbacks: RuntimeCallbacks) => {
    onResponse = callbacks.onResponse
    return { unsubscribe: vi.fn(), sendBinary: vi.fn() }
  })
  await mountIpcEvents(
    { getState: () => state },
    { ...options, runtimeEnvironments: { subscribe } }
  )
  return {
    subscribe,
    publish: (result: Record<string, unknown>): void => {
      if (!onResponse) {
        throw new Error('Expected runtime client event callbacks')
      }
      onResponse({ ok: true, result })
    }
  }
}

function runtimeCatalogState(overrides: StoreLike): StoreLike {
  return buildStoreState({
    settings: { activeRuntimeEnvironmentId: 'env-1' as string | null },
    folderWorkspaces: [],
    projectGroups: [],
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map(),
    remountTerminalTabForRecovery: vi.fn(),
    markEnvironmentSshStateStale: vi.fn(),
    fetchRepos: vi.fn(() => Promise.resolve()),
    fetchHostWorkspaceStatuses: vi.fn(),
    fetchWorktrees: vi.fn(() => Promise.resolve()),
    fetchWorktreeLineage: vi.fn(() => Promise.resolve()),
    ...overrides
  })
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useIpcEvents CLI-created worktree activation', () => {
  // Why: regression guard. The CLI "create agent" flow emits
  // `ui:activateWorktree` to switch the user to the new workspace. A prior
  // implementation hand-rolled the activation (setActiveRepo + setActiveView
  // + setActiveWorktree + ensureWorktreeHasInitialTerminal +
  // revealWorktreeInSidebar), which bypassed recordWorktreeVisit and left
  // the back/forward buttons ignoring the CLI-driven switch. This test pins
  // the handler to the canonical `activateAndRevealWorktree` helper, which
  // is the single place that records the visit in history.
  it('uses immediate reveal only for newly fetched ui:activateWorktree targets', async () => {
    const activateAndRevealWorktree = vi.fn()
    let worktreeKnown = false
    const fetchWorktrees = vi.fn().mockImplementation(async () => {
      worktreeKnown = true
    })
    const state = buildStoreState({
      fetchWorktrees,
      activeWorktreeId: 'wt-old',
      getKnownWorktreeById: vi.fn((id: string) => {
        if (id === 'wt-existing') {
          return { id, repoId: 'repo-1' }
        }
        return worktreeKnown && id === 'wt-new' ? { id, repoId: 'repo-1' } : undefined
      })
    })
    let activate:
      | ((data: { repoId: string; worktreeId: string; setup?: unknown }) => void)
      | undefined
    await mountIpcEvents(
      { getState: () => state },
      {
        mocks: () => {
          vi.doMock('@/lib/worktree-activation', () => ({
            activateAndRevealWorktree,
            ensureWorktreeHasInitialTerminal: vi.fn()
          }))
        },
        ui: {
          onActivateWorktree: (listener: typeof activate) => {
            activate = listener
            return () => {}
          }
        }
      }
    )
    if (!activate) {
      throw new Error('Expected onActivateWorktree listener to be registered')
    }

    const setup = { runnerScriptPath: '/tmp/setup.sh', envVars: { FOO: 'bar' } }
    activate({ repoId: 'repo-1', worktreeId: 'wt-new', setup })
    await drainIpcHandlers()

    // Worktrees must be fetched first so activateAndRevealWorktree can resolve
    // the CLI-created worktree out of store state.
    expect(fetchWorktrees).toHaveBeenCalledWith('repo-1')
    // `setup` must be passed through the `setup` opt — not positionally
    // mis-aliased into `startup`, which was a latent bug in the original
    // hand-rolled path.
    expect(activateAndRevealWorktree).toHaveBeenCalledTimes(1)
    expect(activateAndRevealWorktree).toHaveBeenCalledWith('wt-new', {
      setup,
      sidebarRevealBehavior: 'auto',
      notifyHostRuntime: false
    })

    activateAndRevealWorktree.mockClear()
    fetchWorktrees.mockClear()
    activate({ repoId: 'repo-1', worktreeId: 'wt-existing' })
    await drainIpcHandlers()

    expect(fetchWorktrees).toHaveBeenCalledWith('repo-1')
    expect(activateAndRevealWorktree).toHaveBeenCalledTimes(1)
    expect(activateAndRevealWorktree).toHaveBeenCalledWith('wt-existing', {
      notifyHostRuntime: false
    })
  })

  it('routes local and runtime worktree events to their owning hosts', async () => {
    const fetchWorktrees = vi.fn()
    const fetchWorktreeLineage = vi.fn()
    // Mutable so the test can drop the runtime mid-run and prove the local flag
    // is origin-based, not a sample of runtime state.
    const settings: { activeRuntimeEnvironmentId: string | null; terminalFontSize: number } = {
      activeRuntimeEnvironmentId: 'env-1',
      terminalFontSize: 13
    }
    const state = buildStoreState({
      fetchRuntimeEnvironmentRepos: vi.fn(),
      fetchProjectGroups: vi.fn(),
      fetchHostWorkspaceStatuses: vi.fn(),
      fetchWorktrees,
      fetchWorktreeLineage,
      repos: [{ id: 'repo-1' }],
      detectedWorktreesByRepo: {
        'repo-1': {
          repoId: 'repo-1',
          authoritative: true,
          source: 'git',
          worktrees: [{ id: 'wt-old' }]
        }
      },
      purgeWorktreeTerminalState: vi.fn(),
      removeWorkspaceSpaceWorktrees: vi.fn(),
      getKnownWorktreeById: vi.fn(),
      activeWorktreeId: 'wt-old',
      settings
    })
    let localWorktreesOnChanged: ((data: { repoId: string }) => void) | undefined
    const runtime = await mountWithRuntimeStream(state, {
      worktrees: {
        onChanged: (callback: (data: { repoId: string }) => void) => {
          localWorktreesOnChanged = callback
          return () => {}
        }
      }
    })
    await Promise.resolve()

    expect(runtime.subscribe).toHaveBeenCalledWith(
      { selector: 'env-1', method: 'runtime.clientEvents.subscribe', timeoutMs: 15_000 },
      expect.any(Object)
    )
    if (!localWorktreesOnChanged) {
      throw new Error('Expected local worktree event callback')
    }
    // With no runtime active the flag must still be true — it marks the event's
    // local origin; sampling runtime state on the second pass would regress to false.
    for (const activeRuntimeEnvironmentId of ['env-1', null]) {
      fetchWorktrees.mockClear()
      fetchWorktreeLineage.mockClear()
      settings.activeRuntimeEnvironmentId = activeRuntimeEnvironmentId
      localWorktreesOnChanged({ repoId: 'repo-1' })
      await drainIpcHandlers()

      expect(fetchWorktrees).toHaveBeenCalledWith('repo-1', { forceLocalOwner: true })
      expect(fetchWorktreeLineage).toHaveBeenCalledWith({ forceLocalOwner: true })
    }

    fetchWorktrees.mockClear()
    fetchWorktreeLineage.mockClear()
    runtime.publish({ type: 'worktreesChanged', repoId: 'repo-1' })
    await drainIpcHandlers()

    expect(fetchWorktrees).toHaveBeenCalledWith('repo-1', {
      executionHostId: 'runtime:env-1',
      suppressRemoteLineageRefresh: true
    })
    expect(fetchWorktreeLineage).toHaveBeenCalledWith({ executionHostId: 'runtime:env-1' })
  })
})

describe('runtime host catalog refresh on reposChanged', () => {
  // Why: the host emits one reposChanged for project-group and folder-workspace edits
  // too, so a repos-only refresh leaves those catalogs stale on every paired client.
  it('refetches the runtime host project group and folder workspace catalogs', async () => {
    vi.useFakeTimers()
    const calls: string[] = []
    const fetchRuntimeEnvironmentRepos = vi.fn(() => {
      calls.push('repos')
      return Promise.resolve([])
    })
    const fetchProjectGroups = vi.fn(() => {
      calls.push('project-groups')
      return Promise.resolve()
    })
    const fetchFolderWorkspaces = vi.fn(() => {
      calls.push('folder-workspaces')
      return Promise.resolve()
    })
    const runtime = await mountWithRuntimeStream(
      runtimeCatalogState({
        fetchRuntimeEnvironmentRepos,
        fetchProjectGroups,
        fetchFolderWorkspaces
      })
    )
    // Seeded discovery for the connected runtime; drains the scheduler's debounce.
    await vi.advanceTimersByTimeAsync(300)

    const runtimeOwner = { runtimeEnvironmentId: 'env-1' }
    expect(fetchProjectGroups).toHaveBeenCalledWith(runtimeOwner)
    expect(fetchFolderWorkspaces).toHaveBeenCalledWith(runtimeOwner)
    // Folder workspaces resolve their owning group from projectGroups, so groups must land first.
    expect(calls).toEqual(['repos', 'project-groups', 'folder-workspaces'])

    calls.length = 0
    fetchProjectGroups.mockClear()
    fetchFolderWorkspaces.mockClear()
    // Past the scheduler's min interval so the event schedules on the debounce alone.
    await vi.advanceTimersByTimeAsync(5_000)
    runtime.publish({ type: 'reposChanged' })
    await vi.advanceTimersByTimeAsync(300)

    expect(fetchProjectGroups).toHaveBeenCalledWith(runtimeOwner)
    expect(fetchFolderWorkspaces).toHaveBeenCalledWith(runtimeOwner)
    expect(calls).toEqual(['repos', 'project-groups', 'folder-workspaces'])
  })

  // Why: the catalog fetches carry 15s RPC timeouts; serializing them ahead of the
  // worktree refresh stalled lineage convergence for 30s on a connected-but-wedged host.
  it('refreshes worktrees and lineage without waiting on a stalled catalog fetch', async () => {
    vi.useFakeTimers()
    // Never settles, standing in for a host that accepted the connection but stopped answering.
    const fetchProjectGroups = vi.fn(() => new Promise<void>(() => {}))
    const fetchFolderWorkspaces = vi.fn(() => Promise.resolve())
    const fetchWorktrees = vi.fn(() => Promise.resolve())
    const fetchWorktreeLineage = vi.fn(() => Promise.resolve())
    await mountWithRuntimeStream(
      runtimeCatalogState({
        fetchRuntimeEnvironmentRepos: vi.fn(() => Promise.resolve([{ id: 'repo-1' }])),
        fetchProjectGroups,
        fetchFolderWorkspaces,
        fetchWorktrees,
        fetchWorktreeLineage
      })
    )
    await vi.advanceTimersByTimeAsync(300)

    expect(fetchProjectGroups).toHaveBeenCalled()
    // Folder workspaces still wait on their groups; worktrees and lineage must not.
    expect(fetchFolderWorkspaces).not.toHaveBeenCalled()
    expect(fetchWorktrees).toHaveBeenCalledWith('repo-1', expect.anything())
    expect(fetchWorktreeLineage).toHaveBeenCalled()
  })
})

describe('repo catalog refresh on repos:changed', () => {
  it('refreshes local catalogs and recovers parked panes with and without an active runtime', async () => {
    let reposChanged: (() => void) | undefined
    const fetchRepos = vi.fn(() => Promise.resolve())
    const fetchProjectGroups = vi.fn(() => Promise.resolve())
    const fetchFolderWorkspaces = vi.fn(() => Promise.resolve())
    const remountTerminalTabForRecovery = vi.fn(() => true)
    const settings = { activeRuntimeEnvironmentId: null as string | null }
    const state = runtimeCatalogState({
      settings,
      repos: [{ id: 'repo1', connectionId: 'conn-1' }],
      worktreesByRepo: { repo1: [{ id: 'wt-1', repoId: 'repo1' }] },
      tabsByWorktree: { 'wt-1': [{ id: 'tab-1', ptyId: null }] },
      remountTerminalTabForRecovery,
      fetchRepos,
      fetchProjectGroups,
      fetchFolderWorkspaces
    })
    const { recordTerminalTabParkedOnUnresolvedHost, clearTerminalTabsParkedOnUnresolvedHost } =
      await import('@/lib/parked-terminal-host-hydration')
    clearTerminalTabsParkedOnUnresolvedHost()

    await mountIpcEvents(
      { getState: () => state },
      {
        repos: {
          onChanged: (listener: () => void) => {
            reposChanged = listener
            return () => {}
          }
        }
      }
    )
    expect(reposChanged).toBeDefined()

    reposChanged?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(remountTerminalTabForRecovery).not.toHaveBeenCalled()

    recordTerminalTabParkedOnUnresolvedHost('wt-1', 'tab-1')
    reposChanged?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(remountTerminalTabForRecovery).toHaveBeenCalledWith('tab-1')

    fetchRepos.mockClear()
    fetchProjectGroups.mockClear()
    fetchFolderWorkspaces.mockClear()
    remountTerminalTabForRecovery.mockClear()
    clearTerminalTabsParkedOnUnresolvedHost()
    settings.activeRuntimeEnvironmentId = 'env-1'
    // Why: the local-slice refresh still has to release panes that parked on an unhydrated host.
    recordTerminalTabParkedOnUnresolvedHost('wt-1', 'tab-1')
    reposChanged?.()
    await settle()

    const localOwner = { runtimeEnvironmentId: null }
    expect(fetchRepos).toHaveBeenCalledWith(localOwner)
    expect(fetchProjectGroups).toHaveBeenCalledWith(localOwner)
    expect(fetchFolderWorkspaces).toHaveBeenCalledWith(localOwner)
    expect(remountTerminalTabForRecovery).toHaveBeenCalledWith('tab-1')
    clearTerminalTabsParkedOnUnresolvedHost()
  })
})
