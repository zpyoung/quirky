import type React from 'react'
import { useAppStore } from '@/store'
import { WorkspaceFilterOptionRow } from '../workspace-filter-option-row'
import type { WorkspaceViewEditor } from '../workspace-views/use-workspace-view-editor'
import { WorkspaceActivityWindowControl } from './WorkspaceActivityWindowControl'

/** Stands in for the shared hide-sleeping row; a store without the activity slice keeps that row. */
export function WorkspaceActivityOptionRow({
  editor,
  activityFiltersLocked = false
}: {
  editor: WorkspaceViewEditor
  activityFiltersLocked?: boolean
}): React.JSX.Element {
  const activityWindow = useAppStore((state) => state.workspaceActivityWindow)
  return activityWindow === undefined ? (
    <WorkspaceFilterOptionRow optionKey="hideSleepingWorkspaces" editor={editor} />
  ) : (
    <WorkspaceActivityWindowControl editor={editor} disabled={activityFiltersLocked} />
  )
}
