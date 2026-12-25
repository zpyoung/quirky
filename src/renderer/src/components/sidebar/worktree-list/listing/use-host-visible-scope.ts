import { useMemo } from 'react'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project-group-types'
import type { Repo } from '../../../../../../shared/repo-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host'
import { useInheritedTagIndex } from '../../worktree-tags/use-inherited-tag-index'
import { selectVisibleFolderWorkspaces } from './visible-folder-workspaces'
import type { SidebarWorktreeFilters } from './use-filters'
import { useWorkspaceActivityFilter } from '../../fork-workspace-activity-window/use-workspace-activity-filter'
import {
  filterProjectGroupsForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../../../shared/sidebar-list/host-filtering'

// Narrows repos, project groups, and folder workspaces to the hosts (and devices) the
// current host filter admits.
export function useSidebarHostVisibleScope(args: {
  filterState: SidebarWorktreeFilters['filterState']
  defaultHostId: ExecutionHostId
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
}) {
  const { filterState, defaultHostId, repos, projectGroups, folderWorkspaces } = args
  const {
    visibleWorkspaceHostIds,
    workspaceHostScope,
    hideWorkspacesFromOtherDevices,
    workspaceTagFilter,
    onlyWorktreeKeys
  } = filterState
  const workspaceTags = useInheritedTagIndex()
  const activityContext = useWorkspaceActivityFilter(filterState)
  const visibleHostIdSet = useMemo(
    () => getVisibleSidebarHostIdSet(visibleWorkspaceHostIds, workspaceHostScope),
    [visibleWorkspaceHostIds, workspaceHostScope]
  )
  const visibleReposForRows = useMemo(() => {
    if (!visibleHostIdSet) {
      return repos
    }
    return repos.filter((repo) => {
      const hostId =
        repo.connectionId || repo.executionHostId ? getRepoExecutionHostId(repo) : defaultHostId
      return visibleHostIdSet.has(hostId)
    })
  }, [defaultHostId, repos, visibleHostIdSet])
  const visibleProjectGroupsForRows = useMemo(
    () => filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIdSet, defaultHostId),
    [defaultHostId, projectGroups, visibleHostIdSet]
  )
  const { visibleFolderWorkspaces: visibleFolderWorkspacesForRows, activityHiddenFolderCount } =
    useMemo(
      () =>
        selectVisibleFolderWorkspaces({
          folderWorkspaces,
          projectGroups,
          defaultHostId,
          visibleHostIdSet,
          hideWorkspacesFromOtherDevices,
          pairedDeviceIdsByEnvironment: args.pairedDeviceIdsByEnvironment,
          activityContext,
          workspaceTags,
          workspaceTagFilter,
          onlyWorktreeKeys
        }),
      [
        onlyWorktreeKeys,
        workspaceTagFilter,
        workspaceTags,
        activityContext,
        args.pairedDeviceIdsByEnvironment,
        defaultHostId,
        folderWorkspaces,
        hideWorkspacesFromOtherDevices,
        projectGroups,
        visibleHostIdSet
      ]
    )

  return {
    visibleReposForRows,
    visibleProjectGroupsForRows,
    visibleFolderWorkspacesForRows,
    activityHiddenFolderCount
  }
}
