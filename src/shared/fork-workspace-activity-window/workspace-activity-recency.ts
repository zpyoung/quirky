import { getWorktreeVisitTimestamp, type WorktreeVisitOwner } from '../worktree/visit-recency'
import type { WorkspaceActivityWindow } from './workspace-activity-window'

const DAY_MS = 86_400_000

/** The days a time-based window spans; null for All and Live only. */
export function workspaceActivityWindowDays(
  window: WorkspaceActivityWindow,
  customDays: number
): number | null {
  switch (window) {
    case 'today':
      return 1
    case 'week':
      return 7
    case 'month':
      return 30
    case 'custom':
      return customDays
    case 'all':
    case 'live-only':
      return null
  }
}

/** The oldest activity a window keeps; null for a window that is not a time span. */
export function workspaceActivityCutoff(
  window: WorkspaceActivityWindow,
  customDays: number,
  now: number
): number | null {
  const days = workspaceActivityWindowDays(window, customDays)
  return days === null ? null : now - days * DAY_MS
}

/** A workspace's latest activity or recorded visit, else when it was created. */
export function workspaceActivityTime(
  workspace: WorktreeVisitOwner & { lastActivityAt: number; createdAt?: number },
  visitStamps: readonly (Readonly<Record<string, number>> | undefined)[],
  fallbackCreatedAt = 0
): number {
  return (
    Math.max(
      workspace.lastActivityAt || 0,
      ...visitStamps.map((stamps) => getWorktreeVisitTimestamp(stamps, workspace) ?? 0)
    ) ||
    (workspace.createdAt ?? fallbackCreatedAt)
  )
}
