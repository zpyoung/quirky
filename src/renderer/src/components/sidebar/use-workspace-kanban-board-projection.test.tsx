// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review-cache-identity'
import { getGitHubPRCacheKey } from '../../../../shared/github/github-cache-key'
import type { HostedReviewInfo } from '../../../../shared/hosted-review'
import {
  DEFAULT_WORKSPACE_STATUSES,
  getWorkspaceStatusGroupKey
} from '../../../../shared/workspace-statuses'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { makeRepo, makeWorktree } from '../worktree-jump-palette-test-fixtures'
import { useWorkspaceKanbanBoardProjection } from './use-workspace-kanban-board-projection'
import { useWorkspaceKanbanWorktreeActions } from './use-workspace-kanban-worktree-actions'
import { useWorktreeStatusMutations } from './worktree-list/drag/use-status-mutations'
import { useSidebarWorktreeFilters } from './worktree-list/listing/use-filters'
import { useWorktreeContextMenuCommands } from './use-worktree-context-menu-commands'
import { useVisibleReviewRefreshReporting } from '@/app-shell/use-visible-review-refresh-reporting'
import { useVisibleHostedReviewRefresh } from '@/app-shell/use-visible-hosted-review-refresh'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'

const initialState = useAppStore.getInitialState()
const repo = makeRepo()
const workspace = makeWorktree('digest', 'Daily digest', {
  branch: 'refs/heads/feat-daily-digest',
  workspaceStatus: 'in-progress',
  linkedPR: 7
})
const repoMap = new Map([[repo.id, repo]])
const hostedKey = getHostedReviewCacheKey(
  repo.path,
  'feat-daily-digest',
  null,
  repo.id,
  repo.connectionId,
  repo.executionHostId,
  true
)
const prKey = getGitHubPRCacheKey(
  repo.path,
  repo.id,
  'feat-daily-digest',
  null,
  repo.connectionId,
  repo.executionHostId,
  true
)
const mergedReview: HostedReviewInfo = {
  provider: 'github',
  number: 7,
  title: 'Daily digest',
  state: 'merged',
  url: 'https://github.com/example/repo/pull/7',
  status: 'success',
  updatedAt: '',
  mergeable: 'MERGEABLE',
  headSha: workspace.head
}

function useBoard() {
  return useWorkspaceKanbanBoardProjection({
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    allWorktrees: [workspace],
    filterState: useSidebarWorktreeFilters().filterState,
    open: true,
    repoMap,
    sortBy: 'smart',
    workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
  })
}

const syncTaskStatuses = vi.fn()
const updateMeta = vi.fn<ReturnType<typeof useAppStore.getState>['updateWorktreeMeta']>(
  (worktreeId, updates) => {
    useAppStore.setState((state) => ({
      worktreesByRepo: {
        [repo.id]: state.worktreesByRepo[repo.id].map((worktree) =>
          worktree.id === worktreeId ? { ...worktree, ...updates } : worktree
        )
      }
    }))
    return Promise.resolve({ ok: true as const })
  }
)
const updateBatch = vi.fn<ReturnType<typeof useAppStore.getState>['updateWorktreesMeta']>(
  async (updates) => {
    for (const entry of updates) {
      await updateMeta(entry.worktreeId, entry.updates, { executionHostId: entry.executionHostId })
    }
  }
)

function useBoardActions() {
  const worktrees = useAppStore((state) => state.worktreesByRepo[repo.id])
  const board = useWorkspaceKanbanBoardProjection({
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    allWorktrees: worktrees,
    filterState: useSidebarWorktreeFilters().filterState,
    open: true,
    repoMap,
    sortBy: 'smart',
    workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
  })
  const actions = useWorkspaceKanbanWorktreeActions({
    ...board,
    workspaceStatuses: DEFAULT_WORKSPACE_STATUSES,
    sortBy: 'smart',
    maybeSyncTaskStatuses: syncTaskStatuses,
    updateWorktreeMeta: updateMeta,
    updateWorktreesMeta: updateBatch,
    manualOrderCatalog: {
      orderedIds: worktrees.map((worktree) => worktree.id),
      rankByWorktreeId: new Map()
    }
  })
  const sidebarActions = useWorktreeStatusMutations({
    workspaceStatuses: DEFAULT_WORKSPACE_STATUSES,
    sortBy: 'smart',
    manualOrderCatalog: {
      orderedIds: worktrees.map((worktree) => worktree.id),
      rankByWorktreeId: new Map()
    }
  })
  const state = useAppStore.getState()
  const contextActions = useWorktreeContextMenuCommands({
    activeContextWorktrees: worktrees,
    batchDeleteWorktrees: [],
    createGroupDialogActiveRef: { current: false },
    createProjectGroup: state.createProjectGroup,
    folderWorkspaceId: null,
    getState: useAppStore.getState,
    isMultiContext: false,
    moveProjectToGroup: state.moveProjectToGroup,
    openTagsPopover: vi.fn(),
    openModal: state.openModal,
    repo,
    scopeRef: createRef<HTMLDivElement>(),
    setCreateGroupDialogOpen: vi.fn(),
    setMenuOpenState: vi.fn(),
    setWorkspaceUnreadByUser: state.setWorkspaceUnreadByUser,
    setWorktreesPinnedAndReveal: state.setWorktreesPinnedAndReveal,
    sleepableWorktrees: [],
    subtreeSleepableWorktrees: [],
    updateWorktreeMeta: updateMeta,
    validParentWorktreeId: null,
    worktree: worktrees[0],
    statusesForWorktree: () => DEFAULT_WORKSPACE_STATUSES
  })
  return { board, actions, sidebarActions, contextActions }
}

function cacheReview(review: HostedReviewInfo): void {
  useAppStore.setState({
    hostedReviewCache: {
      [hostedKey]: { data: review, fetchedAt: 1, linkedReviewHintKey: '' }
    }
  })
}

describe('Workspace board progress projection', () => {
  beforeEach(() => {
    useAppStore.setState(initialState, true)
    vi.clearAllMocks()
    useAppStore.setState({
      repos: [repo],
      worktreesByRepo: { [repo.id]: [workspace] },
      showSleepingWorkspaces: true,
      updateWorktreeMeta: updateMeta,
      updateWorktreesMeta: updateBatch
    })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialState, true)
  })

  it('reports the whole filtered board independently of search and clears demand on close or unmount', () => {
    const other = makeWorktree('api', 'API client')
    const hiddenRepo = { ...makeRepo(), id: 'hidden-repo' }
    const hidden = makeWorktree('hidden', 'Hidden job', { repoId: hiddenRepo.id })
    const worktrees = [workspace, other, hidden]
    useAppStore.setState({
      repos: [repo, hiddenRepo],
      worktreesByRepo: { [repo.id]: [workspace, other], [hiddenRepo.id]: [hidden] },
      filterRepoIds: [repo.id],
      visibleReviewCardWorktreeIds: ['sidebar-only']
    })
    const { result, rerender, unmount } = renderHook(
      ({ open }) =>
        useWorkspaceKanbanBoardProjection({
          activeWorktreeId: null,
          activeWorkspaceExecutionHostId: null,
          allWorktrees: worktrees,
          filterState: useSidebarWorktreeFilters().filterState,
          open,
          repoMap: new Map([
            [repo.id, repo],
            [hiddenRepo.id, hiddenRepo]
          ]),
          sortBy: 'smart',
          workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
        }),
      { initialProps: { open: true } }
    )
    const published = useAppStore.getState().visibleReviewBoardWorktreeIds
    expect(new Set(published)).toEqual(new Set([workspace.id, other.id]))
    act(() => result.current.search.setQuery('digest'))
    expect(result.current.renderedBoardWorktrees).toEqual([workspace])
    expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toBe(published)
    act(() => cacheReview(mergedReview))
    expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toEqual([other.id])
    rerender({ open: false })
    expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toEqual([])
    rerender({ open: true })
    expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toEqual([other.id])
    unmount()
    expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toEqual([])
    expect(useAppStore.getState().visibleReviewCardWorktreeIds).toEqual(['sidebar-only'])
  })

  it('publishes only changeable lanes in display order and keeps reorders stable', () => {
    const working = makeWorktree('z-working', 'Working', {
      workspaceStatus: 'in-progress',
      smartTier: 'working',
      smartAt: 1
    })
    const resting = makeWorktree('a-resting', 'Resting', {
      workspaceStatus: 'in-progress',
      lastActivityAt: 100
    })
    const review = makeWorktree('review', 'Review', { workspaceStatus: 'in-review' })
    const todo = makeWorktree('todo', 'Todo', { workspaceStatus: 'todo' })
    const done = makeWorktree('done', 'Done', { workspaceStatus: 'completed' })
    const worktrees = [todo, resting, workspace, done, review, working]
    useAppStore.setState({ worktreesByRepo: { [repo.id]: worktrees } })
    cacheReview(mergedReview)
    const { result, rerender } = renderHook(
      ({ items }) =>
        useWorkspaceKanbanBoardProjection({
          activeWorktreeId: null,
          activeWorkspaceExecutionHostId: null,
          allWorktrees: items,
          filterState: useSidebarWorktreeFilters().filterState,
          open: true,
          repoMap,
          sortBy: 'smart',
          workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
        }),
      { initialProps: { items: worktrees } }
    )
    expect(result.current.worktreesByStatus.get('completed')).toEqual(
      expect.arrayContaining([workspace, done])
    )
    expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toEqual([
      working.id,
      resting.id,
      review.id,
      todo.id
    ])

    const reordered = worktrees.map((worktree) =>
      worktree.id === resting.id
        ? { ...worktree, smartTier: 'needs-you' as const, smartAt: 2 }
        : worktree
    )
    rerender({ items: reordered })
    expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toEqual([
      resting.id,
      working.id,
      review.id,
      todo.id
    ])
    const published = useAppStore.getState().visibleReviewBoardWorktreeIds
    rerender({ items: [...reordered] })
    act(() => cacheReview({ ...mergedReview, title: 'Updated title' }))
    expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toBe(published)
  })

  it('discovers a sleeping workspace’s merged review with only the board open', async () => {
    const originalApi = Object.getOwnPropertyDescriptor(window, 'api')
    const readReview = vi.fn(async () => ({ ...mergedReview, provider: 'gitlab' as const }))
    const reportVisible = vi.fn(async () => {})
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        runtime: localRuntimeApi({ 'hostedReview.forBranch': readReview }),
        gh: { reportVisiblePRRefreshCandidates: reportVisible }
      }
    })
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const sleeping = { ...workspace, linkedPR: null, linkedGitLabMR: 7 }
    useAppStore.setState({
      settings: null,
      activeWorktreeId: null,
      rightSidebarOpen: false,
      visibleReviewCardWorktreeIds: [],
      worktreesByRepo: { [repo.id]: [sleeping] },
      tabsByWorktree: {},
      ptyIdsByTabId: {},
      browserTabsByWorktree: {},
      unifiedTabsByWorktree: {},
      hostedReviewCache: {},
      prCache: {}
    })
    try {
      const { result, unmount } = renderHook(() => {
        const worktrees = useAppStore((state) => state.worktreesByRepo[repo.id])
        const board = useWorkspaceKanbanBoardProjection({
          activeWorktreeId: null,
          activeWorkspaceExecutionHostId: null,
          allWorktrees: worktrees,
          filterState: useSidebarWorktreeFilters().filterState,
          open: true,
          repoMap,
          sortBy: 'smart',
          workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
        })
        useVisibleReviewRefreshReporting()
        useVisibleHostedReviewRefresh({ enabled: true })
        return board
      })
      await waitFor(() =>
        expect(result.current.worktreesByStatus.get('completed')).toEqual([sleeping])
      )
      expect(readReview).toHaveBeenCalledOnce()
      expect(useAppStore.getState().hostedReviewCache[hostedKey]?.data?.state).toBe('merged')
      expect(useAppStore.getState().worktreesByRepo[repo.id][0].workspaceStatus).toBe('in-progress')
      unmount()
      expect(useAppStore.getState().visibleReviewBoardWorktreeIds).toEqual([])
      expect(useAppStore.getState().visibleReviewWorktreeIds).toEqual([])
    } finally {
      cleanup()
      vi.restoreAllMocks()
      if (originalApi) {
        Object.defineProperty(window, 'api', originalApi)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  })

  it('moves a merged workspace, its search result and its drag group to Done on cache refresh', () => {
    const { result } = renderHook(useBoard)
    expect(result.current.worktreesByStatus.get('in-progress')).toEqual([workspace])

    act(() => cacheReview(mergedReview))
    act(() => result.current.search.setQuery('digest'))

    expect(result.current.search.matchingWorktreeIds).toEqual(
      new Set([getWorktreeHostIdentity(workspace)])
    )
    expect(result.current.worktreesByStatus.get('in-progress')).toEqual([])
    expect(result.current.worktreesByStatus.get('completed')).toEqual([workspace])
    expect(result.current.laneFullWorktreeIds.get('completed')).toEqual([workspace.id])
    expect(result.current.laneViews.get('completed')?.items).toEqual([workspace])
    expect(
      result.current.boardDragGroups.find((group) => group.key === 'completed')?.worktreeIds
    ).toEqual([workspace.id])
    expect(result.current.boardWorktrees.map(getWorktreeHostIdentity)).toEqual([
      getWorktreeHostIdentity(workspace)
    ])
    expect(useAppStore.getState().worktreesByRepo[repo.id][0].workspaceStatus).toBe('in-progress')
  })

  it.each([
    'single',
    'batch',
    'pointer drop',
    'native drop',
    'sidebar single',
    'sidebar batch',
    'sidebar status drop',
    'sidebar board drop',
    'context menu'
  ] as const)('honors a %s move out of projected Done', async (method) => {
    const targetStatus =
      method === 'sidebar single' ||
      method === 'sidebar batch' ||
      method === 'sidebar status drop' ||
      method === 'context menu'
        ? 'todo'
        : 'in-progress'
    cacheReview(mergedReview)
    const { result } = renderHook(useBoardActions)
    expect(result.current.board.worktreesByStatus.get('completed')).toHaveLength(1)
    expect(result.current.actions.shouldWriteDropManualOrder([workspace.id], 'completed')).toBe(
      true
    )
    expect(result.current.actions.shouldWriteDropManualOrder([workspace.id], 'in-progress')).toBe(
      false
    )

    await act(async () => {
      if (method === 'single') {
        await result.current.actions.moveWorktreeToStatus(workspace.id, 'in-progress')
      } else if (method === 'batch') {
        await result.current.actions.moveWorktreesToStatus([workspace.id], 'in-progress')
      } else if (method === 'pointer drop') {
        await result.current.actions.dropPointerDraggedWorktreesInStatus({
          worktreeIds: [workspace.id],
          status: 'in-progress',
          dropIndex: 0
        })
      } else if (method === 'native drop') {
        await result.current.actions.dropWorktreesAtEndOfStatus([workspace.id], 'in-progress')
      } else if (method === 'sidebar single') {
        result.current.sidebarActions.moveWorktreeToStatus(workspace.id, targetStatus)
      } else if (method === 'sidebar batch') {
        result.current.sidebarActions.moveWorktreesToStatus([workspace.id], targetStatus)
      } else if (method === 'context menu') {
        result.current.contextActions.handleAssignWorkspaceStatus(targetStatus)
      } else {
        const drop = {
          worktreeIds: [workspace.id],
          status: targetStatus,
          dropIndex: 0,
          groups:
            method === 'sidebar board drop'
              ? result.current.board.boardDragGroups
              : DEFAULT_WORKSPACE_STATUSES.map(({ id }) => ({
                  key: getWorkspaceStatusGroupKey(id),
                  worktreeIds: id === 'in-progress' ? [workspace.id] : []
                }))
        }
        if (method === 'sidebar board drop') {
          result.current.sidebarActions.dropWorktreesOnWorkspaceBoard(drop)
        } else {
          result.current.sidebarActions.moveWorktreesToStatusAtIndex(drop)
        }
      }
    })

    expect(updateMeta).toHaveBeenCalledWith(
      workspace.id,
      expect.objectContaining({
        workspaceStatus: targetStatus,
        workspaceStatusReviewOverride: expect.any(String)
      }),
      { executionHostId: 'local' }
    )
    expect(result.current.board.worktreesByStatus.get('completed')).toEqual([])
    expect(result.current.board.worktreesByStatus.get(targetStatus)).toHaveLength(1)
    if (method === 'sidebar status drop') {
      expect(updateMeta).toHaveBeenCalledWith(
        workspace.id,
        expect.objectContaining({ manualOrder: expect.any(Number) }),
        { executionHostId: 'local' }
      )
    }
    if (!method.startsWith('sidebar') && method !== 'context menu') {
      expect(syncTaskStatuses).toHaveBeenCalledWith([workspace.id], 'in-progress')
    }

    act(() => cacheReview({ ...mergedReview, title: 'Updated title', status: 'pending' }))
    expect(result.current.board.worktreesByStatus.get(targetStatus)).toHaveLength(1)

    await act(async () => result.current.actions.moveWorktreeToStatus(workspace.id, 'todo'))
    expect(result.current.board.worktreesByStatus.get('todo')).toHaveLength(1)
    expect(useAppStore.getState().worktreesByRepo[repo.id][0].linkedPR).toBe(7)

    act(() => cacheReview({ ...mergedReview, number: 8 }))
    act(() =>
      useAppStore.setState((state) => ({
        worktreesByRepo: {
          [repo.id]: state.worktreesByRepo[repo.id].map((worktree) => ({
            ...worktree,
            linkedPR: 8
          }))
        }
      }))
    )
    expect(result.current.board.worktreesByStatus.get('completed')).toHaveLength(1)
  })

  it.each(['single', 'batch', 'status drop', 'context menu'] as const)(
    'persists a sidebar %s move from saved In progress to Done despite the board projection',
    async (method) => {
      cacheReview(mergedReview)
      const { result } = renderHook(useBoardActions)
      expect(useAppStore.getState().worktreesByRepo[repo.id][0].workspaceStatus).toBe('in-progress')
      expect(result.current.board.worktreesByStatus.get('completed')).toHaveLength(1)

      await act(async () => {
        if (method === 'single') {
          result.current.sidebarActions.moveWorktreeToStatus(workspace.id, 'completed')
        } else if (method === 'batch') {
          result.current.sidebarActions.moveWorktreesToStatus([workspace.id], 'completed')
        } else if (method === 'context menu') {
          result.current.contextActions.handleAssignWorkspaceStatus('completed')
        } else {
          result.current.sidebarActions.moveWorktreesToStatusAtIndex({
            worktreeIds: [workspace.id],
            status: 'completed',
            dropIndex: 0,
            groups: [
              { key: getWorkspaceStatusGroupKey('in-progress'), worktreeIds: [workspace.id] },
              { key: getWorkspaceStatusGroupKey('completed'), worktreeIds: [] }
            ]
          })
        }
      })

      expect(updateMeta).toHaveBeenCalledWith(
        workspace.id,
        expect.objectContaining({ workspaceStatus: 'completed' }),
        { executionHostId: 'local' }
      )
      expect(useAppStore.getState().worktreesByRepo[repo.id][0].workspaceStatus).toBe('completed')
      if (method === 'status drop') {
        expect(updateMeta).toHaveBeenCalledWith(
          workspace.id,
          expect.objectContaining({ manualOrder: expect.any(Number) }),
          { executionHostId: 'local' }
        )
      }
      expect(result.current.board.worktreesByStatus.get('completed')).toHaveLength(1)
      expect(syncTaskStatuses).not.toHaveBeenCalled()
    }
  )

  it('keeps a sidebar assignment to the saved lane a no-op even when the board shows Done', async () => {
    cacheReview(mergedReview)
    const { result } = renderHook(useBoardActions)

    await act(async () => {
      result.current.sidebarActions.moveWorktreeToStatus(workspace.id, 'in-progress')
      result.current.sidebarActions.moveWorktreesToStatus([workspace.id], 'in-progress')
      result.current.contextActions.handleAssignWorkspaceStatus('in-progress')
    })

    expect(updateMeta).not.toHaveBeenCalled()
    expect(updateBatch).not.toHaveBeenCalled()
    expect(result.current.board.worktreesByStatus.get('completed')).toHaveLength(1)
  })

  it.each(['single', 'batch', 'drop'] as const)(
    'does not sync a linked task when a %s move out of Done fails',
    async (method) => {
      cacheReview(mergedReview)
      updateMeta.mockResolvedValueOnce({ ok: false, error: 'Update the remote runtime' })
      const { result } = renderHook(useBoardActions)
      await act(async () => {
        if (method === 'single') {
          await result.current.actions.moveWorktreeToStatus(workspace.id, 'in-progress')
        } else if (method === 'batch') {
          await result.current.actions.moveWorktreesToStatus([workspace.id], 'in-progress')
        } else {
          await result.current.actions.dropWorktreesAtEndOfStatus([workspace.id], 'in-progress')
        }
      })
      expect(syncTaskStatuses).not.toHaveBeenCalled()
      expect(result.current.board.worktreesByStatus.get('completed')).toHaveLength(1)
    }
  )

  it('does not create a manual override when a merged card is dropped in Done', async () => {
    cacheReview(mergedReview)
    const { result } = renderHook(useBoardActions)
    await act(async () =>
      result.current.actions.dropWorktreesAtEndOfStatus([workspace.id], 'completed')
    )
    expect(updateMeta).not.toHaveBeenCalled()
    expect(updateBatch).not.toHaveBeenCalled()
    expect(syncTaskStatuses).not.toHaveBeenCalled()
    expect(result.current.board.worktreesByStatus.get('completed')).toHaveLength(1)
  })

  it.each(['pointer', 'sidebar to board'] as const)(
    'only writes order for a %s reorder inside projected Done, without syncing the task',
    async (method) => {
      const sibling = makeWorktree('finished', 'Finished', { workspaceStatus: 'completed' })
      useAppStore.setState({ worktreesByRepo: { [repo.id]: [workspace, sibling] } })
      cacheReview(mergedReview)
      const { result } = renderHook(useBoardActions)
      const ids = result.current.board.laneFullWorktreeIds.get('completed') ?? []
      const dropIndex = ids[0] === workspace.id ? ids.length : 0

      await act(async () => {
        const drop = { worktreeIds: [workspace.id], status: 'completed', dropIndex }
        if (method === 'pointer') {
          await result.current.actions.dropPointerDraggedWorktreesInStatus(drop)
        } else {
          result.current.sidebarActions.dropWorktreesOnWorkspaceBoard({
            ...drop,
            groups: result.current.board.boardDragGroups
          })
        }
      })

      expect(updateBatch).toHaveBeenCalled()
      expect(updateMeta).toHaveBeenCalled()
      for (const [, updates] of updateMeta.mock.calls) {
        expect(updates).toHaveProperty('manualOrder')
        expect(updates).not.toHaveProperty('workspaceStatus')
        expect(updates).not.toHaveProperty('workspaceStatusReviewOverride')
      }
      expect(useAppStore.getState().worktreesByRepo[repo.id][0].workspaceStatus).toBe('in-progress')
      expect(syncTaskStatuses).not.toHaveBeenCalled()
    }
  )

  it.each(['in-progress', 'in-review', 'todo'])(
    'projects a current merged review from the saved %s lane',
    (workspaceStatus) => {
      cacheReview(mergedReview)
      const worktree = { ...workspace, workspaceStatus }
      useAppStore.setState({ worktreesByRepo: { [repo.id]: [worktree] } })
      const { result } = renderHook(() =>
        useWorkspaceKanbanBoardProjection({
          activeWorktreeId: null,
          activeWorkspaceExecutionHostId: null,
          allWorktrees: [worktree],
          filterState: useSidebarWorktreeFilters().filterState,
          open: true,
          repoMap,
          sortBy: 'smart',
          workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
        })
      )
      expect(result.current.worktreesByStatus.get('completed')).toEqual([worktree])
    }
  )

  it.each([
    { label: 'new commits after merge', review: { ...mergedReview, headSha: 'old-head' } },
    { label: 'missing head evidence', review: { ...mergedReview, headSha: undefined } },
    { label: 'another linked PR', review: { ...mergedReview, number: 8 } },
    { label: 'closed without merging', review: { ...mergedReview, state: 'closed' as const } },
    { label: 'open review', review: { ...mergedReview, state: 'open' as const } },
    { label: 'unsupported provider', review: { ...mergedReview, provider: 'unsupported' as const } }
  ])('does not claim Done for $label', ({ review }) => {
    cacheReview(review)
    const { result } = renderHook(useBoard)
    expect(result.current.worktreesByStatus.get('in-progress')).toEqual([workspace])
    expect(result.current.worktreesByStatus.get('completed')).toEqual([])
  })

  it.each([true, false])(
    'uses each host’s own review when repository ids collide (local first: %s)',
    (localFirst) => {
      const local = { ...workspace, hostId: 'local' as const }
      const paired = { ...workspace, hostId: 'runtime:paired' as const }
      const pairedRepo = { ...repo, executionHostId: 'runtime:paired' as const }
      const repos = localFirst ? [repo, pairedRepo] : [pairedRepo, repo]
      const pairedKey = getHostedReviewCacheKey(
        pairedRepo.path,
        'feat-daily-digest',
        null,
        pairedRepo.id,
        pairedRepo.connectionId,
        pairedRepo.executionHostId,
        true
      )
      useAppStore.setState({
        repos,
        worktreesByRepo: { [repo.id]: [local, paired] },
        hostedReviewCache: {
          [hostedKey]: { data: mergedReview, fetchedAt: 1, linkedReviewHintKey: '' },
          [pairedKey]: {
            data: { ...mergedReview, state: 'open' },
            fetchedAt: 1,
            linkedReviewHintKey: ''
          }
        }
      })
      const { result } = renderHook(() =>
        useWorkspaceKanbanBoardProjection({
          activeWorktreeId: null,
          activeWorkspaceExecutionHostId: null,
          allWorktrees: [local, paired],
          filterState: useSidebarWorktreeFilters().filterState,
          open: true,
          repoMap: new Map(repos.map((item) => [item.id, item])),
          sortBy: 'smart',
          workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
        })
      )
      expect(result.current.worktreesByStatus.get('completed')).toEqual([local])
      expect(result.current.worktreesByStatus.get('in-progress')).toEqual([paired])
    }
  )

  it('accepts a merged GitLab review with current-head evidence', () => {
    const worktree = { ...workspace, linkedPR: null, linkedGitLabMR: 7 }
    useAppStore.setState({ worktreesByRepo: { [repo.id]: [worktree] } })
    cacheReview({ ...mergedReview, provider: 'gitlab' })
    const { result } = renderHook(() =>
      useWorkspaceKanbanBoardProjection({
        activeWorktreeId: null,
        activeWorkspaceExecutionHostId: null,
        allWorktrees: [worktree],
        filterState: useSidebarWorktreeFilters().filterState,
        open: true,
        repoMap,
        sortBy: 'smart',
        workspaceStatuses: DEFAULT_WORKSPACE_STATUSES
      })
    )
    expect(result.current.worktreesByStatus.get('completed')).toEqual([worktree])
  })

  it('uses legacy PR cache proof, including a head confirmed contained in the merge', () => {
    useAppStore.setState({
      prCache: {
        [prKey]: {
          data: {
            number: 7,
            title: 'Daily digest',
            state: 'merged',
            url: mergedReview.url,
            checksStatus: 'success',
            updatedAt: '',
            mergeable: 'MERGEABLE',
            headSha: 'merge-tip',
            confirmedContainedHeadOid: workspace.head
          },
          fetchedAt: 1
        }
      }
    })
    const { result } = renderHook(useBoard)
    expect(result.current.worktreesByStatus.get('completed')).toEqual([workspace])
  })

  it('does not project local work into a Done column offered only to a paired host', () => {
    cacheReview(mergedReview)
    useAppStore.setState({
      workspaceStatuses: DEFAULT_WORKSPACE_STATUSES.filter((status) => status.id !== 'completed'),
      hostWorkspaceStatuses: { paired: [{ id: 'completed', label: 'Done on paired host' }] }
    })
    const { result } = renderHook(useBoard)
    expect(result.current.worktreesByStatus.get('completed')).toEqual([])
    expect(result.current.worktreesByStatus.get('in-progress')).toEqual([workspace])

    act(() => useAppStore.setState({ workspaceStatuses: [...DEFAULT_WORKSPACE_STATUSES] }))
    expect(result.current.worktreesByStatus.get('completed')).toEqual([workspace])
  })

  it('leaves custom lanes and boards without Done alone', () => {
    cacheReview(mergedReview)
    const worktree = { ...workspace, workspaceStatus: 'waiting-on-client' }
    useAppStore.setState({ worktreesByRepo: { [repo.id]: [worktree] } })
    const { result } = renderHook(() =>
      useWorkspaceKanbanBoardProjection({
        activeWorktreeId: null,
        activeWorkspaceExecutionHostId: null,
        allWorktrees: [worktree],
        filterState: useSidebarWorktreeFilters().filterState,
        open: true,
        repoMap,
        sortBy: 'smart',
        workspaceStatuses: [
          ...DEFAULT_WORKSPACE_STATUSES,
          { id: 'waiting-on-client', label: 'Waiting' }
        ]
      })
    )
    expect(result.current.worktreesByStatus.get('waiting-on-client')).toEqual([worktree])
    expect(result.current.worktreesByStatus.get('completed')).toEqual([])

    const withoutDone = DEFAULT_WORKSPACE_STATUSES.filter((status) => status.id !== 'completed')
    const { result: noDone } = renderHook(() =>
      useWorkspaceKanbanBoardProjection({
        activeWorktreeId: null,
        activeWorkspaceExecutionHostId: null,
        allWorktrees: [workspace],
        filterState: useSidebarWorktreeFilters().filterState,
        open: true,
        repoMap,
        sortBy: 'smart',
        workspaceStatuses: withoutDone
      })
    )
    expect(noDone.current.worktreesByStatus.get('in-progress')).toEqual([workspace])
  })
})
