type Row = { id: string; createdAt?: number; lastActivityAt: number }

/** Standalone twin of the folder workspace ordering; a worker cannot import it. */
export function run(input: { rootId: string; rows: Row[] }): { order: number[] } {
  const { rootId, rows } = input
  const order = rows.map((_, index) => index)
  order.sort((left, right) => {
    const a = rows[left]
    const b = rows[right]
    if (a.id === rootId) {
      return -1
    }
    if (b.id === rootId) {
      return 1
    }
    return (b.createdAt ?? b.lastActivityAt) - (a.createdAt ?? a.lastActivityAt)
  })
  return { order }
}
