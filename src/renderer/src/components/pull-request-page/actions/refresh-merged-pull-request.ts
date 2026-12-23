import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host'
import { repoCacheKeyHostId } from '../../../../../shared/github/github-cache-key'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { TaskSourceContext } from '../../../../../shared/task-source-context'
import { getGitHubRuntimeRepoId } from '@/lib/github-source-runtime-context'
import type { AppState } from '@/store/types'

/** Refreshes the merged PR's branch caches on its owner, independent of the active workspace. */
export async function refreshMergedPullRequest(
  state: AppState,
  args: {
    item: GitHubWorkItem
    repoId: string | null
    sourceContext?: TaskSourceContext | null
    mergeTarget: RuntimeClientTarget
  }
): Promise<void> {
  const repoId = getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId)
  const sourceHostId = args.sourceContext?.provider === 'github' ? args.sourceContext.hostId : null
  const hostId =
    args.mergeTarget.kind === 'environment'
      ? toRuntimeExecutionHostId(args.mergeTarget.environmentId)
      : sourceHostId
  const owners = state.repos.filter(
    (repo) => repo.id === repoId && (!hostId || getRepoExecutionHostId(repo) === hostId)
  )
  if (owners.length !== 1 || owners[0].kind === 'folder') {
    return
  }
  const repo = owners[0]
  const ownerHostId = getRepoExecutionHostId(repo)
  const branches = new Set<string>()
  if (args.item.branchName) {
    branches.add(args.item.branchName)
  }
  for (const [key, entry] of Object.entries(state.prCache)) {
    if (
      entry?.data?.url === args.item.url &&
      repoCacheKeyHostId(key, [repo.id, repo.path]) === ownerHostId
    ) {
      branches.add(key.slice(key.lastIndexOf('::') + 2))
    }
  }
  await Promise.all(
    [...branches].map((branch) =>
      state.fetchPRForBranch(repo.path, branch, {
        force: true,
        supersede: true,
        repoId: repo.id,
        repoOwnerExecutionHostId: ownerHostId,
        fallbackPRNumber: args.item.number
      })
    )
  )
}
