/** The most comparisons one pair of functions may take. Generated code can have thousands of steps. */
const MAX_CELLS = 4_000_000

export type Alignment<T> = {
  kept: { before: T; after: T }[]
  /** The same step, evaluated at another point among the others. */
  moved: { before: T; after: T }[]
  removed: T[]
  added: T[]
}

/** `key` tells what a step does and `place` what it depends on. */
type Placed = { key: string; place: string }

/** Of two equal calls, the one under the same conditions is the likelier counterpart. */
function weight(before: Placed, after: Placed): number {
  return before.key !== after.key ? 0 : before.place === after.place ? 3 : 2
}

/** The longest run of equal steps in both lists, and what is left. Null when that takes too long. */
export function alignSteps<T extends Placed>(
  before: readonly T[],
  after: readonly T[]
): Alignment<T> | null {
  let start = 0
  const same = (a: T | undefined, b: T | undefined) => a && b && weight(a, b) === 3
  while (same(before[start], after[start])) {
    start += 1
  }
  let end = 0
  while (
    end < Math.min(before.length, after.length) - start &&
    same(before.at(-1 - end), after.at(-1 - end))
  ) {
    end += 1
  }
  const left = before.slice(start, before.length - end)
  const right = after.slice(start, after.length - end)
  if (left.length * right.length > MAX_CELLS) {
    return null
  }
  const width = right.length + 1
  const lengths = new Uint32Array((left.length + 1) * width)
  for (let row = left.length - 1; row >= 0; row -= 1) {
    for (let column = right.length - 1; column >= 0; column -= 1) {
      const match = weight(left[row]!, right[column]!)
      lengths[row * width + column] = Math.max(
        match && lengths[(row + 1) * width + column + 1]! + match,
        lengths[(row + 1) * width + column]!,
        lengths[row * width + column + 1]!
      )
    }
  }
  const pair = (at: number, other: number) => ({ before: before[at]!, after: after[other]! })
  const kept = Array.from({ length: start }, (_, at) => pair(at, at))
  const removed: T[] = []
  const added: T[] = []
  let row = 0
  let column = 0
  while (row < left.length || column < right.length) {
    const match =
      row < left.length && column < right.length ? weight(left[row]!, right[column]!) : 0
    const best = lengths[row * width + column]!
    if (match > 0 && best === lengths[(row + 1) * width + column + 1]! + match) {
      kept.push({ before: left[row]!, after: right[column]! })
      row += 1
      column += 1
    } else if (
      column >= right.length ||
      (row < left.length && best === lengths[(row + 1) * width + column]!)
    ) {
      removed.push(left[row]!)
      row += 1
    } else {
      added.push(right[column]!)
      column += 1
    }
  }
  for (let at = end; at > 0; at -= 1) {
    kept.push(pair(before.length - at, after.length - at))
  }
  const moved: Alignment<T>['moved'] = []
  const gone = removed.filter((one) => {
    const alike = added.findIndex((other) => same(one, other))
    const at = alike === -1 ? added.findIndex(({ key }) => key === one.key) : alike
    if (at !== -1) {
      moved.push({ before: one, after: added.splice(at, 1)[0]! })
    }
    return at === -1
  })
  return { kept, moved, removed: gone, added }
}
