export function commitIndexForHeadLine(ranges: number[], headLine: number): number {
  const line = headLine + 1
  let low = 0
  let high = ranges.length / 3 - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const start = ranges[mid * 3]
    if (line < start) {
      high = mid - 1
    } else if (line >= start + ranges[mid * 3 + 1]) {
      low = mid + 1
    } else {
      return ranges[mid * 3 + 2]
    }
  }
  return -1
}
