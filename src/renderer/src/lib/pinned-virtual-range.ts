import { defaultRangeExtractor, type Range } from '@tanstack/react-virtual'

export function extractPinnedVirtualRange(
  range: Range,
  pinned: readonly (number | null | undefined)[]
): number[] {
  const indexes = defaultRangeExtractor(range)
  const visibleCount = indexes.length
  for (const index of pinned) {
    if (index != null && index >= 0 && index < range.count && !indexes.includes(index)) {
      indexes.push(index)
    }
  }
  return indexes.length === visibleCount ? indexes : indexes.sort((a, b) => a - b)
}
