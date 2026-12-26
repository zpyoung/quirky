export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested).sort(([a], [b]) => a.localeCompare(b)))
      : nested
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Applies what `changed` added to and removed from `before` to `base`, in the order of `base`. */
export function mergeList<T>(before: readonly T[], changed: readonly T[], base: readonly T[]): T[] {
  const kept = base.filter((item) => changed.includes(item) || !before.includes(item))
  return [...new Set([...kept, ...changed.filter((item) => !before.includes(item))])]
}

/** Lays only what the user changed over the host's current value, so nothing changed elsewhere reverts. */
export function mergeUserChanges(before: unknown, next: unknown, live: unknown): unknown {
  if (Array.isArray(before) && Array.isArray(next) && Array.isArray(live)) {
    return mergeList<unknown>(before, next, live)
  }
  if (!isRecord(before) || !isRecord(next) || !isRecord(live)) {
    return next
  }
  const merged = { ...live }
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    if (canonicalJson(before[key]) === canonicalJson(next[key])) {
      continue
    }
    if (next[key] === undefined) {
      delete merged[key]
    } else {
      merged[key] = mergeUserChanges(before[key], next[key], live[key])
    }
  }
  return merged
}
