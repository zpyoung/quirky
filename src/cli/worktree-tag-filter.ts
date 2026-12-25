import { matchingTags } from '../shared/worktree-tags/inherited-tags'
import { normalizeTagName } from '../shared/worktree-tags/worktree-tag-types'
import type { RuntimeWorktreeRecord } from '../shared/runtime-types'

/**
 * Keeps rows carrying `tag`, their own or one from their project or group. A row without a `tags` field came from a host that predates tags,
 * so it is excluded and reported rather than treated as untagged.
 */
export function filterWorktreeRowsByTag(
  worktrees: RuntimeWorktreeRecord[],
  tag: string
): { rows: RuntimeWorktreeRecord[]; hasOlderHostRows: boolean } {
  const wanted = normalizeTagName(tag)
  let hasOlderHostRows = false
  const rows = worktrees.filter((worktree) => {
    const tags = matchingTags(worktree.tags, worktree.inheritedTags)
    if (!tags) {
      hasOlderHostRows = true
      return false
    }
    return tags.some((name) => normalizeTagName(name) === wanted)
  })
  return { rows, hasOlderHostRows }
}
