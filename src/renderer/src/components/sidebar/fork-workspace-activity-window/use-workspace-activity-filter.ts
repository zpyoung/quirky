import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { useNow } from '@/hooks/use-now'
import { hydrateWorkspaceActivityWindow } from '../../../../../shared/fork-workspace-activity-window/workspace-activity-window'
import { workspaceActivityWindowDays } from '../../../../../shared/fork-workspace-activity-window/workspace-activity-recency'
import type { ForkFilterChromeState } from './workspace-filter-chrome'
import type { WorkspaceActivityFilterContext } from './workspace-activity-filter'
import { selectWorkspaceActivityFilterInputs } from './workspace-activity-filter-context'

export type { WorkspaceActivityFilterContext } from './workspace-activity-filter'
export { getWorkspaceActivityFilterContext } from './workspace-activity-filter-context'

// Why: a time-based window must age workspaces out on a quiet sidebar, so the
// cutoff re-evaluates on the shared minute clock instead of waiting for store traffic.
export const WORKSPACE_ACTIVITY_CUTOFF_TICK_MS = 60_000

/**
 * Referentially stable activity context for the sidebar visibility memos: it changes only when
 * one of its inputs changes or, for a time-based window, when the cutoff clock ticks. The window
 * and custom days come from `source` when given (a view's), otherwise from the store.
 */
export function useWorkspaceActivityFilter(
  source?: Pick<ForkFilterChromeState, 'workspaceActivityWindow' | 'workspaceActivityCustomDays'>
): WorkspaceActivityFilterContext {
  const inputs = useAppStore(useShallow(selectWorkspaceActivityFilterInputs))
  const { workspaceActivityWindow, workspaceActivityCustomDays } = source
    ? hydrateWorkspaceActivityWindow(source)
    : inputs
  const timeBased =
    workspaceActivityWindowDays(workspaceActivityWindow, workspaceActivityCustomDays) !== null
  const tick = useNow(WORKSPACE_ACTIVITY_CUTOFF_TICK_MS, timeBased)
  // Why: `now` only feeds a cutoff, so a window without one pins it and stays identity-stable
  // across the shared clock's unrelated ticks. The clock catches up one frame after enabling.
  const now = timeBased ? tick : 0
  return useMemo(
    () => ({ ...inputs, workspaceActivityWindow, workspaceActivityCustomDays, now }),
    [inputs, workspaceActivityWindow, workspaceActivityCustomDays, now]
  )
}
