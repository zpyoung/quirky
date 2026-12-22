import type { GitWorktreeInfo } from '../../shared/worktree/types'
import { listWorktreesStrict } from '../git/worktree'

export type RuntimeWorktreeScanResult =
  | { ok: true; worktrees: GitWorktreeInfo[] }
  | { ok: false; worktrees: GitWorktreeInfo[]; error?: unknown }

export async function scanLocalRepoWorktreesForResolution(
  repoPath: string
): Promise<RuntimeWorktreeScanResult> {
  try {
    const worktrees = await listWorktreesStrict(repoPath)
    return { ok: true, worktrees }
  } catch (error) {
    return { ok: false, worktrees: [], error }
  }
}
