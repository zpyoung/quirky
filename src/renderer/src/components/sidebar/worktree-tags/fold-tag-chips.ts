type TagChipFoldInput = {
  chipWidths: readonly number[]
  overflowChipWidth: number
  availableWidth: number
  gap: number
}

/** Leading chip count, 0 for +N alone, or null when nothing can be shown. */
export function countVisibleTagChips({
  chipWidths,
  overflowChipWidth,
  availableWidth,
  gap
}: TagChipFoldInput): number | null {
  if (chipWidths.length === 0) {
    return null
  }

  let foldedCount = overflowChipWidth <= availableWidth ? 0 : null
  let count = 0
  let width = 0
  for (const chipWidth of chipWidths) {
    width += count === 0 ? chipWidth : gap + chipWidth
    if (width > availableWidth) {
      return foldedCount
    }
    count += 1
    if (width + gap + overflowChipWidth <= availableWidth) {
      foldedCount = count
    }
  }
  return count
}
