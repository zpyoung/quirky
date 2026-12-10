type LineAnchor = { oldIndex: number; newIndex: number }

export function findMobileDiffLineAnchors(
  original: readonly string[],
  modified: readonly string[],
  start: number,
  oldEnd: number,
  newEnd: number
): LineAnchor[] {
  const oldKeys = uniquePositions(original, start, oldEnd)
  const newKeys = uniquePositions(modified, start, newEnd)
  const candidates: LineAnchor[] = []
  const tails: number[] = []
  const previous: number[] = []
  // Longest increasing sequence: anchors must be non-overlapping even for moved lines.
  for (const [key, oldIndex] of oldKeys) {
    const newIndex = newKeys.get(key)
    if (oldIndex < 0 || newIndex === undefined || newIndex < 0 || !key.trim()) {
      continue
    }
    const index = candidates.length
    candidates.push({ oldIndex, newIndex })
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (candidates[tails[middle]].newIndex < newIndex) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    previous.push(low === 0 ? -1 : tails[low - 1])
    tails[low] = index
  }
  const result = Array<LineAnchor>(tails.length)
  let anchorIndex = tails.at(-1) ?? -1
  for (let resultIndex = result.length - 1; resultIndex >= 0; resultIndex -= 1) {
    result[resultIndex] = candidates[anchorIndex]
    anchorIndex = previous[anchorIndex]
  }
  return result
}

function uniquePositions(lines: readonly string[], start: number, end: number) {
  const positions = new Map<string, number>()
  for (let index = start; index < end; index += 1) {
    const line = lines[index]
    positions.set(line, positions.has(line) ? -1 : index)
  }
  return positions
}
