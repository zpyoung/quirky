/** The items after `cursor`, which is the key of the last one of an earlier page. */
export function pageAfter<T>(
  all: readonly T[],
  { cursor, limit }: { cursor?: unknown; limit: number },
  keyOf: (item: T) => string
): { items: T[]; cursor: string | null } {
  const offset = cursor === undefined ? 0 : all.findIndex((item) => keyOf(item) === cursor) + 1
  if (cursor !== undefined && offset === 0) {
    throw new Error('cursor_expired')
  }
  const items = all.slice(offset, offset + limit)
  const last = items.at(-1)
  return { items, cursor: last && offset + items.length < all.length ? keyOf(last) : null }
}
