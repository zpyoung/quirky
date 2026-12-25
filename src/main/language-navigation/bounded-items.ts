/** Keeps items in order until either budget is spent. */
export function bounded<Item>(
  items: readonly Item[],
  limit: number,
  maxBytes: number
): { kept: Item[]; omitted: number; bytes: number } {
  let bytes = 0
  const kept: Item[] = []
  for (const item of items.slice(0, limit)) {
    // One more for the comma between two items.
    const size = Buffer.byteLength(JSON.stringify(item)) + 1
    if (bytes + size > maxBytes) {
      break
    }
    bytes += size
    kept.push(item)
  }
  return { kept, omitted: items.length - kept.length, bytes }
}
