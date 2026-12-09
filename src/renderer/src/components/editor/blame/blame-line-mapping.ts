import { diffArrays } from 'diff'

export const UNCOMMITTED_LINE = -1

export function mapBufferLinesToHead(
  headLines: string[],
  bufferLines: string[]
): Int32Array | null {
  const changes = diffArrays(headLines, bufferLines, { timeout: 50 })
  if (!changes) {
    return null
  }
  const mapping = new Int32Array(bufferLines.length)
  let headLine = 0
  let bufferLine = 0
  for (const change of changes) {
    const count = change.count
    if (change.removed) {
      headLine += count
    } else if (change.added) {
      mapping.fill(UNCOMMITTED_LINE, bufferLine, bufferLine + count)
      bufferLine += count
    } else {
      for (let i = 0; i < count; i++) {
        mapping[bufferLine++] = headLine++
      }
    }
  }
  return mapping
}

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
