import type { WorkspaceCleanupRun } from '../shared/workspace-cleanup-run'
import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'

// Let the window restore its terminals and session drafts before the first evidence read.
export const STARTUP_DELAY_MS = 2 * 60 * 1000
export const HOURLY_MS = 60 * 60 * 1000
// One settings write per toggle; coalesce a burst of them into one run.
export const SETTINGS_DEBOUNCE_MS = 10 * 1000
const MAX_SCHEDULED_DELAY_MS = 12 * HOURLY_MS
// Idling only as long as a run took let a profile with thousands of workspaces scan half of every day.
const IDLE_PER_RUN_RATIO = 5
const MAX_FAILURE_BACKOFF_EXPONENT = 3

/** Idle several times as long as the last run took (1 h to 12 h), so a slow profile scans a small share of the day.
 *  Repeated failed runs back off exponentially instead of retrying hourly. */
export function scheduledDelayAfterRun(ranMs: number, consecutiveFailures = 0): number {
  const floorMs =
    consecutiveFailures > 0
      ? HOURLY_MS * 2 ** Math.min(consecutiveFailures - 1, MAX_FAILURE_BACKOFF_EXPONENT)
      : HOURLY_MS
  return Math.min(MAX_SCHEDULED_DELAY_MS, Math.max(floorMs, ranMs * IDLE_PER_RUN_RATIO))
}

/** Tracks failure backoff across scheduled cleanup runs. */
export class ScheduledCleanupPacer {
  private consecutiveFailures = 0

  async measureRun(run: () => Promise<Pick<WorkspaceCleanupRun, 'error'>>): Promise<number> {
    const startedAt = performance.now()
    let hadError = false
    try {
      hadError = (await run()).error !== undefined
    } catch (error) {
      this.consecutiveFailures += 1
      throw error
    }
    this.consecutiveFailures = hadError ? this.consecutiveFailures + 1 : 0
    return Math.max(0, performance.now() - startedAt)
  }

  nextDelayMs(ranMs: number): number {
    return scheduledDelayAfterRun(ranMs, this.consecutiveFailures)
  }
}

/** How long a launch waits for its first run: a run that finished before the restart still earns its
 *  idle time, so restarting often does not re-read every workspace each time. */
function startupDelayAfterLastRun(
  lastRun: { startedAt: number; finishedAt: number } | undefined,
  now: number
): number {
  if (!lastRun) {
    return STARTUP_DELAY_MS
  }
  const ranMs = lastRun.finishedAt - lastRun.startedAt
  const sinceMs = now - lastRun.finishedAt
  // A clock set back would otherwise hold the first run off for as long as it was moved.
  if (!Number.isFinite(ranMs) || !Number.isFinite(sinceMs) || ranMs < 0 || sinceMs < 0) {
    return STARTUP_DELAY_MS
  }
  return Math.max(STARTUP_DELAY_MS, scheduledDelayAfterRun(ranMs) - sinceMs)
}

/** Calls `reschedule` with a later startup delay when the last completed run's idle time outlasts the
 *  usual one. A run that ended in an error (cancelled at quit) read only part of the fleet and earns none. */
export async function deferStartupRun(
  historyDirectory: string,
  reschedule: (delayMs: number) => void
): Promise<void> {
  try {
    const lastRun = (await readWorkspaceCleanupRunHistory(historyDirectory)).find(
      (run) => run.error === undefined
    )
    const delayMs = startupDelayAfterLastRun(lastRun, Date.now())
    if (delayMs > STARTUP_DELAY_MS) {
      reschedule(delayMs)
    }
  } catch (error) {
    console.error('[workspace-cleanup] Could not read the last run before startup', error)
  }
}

/** With only chat history on, hourly ticks before its sweep is due run nothing, so report the one that does. */
export function reportedWorkspaceCleanupNextRunAt(args: {
  nextRunAt: number | null
  nextTrigger: WorkspaceCleanupRun['trigger'] | null
  rulesOn: boolean
  chatHistoryOn: boolean
  chatHistoryDueAt: () => number
}): number | null {
  const next = args.nextRunAt
  if (next === null || (!args.rulesOn && !args.chatHistoryOn)) {
    return null
  }
  if (args.rulesOn || args.nextTrigger !== 'hourly') {
    return next
  }
  // Rule-less ticks finish at once, so each later tick is an hour on.
  const due = args.chatHistoryDueAt()
  return due <= next ? next : next + Math.ceil((due - next) / HOURLY_MS) * HOURLY_MS
}
