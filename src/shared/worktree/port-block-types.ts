export const WORKTREE_PORT_BLOCK_SIZE = 10
export const PORT_RANGE_EXHAUSTED_WARNING = 'port_range_exhausted' as const

/** The consecutive ports `start`..`start + size - 1`, owned by one workspace on its host. */
export type WorktreePortBlock = { start: number; size: typeof WORKTREE_PORT_BLOCK_SIZE }

/** Reads a persisted or wire block; anything malformed is dropped rather than trusted. */
export function readPortBlock(value: unknown): WorktreePortBlock | undefined {
  if (typeof value !== 'object' || value === null || !('start' in value) || !('size' in value)) {
    return undefined
  }
  const { start, size } = value
  return typeof start === 'number' &&
    Number.isInteger(start) &&
    start > 0 &&
    size === WORKTREE_PORT_BLOCK_SIZE
    ? { start, size: WORKTREE_PORT_BLOCK_SIZE }
    : undefined
}
