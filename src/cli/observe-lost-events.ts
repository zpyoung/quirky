type LostEvents = { refused: number; removed: number; missing?: number }

/** Null when nothing is known to be lost. */
export function formatLost({ refused, removed, missing = 0 }: LostEvents): string | null {
  const parts = [
    [refused, 'refused'],
    [removed, 'past the limits'],
    [missing, 'never arrived']
  ] as const
  const lost = parts.filter(([count]) => count > 0)
  return lost.length ? lost.map(([count, why]) => `${count} ${why}`).join(', ') : null
}
