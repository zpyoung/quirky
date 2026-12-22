import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  scheduleRuntimeGraphSync,
  scheduleRuntimeGraphSyncIfGroupGridSizesChanged
} from './sync-runtime-graph'
import {
  hasRegisteredRuntimeTerminalTab,
  registerRuntimeTerminalTab
} from './mounted-terminal-tab-registry'
import { leafLayout } from './sync-runtime-graph-test-harness'
import {
  emptyGraphState,
  flushGraphSync,
  startGraphSync,
  stopGraphSync
} from './sync-runtime-graph-window-graph-fixture'
import type { AppState } from '../store/types'
import type { Repo } from '../../../shared/repo-types'
import type { RuntimeSyncWindowGraph } from '../../../shared/runtime-types'

type GridSizes =
  | {
      groups: Record<string, { cols: number; rows: number }>
      singleGroupWorkspace?: { cols: number; rows: number }
    }
  | undefined
const measured = vi.hoisted((): { sizes: GridSizes } => ({ sizes: undefined }))
vi.mock('./sync-runtime-graph/terminal-group-grid-sizes', () => ({
  measureTerminalGroupGridSizes: () => measured.sizes
}))

afterEach(() => {
  stopGraphSync()
  measured.sizes = undefined
})

function graphSpy() {
  return vi.fn<(graph: RuntimeSyncWindowGraph) => Promise<object>>().mockResolvedValue({})
}

function registerIdleTerminal(tabId: string): () => void {
  return registerRuntimeTerminalTab({
    tabId,
    worktreeId: 'wt-1',
    getManager: () => null,
    getContainer: () => null,
    getPtyIdForPane: () => null,
    getTabWideAgentHintLeafId: () => null
  })
}

describe('runtime terminal registration ownership', () => {
  it('ignores stale cleanup after a replacement registers the same tab', () => {
    const first = registerIdleTerminal('term-replaced')
    const second = registerIdleTerminal('term-replaced')

    first()
    expect(hasRegisteredRuntimeTerminalTab('term-replaced')).toBe(true)

    second()
    expect(hasRegisteredRuntimeTerminalTab('term-replaced')).toBe(false)
  })
})

describe('scheduleRuntimeGraphSync', () => {
  const state = emptyGraphState({
    tabsByWorktree: {
      'wt-1': [
        {
          id: 'term-1',
          ptyId: null,
          worktreeId: 'wt-1',
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
  })

  async function flushMicrotasks(): Promise<void> {
    await Promise.resolve()
    await Promise.resolve()
  }

  it('coalesces updates that arrive while the runtime graph IPC is in flight', async () => {
    const resolvers: (() => void)[] = []
    const syncWindowGraph = vi.fn(
      () => new Promise<void>((resolve) => resolvers.push(() => resolve()))
    )
    const unregister = registerIdleTerminal('term-1')
    startGraphSync(() => state, syncWindowGraph)
    await flushGraphSync()

    expect(syncWindowGraph).toHaveBeenCalledTimes(1)
    scheduleRuntimeGraphSync()
    scheduleRuntimeGraphSync()
    await flushGraphSync()

    expect(syncWindowGraph).toHaveBeenCalledTimes(1)
    resolvers[0]?.()
    await flushMicrotasks()
    await flushGraphSync()

    expect(syncWindowGraph).toHaveBeenCalledTimes(2)
    resolvers[1]?.()
    unregister()
  })

  it('coalesces updates that arrive before the frame timer fires', async () => {
    const syncWindowGraph = vi.fn().mockResolvedValue(undefined)
    const unregister = registerIdleTerminal('term-1')
    startGraphSync(() => state, syncWindowGraph)

    scheduleRuntimeGraphSync()
    await flushMicrotasks()
    scheduleRuntimeGraphSync()

    expect(syncWindowGraph).toHaveBeenCalledTimes(0)
    await flushGraphSync()

    expect(syncWindowGraph).toHaveBeenCalledTimes(1)
    unregister()
  })
})

function leafIdFor(index: number): string {
  return `${String(index).padStart(8, '0')}-1111-4111-8111-111111111111`
}

/** Distinct ids per test: the publication memo is module state shared in this file. */
function makeTitledState(prefix: string, worktreeCount: number, titles: string[] = []): AppState {
  const tabsByWorktree: Record<string, unknown[]> = {}
  const terminalLayoutsByTabId: Record<string, unknown> = {}
  for (let i = 0; i < worktreeCount; i++) {
    const tabId = `${prefix}-term-${i}`
    tabsByWorktree[`repo::/${prefix}-wt-${i}`] = [
      { id: tabId, title: titles[i] ?? `Agent ${i}`, customTitle: null, ptyId: null }
    ]
    terminalLayoutsByTabId[tabId] = leafLayout(leafIdFor(i))
  }
  return emptyGraphState({ tabsByWorktree, terminalLayoutsByTabId })
}

function graphOf(call: unknown[] | undefined): RuntimeSyncWindowGraph {
  return call?.[0] as RuntimeSyncWindowGraph
}

function publishedWorktrees(call: unknown[] | undefined): string[] {
  return (graphOf(call).mobileSessionTabs ?? []).map((snapshot) => snapshot.worktree).sort()
}

function withheldWorktrees(call: unknown[] | undefined): string[] {
  return [...(graphOf(call).unchangedMobileSessionWorktrees ?? [])].sort()
}

function startPartitionSync(
  state: AppState,
  syncWindowGraph: ReturnType<typeof vi.fn>
): { setState: (next: AppState) => void } {
  let current = state
  startGraphSync(() => current, syncWindowGraph)
  return {
    setState: (next: AppState) => {
      current = next
    }
  }
}

describe('mobile session graph payload partition', () => {
  it('withholds every unchanged worktree from the republished payload', async () => {
    const syncWindowGraph = vi.fn().mockResolvedValue({})
    startPartitionSync(makeTitledState('a', 3), syncWindowGraph)

    await flushGraphSync()
    expect(publishedWorktrees(syncWindowGraph.mock.calls[0])).toEqual([
      'repo::/a-wt-0',
      'repo::/a-wt-1',
      'repo::/a-wt-2'
    ])
    expect(withheldWorktrees(syncWindowGraph.mock.calls[0])).toEqual([])

    scheduleRuntimeGraphSync()
    await flushGraphSync()

    expect(syncWindowGraph).toHaveBeenCalledTimes(2)
    expect(publishedWorktrees(syncWindowGraph.mock.calls[1])).toEqual([])
    expect(withheldWorktrees(syncWindowGraph.mock.calls[1])).toEqual([
      'repo::/a-wt-0',
      'repo::/a-wt-1',
      'repo::/a-wt-2'
    ])
  })

  it('publishes only the worktree whose snapshot changed', async () => {
    const syncWindowGraph = vi.fn().mockResolvedValue({})
    const { setState } = startPartitionSync(makeTitledState('b', 3), syncWindowGraph)
    await flushGraphSync()

    setState(makeTitledState('b', 3, ['Agent 0', 'Agent 1 (done)', 'Agent 2']))
    scheduleRuntimeGraphSync()
    await flushGraphSync()

    expect(publishedWorktrees(syncWindowGraph.mock.calls[1])).toEqual(['repo::/b-wt-1'])
    expect(withheldWorktrees(syncWindowGraph.mock.calls[1])).toEqual([
      'repo::/b-wt-0',
      'repo::/b-wt-2'
    ])
  })

  it('republishes a changed worktree whose publication threw before it was acknowledged', async () => {
    const syncWindowGraph = vi.fn().mockResolvedValue({})
    const { setState } = startPartitionSync(makeTitledState('c', 3), syncWindowGraph)
    await flushGraphSync()

    // The publication carrying c-wt-1's new snapshot fails in flight.
    setState(makeTitledState('c', 3, ['Agent 0', 'Agent 1 (done)', 'Agent 2']))
    syncWindowGraph.mockRejectedValueOnce(new Error('ipc closed'))
    scheduleRuntimeGraphSync()
    await flushGraphSync()
    expect(publishedWorktrees(syncWindowGraph.mock.calls[1])).toEqual(['repo::/c-wt-1'])

    // Nothing changed since, but main never acknowledged it: resend, don't withhold.
    scheduleRuntimeGraphSync()
    await flushGraphSync()

    expect(syncWindowGraph).toHaveBeenCalledTimes(3)
    expect(publishedWorktrees(syncWindowGraph.mock.calls[2])).toEqual(['repo::/c-wt-1'])
    expect(withheldWorktrees(syncWindowGraph.mock.calls[2])).toEqual([
      'repo::/c-wt-0',
      'repo::/c-wt-2'
    ])
  })

  it('resends everything when the first publication throws', async () => {
    const syncWindowGraph = vi.fn().mockRejectedValueOnce(new Error('ipc closed'))
    syncWindowGraph.mockResolvedValue({})
    startPartitionSync(makeTitledState('d', 3), syncWindowGraph)
    await flushGraphSync()
    expect(publishedWorktrees(syncWindowGraph.mock.calls[0])).toHaveLength(3)

    scheduleRuntimeGraphSync()
    await flushGraphSync()

    expect(publishedWorktrees(syncWindowGraph.mock.calls[1])).toEqual([
      'repo::/d-wt-0',
      'repo::/d-wt-1',
      'repo::/d-wt-2'
    ])
    expect(withheldWorktrees(syncWindowGraph.mock.calls[1])).toEqual([])
  })

  it('republishes worktrees main reports it dropped after acknowledging them', async () => {
    const syncWindowGraph = vi.fn().mockResolvedValue({})
    startPartitionSync(makeTitledState('e', 3), syncWindowGraph)
    await flushGraphSync()

    syncWindowGraph.mockResolvedValueOnce({ mobileSessionResyncWorktrees: ['repo::/e-wt-2'] })
    scheduleRuntimeGraphSync()
    await flushGraphSync()
    expect(withheldWorktrees(syncWindowGraph.mock.calls[1])).toHaveLength(3)

    // The resync reply schedules its own republish; no store change is needed.
    await flushGraphSync()

    expect(syncWindowGraph).toHaveBeenCalledTimes(3)
    expect(publishedWorktrees(syncWindowGraph.mock.calls[2])).toEqual(['repo::/e-wt-2'])
    expect(withheldWorktrees(syncWindowGraph.mock.calls[2])).toEqual([
      'repo::/e-wt-0',
      'repo::/e-wt-1'
    ])
  })

  it('drops a removed worktree from both the payload and the withheld list', async () => {
    const syncWindowGraph = vi.fn().mockResolvedValue({})
    const { setState } = startPartitionSync(makeTitledState('f', 3), syncWindowGraph)
    await flushGraphSync()

    setState(makeTitledState('f', 2))
    scheduleRuntimeGraphSync()
    await flushGraphSync()

    expect(publishedWorktrees(syncWindowGraph.mock.calls[1])).toEqual([])
    expect(withheldWorktrees(syncWindowGraph.mock.calls[1])).toEqual([
      'repo::/f-wt-0',
      'repo::/f-wt-1'
    ])
  })
})

const repo: Repo = {
  id: 'repo-1',
  path: '/Users/me/quirky',
  displayName: 'quirky',
  badgeColor: '#737373',
  addedAt: 1,
  hookSettings: { mode: 'auto', scripts: { setup: 'secret-setup', archive: '' } },
  gitUsername: 'me',
  repoIcon: { type: 'image', src: 'data:image/png;base64,AAAA', source: 'upload' }
}

describe("the sidebar's Project catalog in the window graph", () => {
  it('carries it once per change, without repo hooks, credentials or uploaded icons', async () => {
    const syncWindowGraph = graphSpy()
    const base = { repos: [repo], projects: [], projectHostSetups: [] }
    let state = emptyGraphState({ ...base, projectOrderBy: 'recent' })
    startGraphSync(() => state, syncWindowGraph)
    await flushGraphSync()

    expect(syncWindowGraph.mock.calls[0]?.[0].projectSectionCatalog).toEqual({
      repos: [
        {
          id: 'repo-1',
          displayName: 'quirky',
          path: '/Users/me/quirky',
          badgeColor: '#737373',
          addedAt: 1
        }
      ],
      projects: [{ id: 'repo:repo-1', displayName: 'quirky' }],
      setups: [
        {
          id: 'repo-1',
          projectId: 'repo:repo-1',
          hostId: 'local',
          repoId: 'repo-1',
          path: '/Users/me/quirky',
          displayName: 'quirky',
          setupMethod: 'legacy-repo'
        }
      ],
      projectOrderBy: 'recent'
    })

    scheduleRuntimeGraphSync()
    await flushGraphSync()
    expect(syncWindowGraph).toHaveBeenCalledTimes(2)
    expect(syncWindowGraph.mock.calls[1]?.[0]).not.toHaveProperty('projectSectionCatalog')

    state = emptyGraphState({ ...base, projectOrderBy: 'manual' })
    scheduleRuntimeGraphSync()
    await flushGraphSync()
    expect(syncWindowGraph.mock.calls[2]?.[0].projectSectionCatalog?.projectOrderBy).toBe('manual')
  })
})

describe('terminal group grid sizes in the window graph', () => {
  const state = emptyGraphState()

  it('republishes only when a refit changed a group grid', async () => {
    const syncWindowGraph = graphSpy()
    measured.sizes = {
      groups: { 'group-a': { cols: 63, rows: 60 } },
      singleGroupWorkspace: { cols: 130, rows: 60 }
    }
    startGraphSync(() => state, syncWindowGraph)
    await flushGraphSync()
    expect(syncWindowGraph.mock.calls[0]?.[0]).toMatchObject({
      terminalGroupGridSizes: { 'group-a': { cols: 63, rows: 60 } },
      singleGroupWorkspaceGridSize: { cols: 130, rows: 60 }
    })

    scheduleRuntimeGraphSyncIfGroupGridSizesChanged()
    await flushGraphSync()
    expect(syncWindowGraph).toHaveBeenCalledTimes(1)

    measured.sizes = {
      groups: { 'group-a': { cols: 66, rows: 60 } },
      singleGroupWorkspace: { cols: 130, rows: 60 }
    }
    scheduleRuntimeGraphSyncIfGroupGridSizesChanged()
    await flushGraphSync()
    expect(syncWindowGraph).toHaveBeenCalledTimes(2)
    expect(syncWindowGraph.mock.calls[1]?.[0].terminalGroupGridSizes).toEqual({
      'group-a': { cols: 66, rows: 60 }
    })
  })

  it('leaves the field out until a pane can be measured', async () => {
    const syncWindowGraph = graphSpy()
    measured.sizes = undefined
    startGraphSync(() => state, syncWindowGraph)
    await flushGraphSync()
    expect(syncWindowGraph.mock.calls[0]?.[0]).not.toHaveProperty('terminalGroupGridSizes')
  })
})
