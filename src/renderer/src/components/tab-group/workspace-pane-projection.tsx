import { createContext, useContext, useMemo } from 'react'
import type { TabGroup } from '../../../../shared/tab-types'

export type WorkspacePaneProjection = {
  worktreeId: string
  visibleToolGroupIds: ReadonlySet<string>
  avatarGroupId: string | null
  avatarSelected: boolean
  toolsEnabled: boolean
  selectAvatar: () => void
}

export const WorkspacePaneProjectionContext = createContext<WorkspacePaneProjection | null>(null)

export function useWorkspacePaneProjection(worktreeId: string): WorkspacePaneProjection | null {
  const projection = useContext(WorkspacePaneProjectionContext)
  return projection?.worktreeId === worktreeId ? projection : null
}

/** Mask selection, not the retained pane hosts: hidden tools keep their sessions, never focus. */
export function useProjectedPaneGroups(worktreeId: string, groups: readonly TabGroup[]) {
  const projection = useWorkspacePaneProjection(worktreeId)
  return useMemo(
    () =>
      projection
        ? groups.map((group) =>
            projection.visibleToolGroupIds.has(group.id) ? group : { ...group, activeTabId: null }
          )
        : groups,
    [groups, projection]
  )
}
