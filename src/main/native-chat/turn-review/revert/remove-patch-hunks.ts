import type { UnifiedPatchHunk } from '../../../../shared/unified-patch-hunks'

/**
 * `after` with `hunks` of the patch that produced it put back to how they were. Null when a hunk
 * does not sit where the patch says, so nothing is ever cut from the wrong place.
 */
export function removePatchHunks(after: string, hunks: readonly UnifiedPatchHunk[]): string | null {
  const lines = after.match(/[^\n]*\n|[^\n]+$/g) ?? []
  // from the end, so earlier line numbers stay true
  for (const hunk of hunks.toSorted((a, b) => b.newStart - a.newStart)) {
    // a hunk that only removed lines is numbered by the line it follows
    const start = hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1
    if (lines.slice(start, start + hunk.newCount).join('') !== hunk.newLines.join('')) {
      return null
    }
    lines.splice(start, hunk.newCount, ...hunk.oldLines)
  }
  return lines.join('')
}
