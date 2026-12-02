import { useCallback } from 'react'
import { useAppStore } from '@/store'
import type { WorktreeGroupBy } from '../../../../../shared/sidebar-list/row-types'
import type {
  WorkspaceRowFilters,
  WorkspaceViewFilters
} from '../../../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewSortBy } from '../../../../../shared/workspace-view/workspace-view-ui'
import { applyAllViewFilterPatch, setWindowViewDraft } from './workspace-view-actions'
import { useWindowWorkspaceView, type WindowWorkspaceView } from './workspace-view-state'

/**
 * How the Display and Filter menus read and change the window's view. On All an edit writes
 * through to the shared Workspace options as it always has; on a saved view it lands in this
 * window's draft; Needs you takes none.
 */
export type WorkspaceViewEditor = {
  view: WindowWorkspaceView
  /** True on Needs you, which is built in and read-only. */
  disabled: boolean
  filters: WorkspaceViewFilters
  groupBy: WorktreeGroupBy
  sortBy: WorkspaceViewSortBy
  patchFilters: (patch: Partial<WorkspaceRowFilters> & { tags?: readonly string[] }) => void
  setGroupBy: (groupBy: WorktreeGroupBy) => void
  setSortBy: (sortBy: WorkspaceViewSortBy) => void
}

export function useWorkspaceViewEditor(): WorkspaceViewEditor {
  const view = useWindowWorkspaceView()
  const setStoreGroupBy = useAppStore((s) => s.setGroupBy)
  const setStoreSortBy = useAppStore((s) => s.setSortBy)

  const patchFilters = useCallback<WorkspaceViewEditor['patchFilters']>(
    (patch) => {
      if (view.kind === 'saved') {
        setWindowViewDraft(view.viewId, {
          filters: { ...view.filters, ...patch },
          groupBy: view.groupBy,
          sortBy: view.sortBy
        })
      } else if (view.kind === 'all') {
        applyAllViewFilterPatch(patch)
      }
    },
    [view]
  )
  const setGroupBy = useCallback<WorkspaceViewEditor['setGroupBy']>(
    (groupBy) => {
      if (view.kind === 'saved') {
        setWindowViewDraft(view.viewId, { filters: view.filters, groupBy, sortBy: view.sortBy })
      } else if (view.kind === 'all') {
        setStoreGroupBy(groupBy)
      }
    },
    [setStoreGroupBy, view]
  )
  const setSortBy = useCallback<WorkspaceViewEditor['setSortBy']>(
    (sortBy) => {
      if (view.kind === 'saved') {
        setWindowViewDraft(view.viewId, { filters: view.filters, groupBy: view.groupBy, sortBy })
      } else if (view.kind === 'all') {
        setStoreSortBy(sortBy)
      }
    },
    [setStoreSortBy, view]
  )
  return {
    view,
    disabled: view.kind === 'needs-you',
    filters: view.filters,
    groupBy: view.groupBy,
    sortBy: view.sortBy,
    patchFilters,
    setGroupBy,
    setSortBy
  }
}
