import { parsePatchLines } from '../../../../../shared/unified-patch-hunks'

export { parsePatchLines, type PatchLine } from '../../../../../shared/unified-patch-hunks'

/** Added and removed line counts of a patch; null when it was cut short, so the counts would lie. */
export function countPatchLines(
  patch: string,
  truncated: boolean
): { added: number; removed: number } | null {
  if (truncated) {
    return null
  }
  let added = 0
  let removed = 0
  for (const line of parsePatchLines(patch)) {
    added += line.kind === 'added' ? 1 : 0
    removed += line.kind === 'removed' ? 1 : 0
  }
  return { added, removed }
}
