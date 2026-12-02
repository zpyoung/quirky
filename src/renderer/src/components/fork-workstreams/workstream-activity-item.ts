import { useMemo } from 'react'
import { Workflow } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace-scope'
import { selectWorkstreamIdForWorkspace } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { ActivityBarItem } from '../right-sidebar/activity-bar-buttons'

const NO_ITEMS: ActivityBarItem[] = []

/** Id of the active workstream that claims the focused workspace as a member or home, or null. */
export function useFocusedWorkstreamId(): string | null {
  return useAppStore((state) => {
    const activeId = state.activeWorktreeId
    if (!activeId) {
      return null
    }
    const scope = parseWorkspaceKey(activeId)
    const workspaceKey =
      state.activeWorkspaceKey ??
      (scope?.type === 'folder'
        ? folderWorkspaceKey(scope.folderWorkspaceId)
        : worktreeWorkspaceKey(scope?.type === 'worktree' ? scope.worktreeId : activeId))
    return selectWorkstreamIdForWorkspace(
      state,
      state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID,
      workspaceKey
    )
  })
}

/**
 * The Workstream activity item, present only while the focused workspace belongs to a workstream.
 * Returns an array so the call site spreads it and an absent item leaves no hole in the rail.
 */
export function useWorkstreamActivityItems(): ActivityBarItem[] {
  const workstreamId = useFocusedWorkstreamId()
  return useMemo(
    () =>
      workstreamId === null
        ? NO_ITEMS
        : [
            {
              id: 'workstream' as const,
              icon: Workflow,
              title: translate('components.fork-workstreams.panel.title', 'Workstream'),
              shortcut: ''
            }
          ],
    [workstreamId]
  )
}
