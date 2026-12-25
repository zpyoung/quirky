/** The most comparisons one pair of functions may take. Generated code can have thousands of steps. */
const MAX_CELLS = 4_000_000

type Alignment<T> = {
  kept: { before: T; after: T }[]
  /** The same step, evaluated at another point among the others. */
  moved: { before: T; after: T }[]
  removed: T[]
  added: T[]
}

/** `key` tells what a step does, `place` all it depends on and `branch` the innermost part of that. */
type Placed = { key: string; place: string; branch: string }

function isSame(before: Placed | undefined, after: Placed | undefined): boolean {
  return before !== undefined && before.key === after?.key && before.place === after.place
}

/** Of two equal steps, the one under the same conditions, or else in the same branch, is the likelier counterpart. */
function weight(before: Placed, after: Placed): number {
  if (before.key !== after.key) {
    return 0
  }
  return before.place === after.place ? 6 : before.branch === after.branch ? 5 : 4
}

/** The longest run of equal steps in both lists, and what is left. Null when that takes too long. */
export function alignSteps<T extends Placed>(
  before: readonly T[],
  after: readonly T[]
): Alignment<T> | null {
  let start = 0
  while (isSame(before[start], after[start])) {
    start += 1
  }
  let end = 0
  while (
    end < Math.min(before.length, after.length) - start &&
    isSame(before.at(-1 - end), after.at(-1 - end))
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
    const alike = added.findIndex((other) => isSame(one, other))
    const at = alike === -1 ? added.findIndex(({ key }) => key === one.key) : alike
    if (at !== -1) {
      moved.push({ before: one, after: added.splice(at, 1)[0]! })
    }
    return at === -1
  })
  return { kept, moved, removed: gone, added }
}
