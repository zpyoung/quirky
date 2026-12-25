import type { GitStatusEntry } from '../../../../../../shared/git-status-types'
import type { DiffSection } from '../../diff-section-types'
import { getRetainedResolvedSnapshotEntries } from '../resolve-changes/combined-diff-git-status-signature'
import { getCombinedDiffFileTreeSectionKey } from '../resolve-changes/combined-diff-section-identity'

/** Typed edits and refused saves exist only in their section, so losing it loses user work. */
export function hasUnsavedEdit(section: DiffSection): boolean {
  return Boolean(section.dirty || section.saveConflict)
}

/** Keeps files with unsaved edits listed, in place, after Git stops reporting them. */
export function keepUnsavedSectionEntries(
  entries: GitStatusEntry[],
  sections: readonly DiffSection[]
): GitStatusEntry[] {
  if (!sections.some(hasUnsavedEdit)) {
    return entries
  }
  const keyOf = (entry: GitStatusEntry): string =>
    getCombinedDiffFileTreeSectionKey('uncommitted', entry)
  const listedKeys = new Set(entries.map(keyOf))
  const unlistedAfter = new Map<string | null, GitStatusEntry[]>()
  let previousListedKey: string | null = null
  for (const section of sections) {
    if (listedKeys.has(section.key)) {
      previousListedKey = section.key
    } else if (hasUnsavedEdit(section)) {
      unlistedAfter.set(previousListedKey, [
        ...(unlistedAfter.get(previousListedKey) ?? []),
        ...getRetainedResolvedSnapshotEntries([section])
      ])
    }
  }
  if (unlistedAfter.size === 0) {
    return entries
  }
  return [
    ...(unlistedAfter.get(null) ?? []),
    ...entries.flatMap((entry) => [entry, ...(unlistedAfter.get(keyOf(entry)) ?? [])])
  ]
}
