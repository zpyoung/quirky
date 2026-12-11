import { isFloatingWorkspaceSelector } from '../../../../../../shared/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../../../../../shared/workspace-scope'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { Repo } from '../../../../../../shared/repo-types'

/** What a worktree-creating worker start builds from: the repo, and the parent when there is one. */
export type WorkerCreationSource = {
  repoSelector: string
  parentWorktreeId: string | undefined
  setupApprovalRepo?: Repo
}

/**
 * Where a `new-child` / `new-top-level` worker's worktree comes from, for any coordinator workspace.
 *
 * A coordinator in a git worktree inherits its repo and, for `new-child`, becomes the parent. A
 * coordinator in a folder or floating workspace (a workstream orchestrator sits in its folder) has
 * no repo to inherit and no worktree to parent, so it must name the repo and gets a top-level one.
 */
export async function resolveWorkerCreationSource(args: {
  runtime: Pick<QuirkyRuntimeService, 'showManagedWorktree'>
  coordinatorWorkspaceId: string
  requestedWorktree: 'new-child' | 'new-top-level'
  repo: string | undefined
}): Promise<WorkerCreationSource> {
  const { coordinatorWorkspaceId, repo } = args
  const isWorktree =
    !isFloatingWorkspaceSelector(coordinatorWorkspaceId) &&
    parseWorkspaceKey(coordinatorWorkspaceId)?.type !== 'folder'
  if (!isWorktree) {
    if (!repo) {
      throw new OrchestrationError(
        'invalid_argument',
        'Your workspace is a folder, not a git worktree, so name the repo with --repo. No effects were applied.',
        { effectsApplied: false }
      )
    }
    return { repoSelector: repo, parentWorktreeId: undefined }
  }
  // an explicit repo is all a top-level worktree needs, so a caller Quirky does not manage can still use it
  if (args.requestedWorktree === 'new-top-level' && repo) {
    return { repoSelector: repo, parentWorktreeId: undefined }
  }
  const coordinator = await args.runtime
    .showManagedWorktree(`id:${coordinatorWorkspaceId}`)
    .catch((error: unknown) => {
      if (error instanceof Error && error.message === 'selector_not_found') {
        throw new OrchestrationError(
          'invalid_argument',
          `The dispatching terminal's workspace could not be resolved to a git worktree Quirky manages, which --worktree ${args.requestedWorktree} needs; run from one, or pass --worktree new-top-level --repo <selector>. No effects were applied.`,
          { effectsApplied: false }
        )
      }
      throw error
    })
  return {
    repoSelector: repo ?? coordinator.repoId,
    parentWorktreeId: args.requestedWorktree === 'new-child' ? coordinator.id : undefined
  }
}
