/** Stamps the order in which a recording wrote requests, payloads and effects. */
export type WriteOrdinal = () => number

/** One counter shared by all three lists, so they are ordered against each other. */
export function createWriteOrdinal(): WriteOrdinal {
  let written = 0
  return () => ++written
}
