// Short relative time for a commit list (just now / Xm / Xh / Xd / Xmo / Xy).
// `timestampMs` is epoch ms, the unit GitHistoryItem.timestamp already carries.
// Split from mobile-git-history so pure formatters (file blame, the commit graph)
// do not drag the history-read RPC operations into closures that only format.
export function formatCommitTime(timestampMs: number | null | undefined, nowMs: number): string {
  // Nullish — not falsy — so a real epoch-0 timestamp still formats.
  if (timestampMs == null) {
    return ''
  }
  const delta = nowMs - timestampMs
  if (delta < 60_000) {
    return 'just now'
  }
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return `${hours}h`
  }
  const days = Math.floor(hours / 24)
  if (days < 30) {
    return `${days}d`
  }
  const months = Math.floor(days / 30)
  if (months < 12) {
    return `${months}mo`
  }
  return `${Math.floor(months / 12)}y`
}
