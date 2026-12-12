export type WorktreeSortOrderUpdate = {
  worktreeId: string
  sortOrder: number
}

type WorktreeSortOrderMeta = { sortOrder?: number }

export function planWorktreeSortOrderUpdates(
  orderedIds: readonly string[],
  getMeta: (worktreeId: string) => WorktreeSortOrderMeta | undefined,
  now: number
): WorktreeSortOrderUpdate[] {
  const existingIds: string[] = []
  let previousRank = Infinity
  let needsUpdate = false
  for (const id of new Set(orderedIds)) {
    const meta = getMeta(id)
    if (!meta) {
      continue
    }
    const rank = meta.sortOrder
    if (rank === undefined || !Number.isFinite(rank) || rank >= previousRank) {
      needsUpdate = true
    } else {
      previousRank = rank
    }
    existingIds.push(id)
  }
  return needsUpdate
    ? existingIds.map((id, index) => ({ worktreeId: id, sortOrder: now - 1000 * index }))
    : []
}
