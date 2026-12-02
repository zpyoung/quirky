import { normalizeTagName } from '../shared/worktree-tags/worktree-tag-types'
import type { RuntimeWorktreeRecord } from '../shared/runtime-types'

/**
 * Keeps rows carrying `tag`. A row without a `tags` field came from a host that predates tags,
 * so it is excluded and reported rather than treated as untagged.
 */
export function filterWorktreeRowsByTag(
  worktrees: RuntimeWorktreeRecord[],
  tag: string
): { rows: RuntimeWorktreeRecord[]; hasOlderHostRows: boolean } {
  const wanted = normalizeTagName(tag)
  let hasOlderHostRows = false
  const rows = worktrees.filter((worktree) => {
    if (!worktree.tags) {
      hasOlderHostRows = true
      return false
    }
    return worktree.tags.some((name) => normalizeTagName(name) === wanted)
  })
  return { rows, hasOlderHostRows }
}
