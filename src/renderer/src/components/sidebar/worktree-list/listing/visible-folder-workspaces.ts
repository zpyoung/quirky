import type { ExecutionHostId } from '../../../../../../shared/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspace-types'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../../../shared/project-group-types'
import { filterFolderWorkspacesForVisibleHosts } from '../../../../../../shared/sidebar-list/host-filtering'
import { filterFolderWorkspacesFromOtherDevices } from '../../../../../../shared/workspace-creator-visibility'
import { matchesTagFilter } from '../../../../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceTagReader } from '../../../../../../shared/worktree-tags/inherited-tags'
import type { WorkspaceActivityFilterContext } from '../../fork-workspace-activity-window/workspace-activity-filter'
import { filterFolderWorkspacesForActivityScope } from '../../fork-workspace-activity-window/workspace-activity-folder-filter'
import { needsYouKeyOf } from '../../workspace-attention/needs-you'

/** The folder workspaces one set of filters keeps; the worktree-only filters never apply to them. */
export function selectVisibleFolderWorkspaces(args: {
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  defaultHostId: ExecutionHostId
  visibleHostIdSet: ReadonlySet<ExecutionHostId> | null
  hideWorkspacesFromOtherDevices: boolean
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  activityContext: WorkspaceActivityFilterContext | undefined
  workspaceTags: WorkspaceTagReader
  workspaceTagFilter: readonly string[] | undefined
  onlyWorktreeKeys?: ReadonlySet<string> | null
}): { visibleFolderWorkspaces: readonly FolderWorkspace[]; activityHiddenFolderCount: number } {
  const { projectGroups, defaultHostId, onlyWorktreeKeys } = args
  const hostVisibleWorkspaces = filterFolderWorkspacesForVisibleHosts(
    args.folderWorkspaces,
    projectGroups,
    args.visibleHostIdSet,
    defaultHostId
  )
  const deviceVisibleWorkspaces = args.hideWorkspacesFromOtherDevices
    ? filterFolderWorkspacesFromOtherDevices(
        hostVisibleWorkspaces,
        args.pairedDeviceIdsByEnvironment
      )
    : hostVisibleWorkspaces
  // Needs you ignores the activity window, as it does for worktrees
  const scoped =
    onlyWorktreeKeys != null
      ? { visibleFolderWorkspaces: deviceVisibleWorkspaces, activityHiddenFolderCount: 0 }
      : filterFolderWorkspacesForActivityScope({
          folderWorkspaces: deviceVisibleWorkspaces,
          projectGroups,
          defaultHostId,
          context: args.activityContext
        })
  return {
    ...scoped,
    visibleFolderWorkspaces: scoped.visibleFolderWorkspaces.filter(
      (folder) =>
        matchesTagFilter(
          args.workspaceTags.tagsOfFolderWorkspace(folder),
          args.workspaceTagFilter
        ) && folderIsInNeedsYouView(folder, onlyWorktreeKeys)
    )
  }
}

/** Folder workspaces join the Needs you view by the same host-qualified key as worktrees. */
function folderIsInNeedsYouView(
  folder: FolderWorkspace,
  onlyWorktreeKeys: ReadonlySet<string> | null | undefined
): boolean {
  return !onlyWorktreeKeys || onlyWorktreeKeys.has(needsYouKeyOf(folderWorkspaceToWorktree(folder)))
}
