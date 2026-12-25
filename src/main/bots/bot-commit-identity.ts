const SHORTEST_COMMIT_ID = 7

/** Whether two commit ids, either of which may be abbreviated or uppercase, name one commit. */
export function isSameCommit(a: string, b: string): boolean {
  const left = a.toLowerCase()
  const right = b.toLowerCase()
  return (
    Math.min(left.length, right.length) >= SHORTEST_COMMIT_ID &&
    (left.startsWith(right) || right.startsWith(left))
  )
}
