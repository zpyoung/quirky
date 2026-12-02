import type { ProjectGroup } from '../../../../shared/project-group-types'
import type { Repo } from '../../../../shared/repo-types'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../../../shared/execution-host'
import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import type { IssuesPageData } from '@/store/slices/ui/ui-slice-contract-issues-page'

function environmentIdForHost(hostId: string | null | undefined): { environmentId?: string } {
  const host = hostId ? parseExecutionHostId(hostId) : null
  return host?.kind === 'runtime' ? { environmentId: host.environmentId } : {}
}

/** Page data for one project's issues, routed to the host that owns the repo. */
export function projectIssuesPageData(repo: Repo): IssuesPageData {
  return {
    target: { project: `project:${getProjectIdentityKey(repo)}` },
    ...environmentIdForHost(getRepoExecutionHostId(repo)),
    title: repo.displayName
  }
}

/** Page data for the combined issues of every project inside a group. */
export function groupIssuesPageData(group: ProjectGroup): IssuesPageData {
  return {
    target: { group: group.id },
    ...environmentIdForHost('executionHostId' in group ? group.executionHostId : undefined),
    title: group.name
  }
}
