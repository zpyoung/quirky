export type SystemMemoryLevel = 'none' | 'moderate' | 'critical'

// Chromium's macOS thresholds on available memory (free plus file-backed), in KiB.
const MODERATE_KB = 1200 * 1024
const CRITICAL_KB = 800 * 1024

type MemoryInfo = Partial<Record<'free' | 'fileBacked', number>>

/** An unreadable sample never counts as pressure. */
export function readSystemMemoryLevel(
  read: () => MemoryInfo = () => process.getSystemMemoryInfo()
): SystemMemoryLevel {
  try {
    const info = read()
    const kb = (info.free ?? Number.NaN) + (info.fileBacked ?? Number.NaN)
    if (!Number.isFinite(kb) || kb < 0 || kb > MODERATE_KB) {
      return 'none'
    }
    return kb > CRITICAL_KB ? 'moderate' : 'critical'
  } catch {
    return 'none'
  }
}
