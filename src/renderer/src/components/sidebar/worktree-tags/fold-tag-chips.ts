type TagChipFoldInput = {
  chipWidths: readonly number[]
  overflowChipWidth: number
  availableWidth: number
  gap: number
}

/** How many leading chips stay visible; the rest fold into the +N chip, which must fit too. */
export function countVisibleTagChips({
  chipWidths,
  overflowChipWidth,
  availableWidth,
  gap
}: TagChipFoldInput): number {
  const widthOf = (count: number): number =>
    chipWidths.slice(0, count).reduce((sum, width) => sum + width, 0) + Math.max(0, count - 1) * gap
  if (widthOf(chipWidths.length) <= availableWidth) {
    return chipWidths.length
  }
  for (let visible = chipWidths.length - 1; visible > 0; visible -= 1) {
    if (widthOf(visible) + gap + overflowChipWidth <= availableWidth) {
      return visible
    }
  }
  return 0
}
