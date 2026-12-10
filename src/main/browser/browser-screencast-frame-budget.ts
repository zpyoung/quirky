import type { BrowserScreencastFrameBudget } from './browser-screencast-stream-types'

// A capped lane shared by different viewers must meet the tightest size, quality and pacing.
export function mergeBrowserScreencastFrameBudgets(
  budgets: readonly BrowserScreencastFrameBudget[]
): BrowserScreencastFrameBudget | null {
  let merged: BrowserScreencastFrameBudget | null = null
  for (const budget of budgets) {
    merged = merged
      ? {
          quality: Math.min(merged.quality, budget.quality),
          maxWidth: Math.min(merged.maxWidth, budget.maxWidth),
          maxHeight: Math.min(merged.maxHeight, budget.maxHeight),
          everyNthFrame: Math.min(merged.everyNthFrame, budget.everyNthFrame),
          minFrameIntervalMs: Math.max(merged.minFrameIntervalMs, budget.minFrameIntervalMs)
        }
      : { ...budget }
  }
  return merged
}

export function browserScreencastFrameBudgetsEqual(
  a: BrowserScreencastFrameBudget,
  b: BrowserScreencastFrameBudget
): boolean {
  return (
    a.quality === b.quality &&
    a.maxWidth === b.maxWidth &&
    a.maxHeight === b.maxHeight &&
    a.everyNthFrame === b.everyNthFrame &&
    a.minFrameIntervalMs === b.minFrameIntervalMs
  )
}
