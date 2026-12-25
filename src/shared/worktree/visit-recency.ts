import { getWorktreeHostIdentity } from './host-qualified-identity'
import type { Worktree } from './types'

/** The persisted focus-recency map is host-qualified for new writes. */
export type WorktreeVisitOwner = Pick<Worktree, 'id' | 'hostId'>

/**
 * Read recency for one visible row.
 *
 * The bare lookup is deliberately second: it keeps sessions written before
 * host-qualified recency useful without letting a legacy value override a
 * newer host-specific visit.
 */
export function getWorktreeVisitTimestamp(
  timestamps: Readonly<Record<string, number>> | undefined,
  worktree: WorktreeVisitOwner
): number | undefined {
  if (!timestamps) {
    return undefined
  }
  const qualified = timestamps[getWorktreeHostIdentity(worktree)]
  return qualified ?? timestamps[worktree.id]
}
