import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { getProjectGroupHostId } from '@/store/slices/project-group-owner-routing'
import { translate } from '@/i18n/i18n'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/cross-platform-path'
import type { ProjectGroup } from '../../../../../../shared/project-group-types'
import { createNestedRepoScanId } from '../../add-repo-dialog-types'

const refreshing = new Set<string>()

export async function refreshFolderProjectGroup(group: ProjectGroup): Promise<void> {
  const hostId = getProjectGroupHostId(group)
  const host = parseExecutionHostId(hostId)
  if ((host?.kind !== 'local' && host?.kind !== 'runtime') || !group.parentPath) {
    return
  }
  const key = `${hostId}:${group.id}`
  if (refreshing.has(key)) {
    return
  }
  refreshing.add(key)
  const progress = toast.loading(
    translate(
      'auto.components.sidebar.WorktreeList.refreshingProjectGroup',
      'Refreshing {{group}}…',
      { group: group.name }
    )
  )
  try {
    const state = useAppStore.getState()
    const runtimeEnvironmentId = host.kind === 'runtime' ? host.environmentId : null
    const scanId = createNestedRepoScanId()
    const scan = await state.scanNestedRepos(group.parentPath, undefined, {
      runtimeEnvironmentId,
      scanId
    })
    if (!scan || scan.selectedPathKind !== 'non_git_folder') {
      toast.error(
        translate(
          'auto.components.sidebar.WorktreeList.projectGroupScanFailed',
          'Could not scan the project group.'
        )
      )
      return
    }
    const current = useAppStore.getState()
    const onOwner = (candidate: ProjectGroup): boolean =>
      getProjectGroupHostId(candidate) === hostId
    const groups = new Map(
      current.projectGroups.filter(onOwner).map((candidate) => [candidate.id, candidate])
    )
    if (!groups.has(group.id)) {
      return
    }
    const existing = new Set(
      current.repos
        .filter((repo) => getRepoExecutionHostId(repo) === hostId)
        .map((repo) => normalizeRuntimePathForComparison(repo.path))
    )
    const paths = scan.repos
      .map(({ path }) => path)
      .filter((path) => !existing.has(normalizeRuntimePathForComparison(path)))
    const incomplete = scan.truncated || scan.timedOut || scan.stopped
    if (incomplete) {
      toast.warning(
        translate(
          'auto.components.sidebar.WorktreeList.projectGroupScanIncomplete',
          'The folder scan stopped early. Some projects may be missing.'
        )
      )
    }
    if (paths.length === 0) {
      if (!incomplete) {
        toast.info(
          translate('auto.components.sidebar.WorktreeList.noNewProjects', 'No new projects found.')
        )
      }
      return
    }
    const result = await current.importNestedRepos({
      parentPath: scan.selectedPath,
      groupName: group.name,
      mode: 'separate',
      projectPaths: paths,
      scanId,
      runtimeEnvironmentId
    })
    if (!result) {
      return
    }
    const descendantScopes = [...groups.values()]
      .filter((candidate) => {
        if (candidate.createdFrom !== 'folder-scan' || !candidate.parentPath) {
          return false
        }
        const visited = new Set<string>()
        let parentId = candidate.parentGroupId
        while (parentId && !visited.has(parentId)) {
          if (parentId === group.id) {
            return true
          }
          visited.add(parentId)
          parentId = groups.get(parentId)?.parentGroupId ?? null
        }
        return false
      })
      .sort((left, right) => (right.parentPath?.length ?? 0) - (left.parentPath?.length ?? 0))
    const repos = new Map(
      useAppStore
        .getState()
        .repos.filter((repo) => getRepoExecutionHostId(repo) === hostId)
        .map((repo) => [repo.id, repo])
    )
    let moved = 0
    for (const project of result.projects) {
      if (project.status !== 'imported') {
        continue
      }
      const repo = project.projectId ? repos.get(project.projectId) : undefined
      if (!repo) {
        continue
      }
      const owner =
        descendantScopes.find(
          (scope) => scope.parentPath && isPathInsideOrEqual(scope.parentPath, repo.path)
        ) ?? group
      if (await current.moveProjectToGroup(repo, owner.id)) {
        moved++
      }
    }
    if (result.failedCount > 0 || moved < result.importedCount) {
      toast.warning(
        translate(
          'auto.components.sidebar.WorktreeList.projectGroupRefreshPartial',
          'Some projects could not be added to the group.'
        )
      )
    } else if (moved > 0) {
      toast.success(
        translate(
          'auto.components.sidebar.WorktreeList.projectGroupRefreshed',
          'Added projects to {{group}}.',
          { group: group.name }
        )
      )
    }
  } catch (error) {
    toast.error(
      translate(
        'auto.components.sidebar.WorktreeList.projectGroupScanFailed',
        'Could not scan the project group.'
      ),
      {
        description: error instanceof Error ? error.message : String(error)
      }
    )
  } finally {
    toast.dismiss(progress)
    refreshing.delete(key)
  }
}
