const ORDINAL_GAP = 1024

/** Keep the longest increasing subsequence of old positions, leaving gaps for inserts/moves. */
export function assignProfileStatePartOrdinals(
  previous: readonly (number | undefined)[]
): number[] {
  const kept = increasingPositions(previous)
  const ordinals: number[] = []
  let index = 0
  while (index < previous.length) {
    const existing = kept[index]
    if (existing !== undefined) {
      ordinals.push(existing)
      index++
      continue
    }
    let end = index + 1
    while (end < previous.length && kept[end] === undefined) {
      end++
    }
    const count = end - index
    const upper = kept[end]
    const gap = (count + 1) * ORDINAL_GAP
    const start = ordinals.at(-1) ?? (upper === undefined ? 0 : upper - gap)
    const stop = upper ?? start + gap
    const step = Math.floor((stop - start) / (count + 1))
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) || step < 1) {
      return previous.map((_, position) => (position + 1) * ORDINAL_GAP)
    }
    for (let offset = 1; offset <= count; offset++) {
      ordinals.push(start + step * offset)
    }
    index = end
  }
  return ordinals
}

function increasingPositions(values: readonly (number | undefined)[]): (number | undefined)[] {
  const tails: { value: number; index: number }[] = []
  const parent: number[] = []
  values.forEach((value, index) => {
    if (value === undefined) {
      return
    }
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      const tail = tails[middle]
      if (tail && tail.value < value) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    parent[index] = tails[low - 1]?.index ?? -1
    tails[low] = { value, index }
  })
  const kept: (number | undefined)[] = []
  let cursor = tails.at(-1)?.index ?? -1
  while (cursor !== -1) {
    kept[cursor] = values[cursor]
    cursor = parent[cursor] ?? -1
  }
  return kept
}
