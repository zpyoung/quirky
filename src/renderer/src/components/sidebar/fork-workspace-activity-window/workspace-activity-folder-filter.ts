import type { FolderWorkspace } from '../../../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project-group-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace-scope'
import { getFolderWorkspaceExecutionHostIdForRows } from '../../../../../shared/sidebar-list/host-filtering'
import type { ExecutionHostId } from '../../../../../shared/execution-host'
import {
  workspaceActivityCutoff,
  workspaceActivityTime
} from '../../../../../shared/fork-workspace-activity-window/workspace-activity-recency'
import type { WorkspaceActivityFilterContext } from './workspace-activity-filter'
import { isSelectedActivityWorkspace } from './workspace-activity-filter'
import { getRenderableFolderWorkspaces } from '../../../../../shared/sidebar-list/folder-workspace-lanes'

/** Applies the activity window after host/device filtering while retaining project membership. */
export function filterFolderWorkspacesByActivity(
  folderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[],
  defaultHostId: ExecutionHostId,
  context: WorkspaceActivityFilterContext | undefined
): readonly FolderWorkspace[] {
  if (!context) {
    return folderWorkspaces
  }
  const cutoff = workspaceActivityCutoff(
    context.workspaceActivityWindow,
    context.workspaceActivityCustomDays,
    context.now
  )
  if (cutoff === null) {
    return folderWorkspaces
  }
  const stamps = [context.lastVisitedAtByWorktreeId, context.workspaceActivityExitStamps]
  const projectGroupById = new Map(projectGroups.map((group) => [group.id, group]))
  return folderWorkspaces.filter((folder) => {
    const hostId = getFolderWorkspaceExecutionHostIdForRows({
      folderWorkspace: folder,
      projectGroup: projectGroupById.get(folder.projectGroupId),
      defaultHostId
    })
    const owner = {
      id: folderWorkspaceKey(folder.id),
      hostId,
      lastActivityAt: folder.lastActivityAt,
      createdAt: folder.createdAt
    }
    return (
      isSelectedActivityWorkspace(owner, context) || workspaceActivityTime(owner, stamps) >= cutoff
    )
  })
}

export function filterFolderWorkspacesForActivityScope({
  folderWorkspaces,
  projectGroups,
  defaultHostId,
  context
}: {
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  defaultHostId: ExecutionHostId
  context: WorkspaceActivityFilterContext | undefined
}): {
  visibleFolderWorkspaces: readonly FolderWorkspace[]
  activityHiddenFolderCount: number
} {
  const visibleFolderWorkspaces = filterFolderWorkspacesByActivity(
    folderWorkspaces,
    projectGroups,
    defaultHostId,
    context
  )
  const countableBefore = folderWorkspaces.filter((folderWorkspace) => !folderWorkspace.isArchived)
  const countableAfter = visibleFolderWorkspaces.filter(
    (folderWorkspace) => !folderWorkspace.isArchived
  )
  const beforeRenderable = getRenderableFolderWorkspaces(countableBefore, projectGroups)
  const afterIds = new Set(
    getRenderableFolderWorkspaces(countableAfter, projectGroups).map(
      ({ folderWorkspace }) => folderWorkspace.id
    )
  )
  return {
    visibleFolderWorkspaces,
    activityHiddenFolderCount: beforeRenderable.filter(
      ({ folderWorkspace }) => !afterIds.has(folderWorkspace.id)
    ).length
  }
}
