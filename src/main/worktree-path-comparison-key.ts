import { canonicalWorktreePath } from './git/worktree-path-comparison'

/**
 * Bytes frozen: retirement namespace keys persist this, so a changed fold would orphan saved
 * retired names.
 */
export function worktreePathComparisonKey(pathValue: string, platform = process.platform): string {
  return `posix:${canonicalWorktreePath(pathValue, platform)}`
}
