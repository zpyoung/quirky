import { useCallback } from 'react'
import { useAppStore } from '@/store'
import {
  getWorkspaceKanbanReviewContext,
  getWorkspaceKanbanReviewStatus,
  getWorkspaceKanbanStatusUpdates
} from './workspace-kanban-review-status'
import { switchSortToManualAfterDrop } from './manual-sort-switch-toast'
import { resolveFullLaneDropIndex } from './workspace-kanban-filtered-drop-index'
import {
  buildManualOrderUpdatesForGroupDrop,
  shouldWriteManualOrderForGroupDrop,
  type WorktreeDragGroup
} from './worktree-manual-order'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../shared/worktree/types'
import type { WorktreeMetaBatchUpdate } from '../../store/slices/worktree-helpers'
import type { WorktreeManualOrderCatalog } from './worktree-manual-order-catalog'
import { isWorkspaceStatusAllowedOnHost } from '@/store/host-workspace-status-columns'

type LaneView = { items: readonly Worktree[] }

export function useWorkspaceKanbanWorktreeActions(args: {
  boardDragGroups: readonly WorktreeDragGroup[]
  laneFullWorktreeIds: ReadonlyMap<string, readonly string[]>
  laneViews: ReadonlyMap<string, LaneView>
  maybeSyncTaskStatuses: (worktreeIds: readonly string[], status: WorkspaceStatus) => void
  sortBy: ReturnType<typeof useAppStore.getState>['sortBy']
  updateWorktreeMeta: ReturnType<typeof useAppStore.getState>['updateWorktreeMeta']
  updateWorktreesMeta: ReturnType<typeof useAppStore.getState>['updateWorktreesMeta']
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  worktreeById: ReadonlyMap<string, Worktree>
  manualOrderCatalog: WorktreeManualOrderCatalog
  worktreesByStatus: ReadonlyMap<string, readonly Worktree[]>
}) {
  const getReviewContext = useCallback(
    () => getWorkspaceKanbanReviewContext(useAppStore.getState()),
    []
  )
  const recordInteraction = (): void => {
    useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
  }
  const getSourceStatusKeys = useCallback(
    (worktreeIds: readonly string[]): WorkspaceStatus[] =>
      worktreeIds.flatMap((worktreeId) => {
        const worktree = args.worktreeById.get(worktreeId)
        return worktree
          ? [getWorkspaceKanbanReviewStatus(worktree, args.workspaceStatuses, getReviewContext())]
          : []
      }),
    [args.workspaceStatuses, args.worktreeById, getReviewContext]
  )
  const shouldWriteDropManualOrder = useCallback(
    (worktreeIds: readonly string[], status: WorkspaceStatus): boolean =>
      shouldWriteManualOrderForGroupDrop({
        sortBy: args.sortBy,
        sourceGroupKeys: getSourceStatusKeys(worktreeIds),
        targetGroupKey: status
      }),
    [args.sortBy, getSourceStatusKeys]
  )
  const applyBoardUpdates = useCallback(
    async (updates: WorktreeMetaBatchUpdate[], status: WorkspaceStatus) => {
      const ordinary = updates.filter((entry) => !entry.updates.workspaceStatusReviewOverride)
      const overrides = updates.filter((entry) => entry.updates.workspaceStatusReviewOverride)
      const movedIds = ordinary
        .filter((entry) => entry.updates.workspaceStatus !== undefined)
        .map((entry) => entry.worktreeId)
      await Promise.all([
        ...(ordinary.length > 0 ? [args.updateWorktreesMeta(ordinary)] : []),
        ...overrides.map(async (entry) => {
          const result = await args.updateWorktreeMeta(entry.worktreeId, entry.updates, {
            executionHostId: entry.executionHostId
          })
          if (result.ok) {
            movedIds.push(entry.worktreeId)
          }
        })
      ])
      if (movedIds.length > 0) {
        args.maybeSyncTaskStatuses(movedIds, status)
      }
    },
    [args]
  )
  const moveWorktreeToStatus = useCallback(
    async (worktreeId: string, status: WorkspaceStatus) => {
      const current = args.worktreeById.get(worktreeId)
      if (!current || !isWorkspaceStatusAllowedOnHost(useAppStore.getState(), current, status)) {
        return
      }
      const updates = getWorkspaceKanbanStatusUpdates(
        current,
        status,
        args.workspaceStatuses,
        getReviewContext()
      )
      if (Object.keys(updates).length === 0) {
        return
      }
      recordInteraction()
      const result = await args.updateWorktreeMeta(worktreeId, updates, {
        executionHostId: current.hostId ?? 'local'
      })
      if (result.ok) {
        args.maybeSyncTaskStatuses([worktreeId], status)
      }
    },
    [args, getReviewContext]
  )
  const moveWorktreesToStatus = useCallback(
    async (worktreeIds: readonly string[], status: WorkspaceStatus) => {
      const updates: WorktreeMetaBatchUpdate[] = []
      for (const worktreeId of worktreeIds) {
        const current = args.worktreeById.get(worktreeId)
        if (!current || !isWorkspaceStatusAllowedOnHost(useAppStore.getState(), current, status)) {
          continue
        }
        const statusUpdates = getWorkspaceKanbanStatusUpdates(
          current,
          status,
          args.workspaceStatuses,
          getReviewContext()
        )
        if (Object.keys(statusUpdates).length === 0) {
          continue
        }
        updates.push({
          worktreeId,
          updates: statusUpdates,
          executionHostId: current.hostId ?? 'local'
        })
      }
      if (updates.length === 0) {
        return
      }
      recordInteraction()
      await applyBoardUpdates(updates, status)
    },
    [args, applyBoardUpdates, getReviewContext]
  )
  const dropWorktreesInStatus = useCallback(
    async (requestedDrop: {
      worktreeIds: readonly string[]
      status: WorkspaceStatus
      dropIndex: number
      writeManualOrder?: boolean
    }) => {
      // Cards that can't take this status (another paired host's column) aren't re-ranked either.
      const state = useAppStore.getState()
      const worktreeIds = requestedDrop.worktreeIds.filter((worktreeId) => {
        const current = args.worktreeById.get(worktreeId)
        return current && isWorkspaceStatusAllowedOnHost(state, current, requestedDrop.status)
      })
      if (worktreeIds.length === 0) {
        return
      }
      const drop = { ...requestedDrop, worktreeIds }
      const updates: WorktreeMetaBatchUpdate[] = []
      const writeManualOrder =
        drop.writeManualOrder ?? shouldWriteDropManualOrder(drop.worktreeIds, drop.status)
      const order = writeManualOrder
        ? buildManualOrderUpdatesForGroupDrop({
            groups: args.boardDragGroups,
            targetGroupKey: drop.status,
            draggedIds: drop.worktreeIds,
            dropIndex: drop.dropIndex,
            now: Date.now(),
            rankByWorktreeId: args.manualOrderCatalog.rankByWorktreeId,
            allWorktreeIds: args.manualOrderCatalog.orderedIds
          })
        : { changed: false, updates: new Map<string, { manualOrder: number }>() }
      for (const worktreeId of drop.worktreeIds) {
        const current = args.worktreeById.get(worktreeId)
        if (!current) {
          continue
        }
        const next: Partial<WorktreeMeta> = getWorkspaceKanbanStatusUpdates(
          current,
          drop.status,
          args.workspaceStatuses,
          getReviewContext()
        )
        updates.push({
          worktreeId,
          updates: next,
          executionHostId: current.hostId ?? 'local'
        })
      }
      for (const [worktreeId, manualOrder] of order.updates) {
        const entry = updates.find((candidate) => candidate.worktreeId === worktreeId)
        if (entry) {
          entry.updates = { ...entry.updates, ...manualOrder }
          continue
        }
        const current = args.worktreeById.get(worktreeId)
        if (current) {
          updates.push({
            worktreeId,
            updates: manualOrder,
            executionHostId: current.hostId ?? 'local'
          })
        }
      }
      const changed = updates.filter((entry) => Object.keys(entry.updates).length > 0)
      if (changed.length === 0) {
        return
      }
      if (writeManualOrder && order.changed) {
        switchSortToManualAfterDrop()
      }
      recordInteraction()
      await applyBoardUpdates(changed, drop.status)
    },
    [args, applyBoardUpdates, getReviewContext, shouldWriteDropManualOrder]
  )
  const dropPointerDraggedWorktreesInStatus = useCallback(
    (drop: { worktreeIds: readonly string[]; status: WorkspaceStatus; dropIndex: number }) => {
      return dropWorktreesInStatus({
        ...drop,
        dropIndex: resolveFullLaneDropIndex({
          fullLaneIds: args.laneFullWorktreeIds.get(drop.status) ?? [],
          renderedIds: (args.laneViews.get(drop.status)?.items ?? []).map((item) => item.id),
          filteredDropIndex: drop.dropIndex
        })
      })
    },
    [args.laneFullWorktreeIds, args.laneViews, dropWorktreesInStatus]
  )
  const dropWorktreesAtEndOfStatus = useCallback(
    (worktreeIds: readonly string[], status: WorkspaceStatus) => {
      return dropWorktreesInStatus({
        worktreeIds,
        status,
        dropIndex: args.worktreesByStatus.get(status)?.length ?? 0,
        writeManualOrder: args.sortBy === 'manual'
      })
    },
    [args.sortBy, args.worktreesByStatus, dropWorktreesInStatus]
  )
  const pinWorktree = useCallback(
    (worktreeId: string) => {
      const current = args.worktreeById.get(worktreeId)
      if (!current || current.isPinned) {
        return
      }
      void args.updateWorktreeMeta(
        worktreeId,
        { isPinned: true },
        { executionHostId: current.hostId ?? 'local' }
      )
    },
    [args]
  )
  const pinWorktrees = useCallback(
    (worktreeIds: readonly string[]) => {
      const updates: WorktreeMetaBatchUpdate[] = []
      for (const worktreeId of worktreeIds) {
        const current = args.worktreeById.get(worktreeId)
        if (current && !current.isPinned) {
          updates.push({
            worktreeId,
            updates: { isPinned: true },
            executionHostId: current.hostId ?? 'local'
          })
        }
      }
      if (updates.length > 0) {
        recordInteraction()
        void args.updateWorktreesMeta(updates)
      }
    },
    [args]
  )
  return {
    dropPointerDraggedWorktreesInStatus,
    dropWorktreesAtEndOfStatus,
    moveWorktreeToStatus,
    moveWorktreesToStatus,
    pinWorktree,
    pinWorktrees,
    shouldWriteDropManualOrder
  }
}
