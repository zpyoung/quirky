import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { countActiveWorkspaceViewActivityFilters } from '../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { countActiveWorkspaceFilters } from '../../../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewEditor } from './use-workspace-view-editor'

/** A Filter button's active count, from the filters the window is showing. */
export function useViewFilterCount(editor: WorkspaceViewEditor): number {
  const repos = useAppStore((s) => s.repos)
  return useMemo(
    () =>
      editor.disabled
        ? 0
        : countActiveWorkspaceFilters(
            editor.filters,
            repos.map((repo) => repo.id)
          ) + countActiveWorkspaceViewActivityFilters(editor.activityFilters),
    [editor.disabled, editor.filters, editor.activityFilters, repos]
  )
}
