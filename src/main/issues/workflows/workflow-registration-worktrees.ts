import type { WorkflowWorktreePort } from '../../fork-workstreams/workflow-worktree-launcher'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'

function shortBranch(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

/**
 * Worktrees for workflow runs, through the runtime's managed-worktree creation with no startup
 * agent, so the one-off run's orchestrator is the only agent that starts.
 */
export function createRuntimeWorktreePort(runtime: QuirkyRuntimeService): WorkflowWorktreePort {
  return {
    async findByBranch({ repoId, branch }) {
      const listed = await runtime.listManagedWorktrees(`id:${repoId}`, Number.MAX_SAFE_INTEGER)
      if (listed.truncated) {
        throw new Error('The repo has too many worktrees to check for this branch.')
      }
      const found = listed.worktrees.find((worktree) => shortBranch(worktree.git.branch) === branch)
      return found ? { worktreeId: found.id, label: found.displayName } : null
    },

    async create({ repoId, name, baseRef, branch }) {
      const created = await runtime.createManagedWorktree({
        repoSelector: `id:${repoId}`,
        name,
        ...(baseRef ? { baseBranch: baseRef } : {}),
        branchNameOverride: branch,
        activate: false
      })
      return { worktreeId: created.worktree.id, label: created.worktree.displayName }
    }
  }
}
