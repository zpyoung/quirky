export type UsagePercentageDisplay = 'used' | 'remaining'

// Profiles without a saved preference keep the consumption meter.
export const DEFAULT_USAGE_PERCENTAGE_DISPLAY: UsagePercentageDisplay = 'used'

export function normalizeUsagePercentageDisplay(value: unknown): UsagePercentageDisplay {
  return value === 'remaining' ? value : DEFAULT_USAGE_PERCENTAGE_DISPLAY
}

function roundBoundedPercent(percent: number): number {
  return Math.round(Math.max(0, Math.min(percent, 100)))
}

export function clampUsedPercent(usedPercent: number): number {
  return Number.isFinite(usedPercent) ? roundBoundedPercent(usedPercent) : 0
}

export function getDisplayedUsagePercentage(
  usedPercent: number,
  display: UsagePercentageDisplay
): number {
  if (!Number.isFinite(usedPercent)) {
    // Invalid usage should never show up as a full remaining allowance.
    return 0
  }
  // Round before taking the complement so the bar and label agree at half percents.
  const used = roundBoundedPercent(usedPercent)
  return display === 'used' ? used : 100 - used
}
