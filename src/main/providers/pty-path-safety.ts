import { posix } from 'node:path'

// Why: both PTY spawn paths (default terminal cwd + hidden usage probes) gate a
// security boundary here — an empty or "/" cwd triggers the unbounded file discovery this guard exists to prevent. Keep the
// detection in one place so a fix to one enforcement path can't skip the other.
export function isRootLikePath(path: string | null | undefined): boolean {
  const trimmed = path?.trim() ?? ''
  if (!trimmed) {
    return true
  }
  // A filesystem root is its own parent.
  const normalized = posix.normalize(trimmed)
  return posix.dirname(normalized) === normalized
}
