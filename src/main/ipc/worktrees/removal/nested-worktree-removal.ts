import type { Repo } from '../../../../shared/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../shared/repo-kind'
import { listWorktreesStrict } from '../../../git/worktree'
import { getLocalProjectWorktreeGitOptions } from '../../../project-runtime-git-options'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { resolveWorktreeRemovalHomeForHost } from '../../../worktree-removal-execution-host-route'
import {
  getNestedWorktreeRemovalPlan,
  assertNestedWorktreeRemovalApproval
} from '../../../nested-worktree-removal-plan'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { assertRemovalHostMatchesRepoRow } from '../repo-host-ownership'
import { assertWorkspaceNotHeldForRemoval } from '../../../workspace-cleanup-holds'
import { sidebarRemovalCurrent } from '../../../sidebar-removal-review'
import { SIDEBAR_REMOVAL_CHANGED } from '../../../../shared/rpc-contract/sidebar-removal-review'

export async function previewNestedWorktreeRemoval(
  context: WorktreeIpcContext,
  repo: Repo,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<GitWorktreeInfo[]> {
  if (isFolderRepo(repo)) {
    throw new Error('Nested worktree deletion is only available for Git workspaces.')
  }
  assertRemovalHostMatchesRepoRow(repo, repo.id, hostId)
  if (repo.connectionId) {
    throw new SshHostNotServedError(repo.connectionId)
  }
  const worktrees = await listWorktreesStrict(
    repo.path,
    getLocalProjectWorktreeGitOptions(context.store, repo)
  )
  return getNestedWorktreeRemovalPlan({
    repoPath: repo.path,
    worktreePath,
    worktrees,
    home: resolveWorktreeRemovalHomeForHost(hostId)
  })
}

export async function removeApprovedNestedWorktrees(args: {
  context: WorktreeIpcContext
  repo: Repo
  worktreePath: string
  hostId: ExecutionHostId
  removalArgs: RemoveWorktreeArgs
  remove: (args: RemoveWorktreeArgs) => Promise<RemoveWorktreeResult>
}): Promise<NonNullable<RemoveWorktreeResult['nestedPreservedBranches']>> {
  const { context, repo, worktreePath, hostId, removalArgs, remove } = args
  if (!removalArgs.force || !removalArgs.approvedNestedWorktrees) {
    throw new Error('Deleting nested worktrees requires an explicit confirmation.')
  }
  const plan = await previewNestedWorktreeRemoval(context, repo, worktreePath, hostId)
  assertNestedWorktreeRemovalApproval(plan, removalArgs.approvedNestedWorktrees)
  for (const worktree of plan) {
    const id = composeWorktreeId(repo.id, worktree.path)
    assertWorkspaceNotHeldForRemoval(id)
    if (removalArgs.sidebarRemovalReceipt) {
      const receipt =
        id === removalArgs.worktreeId
          ? removalArgs.sidebarRemovalReceipt
          : removalArgs.sidebarNestedRemovalReceipts?.[id]
      if (!receipt) {
        throw new Error(SIDEBAR_REMOVAL_CHANGED)
      }
      await sidebarRemovalCurrent(context.store, id, receipt)()
    }
  }
  const preserved: NonNullable<RemoveWorktreeResult['nestedPreservedBranches']> = []
  for (const child of plan.slice(0, -1)) {
    const worktreeId = composeWorktreeId(repo.id, child.path)
    try {
      const result = await remove({
        ...removalArgs,
        hostId,
        worktreeId,
        approvedNestedWorktrees: undefined,
        sidebarRemovalReceipt: removalArgs.sidebarNestedRemovalReceipts?.[worktreeId],
        sidebarNestedRemovalReceipts: undefined,
        expectedCheckout: child
      })
      if (result.preservedBranch) {
        preserved.push({ worktreeId, ...result.preservedBranch })
      }
    } catch (error) {
      const kept =
        preserved.length > 0
          ? ` Branches kept after earlier deletions: ${preserved.map((item) => item.branchName).join(', ')}.`
          : ''
      throw new Error(
        `Could not delete nested worktree ${child.path}: ${error instanceof Error ? error.message : String(error)}${kept}`,
        { cause: error }
      )
    }
  }
  return preserved
}
