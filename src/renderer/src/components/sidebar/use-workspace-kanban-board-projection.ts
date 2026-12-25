import { useEffect, useLayoutEffect, useMemo } from 'react'
import { useAppStore } from '@/store'
import { useVisibleWorkspaceKanbanWorktreeIds } from './use-visible-workspace-kanban-worktree-ids'
import { groupWorkspaceKanbanWorktrees } from './workspace-kanban-worktree-groups'
import { buildWorkspaceKanbanLaneViews } from './workspace-kanban-search'
import { useWorkspaceKanbanSearch } from './use-workspace-kanban-search'
import { registerWorkspaceKanbanSidebarDropGroups } from './workspace-kanban-sidebar-drop'
import { buildUnambiguousWorktreeIdIndex } from './worktree-unambiguous-id-index'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { WorktreeDragGroup } from './worktree-manual-order'
import type { useRepoMap } from '@/store/selectors'
import type { SidebarWorktreeFilters } from './worktree-list/listing/use-filters'

export function useWorkspaceKanbanBoardProjection(args: {
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  allWorktrees: readonly Worktree[]
  filterState: SidebarWorktreeFilters['filterState']
  open: boolean
  repoMap: ReturnType<typeof useRepoMap>
  sortBy: ReturnType<typeof useAppStore.getState>['sortBy']
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
}) {
  const { visibleWorktreeIds, activityHiddenCount } = useVisibleWorkspaceKanbanWorktreeIds({
    allWorktrees: args.allWorktrees,
    repoMap: args.repoMap,
    filterState: args.filterState,
    sortBy: args.sortBy
  })
  const repos = useAppStore((state) => state.repos)
  const prCache = useAppStore((state) => state.prCache)
  const hostedReviewCache = useAppStore((state) => state.hostedReviewCache)
  const localWorkspaceStatuses = useAppStore((state) => state.workspaceStatuses)
  const hostWorkspaceStatuses = useAppStore((state) => state.hostWorkspaceStatuses)
  const removedRuntimeEnvironmentIds = useAppStore((state) => state.removedRuntimeEnvironmentIds)
  const worktreesByStatus = useMemo(
    () =>
      groupWorkspaceKanbanWorktrees({
        worktrees: args.allWorktrees,
        visibleWorktreeIds,
        workspaceStatuses: args.workspaceStatuses,
        sortBy: args.sortBy,
        reviewContext: {
          repos,
          prCache,
          hostedReviewCache,
          workspaceStatuses: localWorkspaceStatuses,
          hostWorkspaceStatuses,
          removedRuntimeEnvironmentIds
        }
      }),
    [
      args.allWorktrees,
      args.sortBy,
      args.workspaceStatuses,
      hostedReviewCache,
      hostWorkspaceStatuses,
      localWorkspaceStatuses,
      prCache,
      repos,
      removedRuntimeEnvironmentIds,
      visibleWorktreeIds
    ]
  )
  const worktreeById = useMemo(
    () => buildUnambiguousWorktreeIdIndex(args.allWorktrees),
    [args.allWorktrees]
  )
  const boardWorktrees = useMemo(
    () => args.workspaceStatuses.flatMap((status) => worktreesByStatus.get(status.id) ?? []),
    [args.workspaceStatuses, worktreesByStatus]
  )
  const publishReviewWorktrees = useAppStore((state) => state.setVisibleReviewBoardWorktreeIds)
  const reviewWorktreeIds = useMemo(
    () => [
      ...new Set(
        ['in-progress', 'in-review', 'todo'].flatMap((status) =>
          (worktreesByStatus.get(status) ?? []).map((worktree) => worktree.id)
        )
      )
    ],
    [worktreesByStatus]
  )
  useEffect(() => {
    publishReviewWorktrees(args.open ? reviewWorktreeIds : [])
  }, [args.open, publishReviewWorktrees, reviewWorktreeIds])
  useEffect(() => () => publishReviewWorktrees([]), [publishReviewWorktrees])
  const boardDragGroups = useMemo<WorktreeDragGroup[]>(
    () =>
      args.workspaceStatuses.map((status) => ({
        key: status.id,
        worktreeIds: (worktreesByStatus.get(status.id) ?? []).map((worktree) => worktree.id)
      })),
    [args.workspaceStatuses, worktreesByStatus]
  )
  useLayoutEffect(() => {
    if (!args.open) {
      return
    }
    return registerWorkspaceKanbanSidebarDropGroups(boardDragGroups)
  }, [args.open, boardDragGroups])
  const laneFullWorktreeIds = useMemo(
    () => new Map(boardDragGroups.map((group) => [group.key, group.worktreeIds])),
    [boardDragGroups]
  )
  const search = useWorkspaceKanbanSearch({
    open: args.open,
    worktrees: boardWorktrees,
    repoMap: args.repoMap
  })
  const laneViews = useMemo(
    () =>
      buildWorkspaceKanbanLaneViews({
        worktreesByStatus,
        matchingWorktreeIds: search.matchingWorktreeIds
      }),
    [search.matchingWorktreeIds, worktreesByStatus]
  )
  const renderedBoardWorktrees = useMemo(
    () =>
      search.matchingWorktreeIds
        ? boardWorktrees.filter((worktree) =>
            search.matchingWorktreeIds?.has(getWorktreeHostIdentity(worktree))
          )
        : boardWorktrees,
    [boardWorktrees, search.matchingWorktreeIds]
  )
  const activeWorktreeIdentity = args.activeWorktreeId
    ? composeWorktreeHostIdentity(
        args.activeWorkspaceExecutionHostId ?? undefined,
        args.activeWorktreeId
      )
    : null
  return {
    activeWorktreeIdentity,
    activityHiddenCount,
    boardDragGroups,
    boardWorktrees,
    laneFullWorktreeIds,
    laneViews,
    renderedBoardWorktrees,
    search,
    worktreeById,
    worktreesByStatus
  }
}
