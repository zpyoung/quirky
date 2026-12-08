let nextRowKeyCounter = 0
const stableRowKeys = new WeakMap<object, string>()

export function getStableRowKey(item: object): string {
  const existing = stableRowKeys.get(item)
  if (existing) {
    return existing
  }
  nextRowKeyCounter += 1
  const created = `row_${nextRowKeyCounter}`
  stableRowKeys.set(item, created)
  return created
}

export function replaceWithStableRowKey<T extends object>(prevItem: T, nextItem: T): T {
  const existing = stableRowKeys.get(prevItem)
  if (existing) {
    stableRowKeys.set(nextItem, existing)
  }
  return nextItem
}
