export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value))
}

/** The first items that fit into `bytes` as members of a JSON array. */
export function itemsWithin<Item>(items: readonly Item[], bytes: number): Item[] {
  let left = bytes
  const end = items.findIndex((item) => {
    left -= jsonBytes(item) + 1
    return left < 0
  })
  return end === -1 ? [...items] : items.slice(0, end)
}
