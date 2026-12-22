import type { Repo } from '../../shared/repo-types'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import type { WorktreeRemovalRoute } from '../worktree-removal-execution-host-route'
import { listWorktreesStrict } from '../git/worktree'

/**
 * Lists a repo's worktrees on the local host the removal routed to. The route
 * is required so a caller cannot list before routing has refused a non-local host.
 */
export async function listWorktreesOnRemovalRoute(
  _route: WorktreeRemovalRoute,
  repo: Repo
): Promise<GitWorktreeInfo[]> {
  return listWorktreesStrict(repo.path)
}
