import type { AutomationRun } from './automations-types'

/** Folded runs keep their first occurrence's timestamps, so the latest occurrence is when it last ran. */
export function getAutomationRunLastRunAt(
  run: Pick<
    AutomationRun,
    'dispatchedAt' | 'startedAt' | 'createdAt' | 'occurrenceCount' | 'lastOccurrenceAt'
  >
): number {
  const at = run.dispatchedAt ?? run.startedAt ?? run.createdAt
  return (run.occurrenceCount ?? 1) > 1 && run.lastOccurrenceAt && run.lastOccurrenceAt > at
    ? run.lastOccurrenceAt
    : at
}
