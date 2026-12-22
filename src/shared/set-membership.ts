/** Whether two sets hold the same members. */
export function setsEqual<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  if (left.size !== right.size) {
    return false
  }
  for (const value of left) {
    if (!right.has(value)) {
      return false
    }
  }
  return true
}

/** A copy of `current` with `value` added if it was absent, removed if it was present. */
export function toggleSetMember<T>(current: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(current)
  if (!next.delete(value)) {
    next.add(value)
  }
  return next
}
