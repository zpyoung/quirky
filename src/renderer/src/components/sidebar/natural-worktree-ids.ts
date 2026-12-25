import { PINNED_GROUP_KEY, isViewSectionKey } from '../../../../shared/sidebar-list/group-keys'

/** The row shape both drag models share: only `item` rows carry a worktree and a section. */
type NaturalWorktreeIdRow = { type: string } & Partial<{
  sectionKey: string
  worktree: { id: string }
}>

/**
 * Ids of worktrees rendered in their own group.
 *
 * Why: a pinned duplicate of a worktree that also renders in its natural group is not its own drag
 * slot, and neither is a saved view's copy. Shared by every drag model so the rule lives in one
 * place, and built with a loop rather than `flatMap` — that allocated a throwaway array per row,
 * four times per row-model rebuild.
 */
export function getNaturalWorktreeIds(rows: readonly NaturalWorktreeIdRow[]): Set<string> {
  const ids = new Set<string>()
  for (const row of rows) {
    if (
      row.type === 'item' &&
      row.sectionKey !== PINNED_GROUP_KEY &&
      !isViewSectionKey(row.sectionKey) &&
      row.worktree
    ) {
      ids.add(row.worktree.id)
    }
  }
  return ids
}

/** Whether a row is only a copy to drag code: a saved view's, or a pinned one whose own place shows. */
export function isCopyForDrag(
  row: { sectionKey: string; worktree: { id: string } },
  naturalWorktreeIds: ReadonlySet<string>
): boolean {
  return (
    isViewSectionKey(row.sectionKey) ||
    (row.sectionKey === PINNED_GROUP_KEY && naturalWorktreeIds.has(row.worktree.id))
  )
}
