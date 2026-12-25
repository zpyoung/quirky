import type { AttemptHistoryReading } from './attempt-history.js'

/** Values are untyped: several cases are deliberately unreadable. */
export const ATTEMPT_HISTORY_FIXTURES: {
  name: string
  value: Record<string, unknown>
  problem: AttemptHistoryReading['problem']
  /** IDs of events with one `attemptActionKey`, in order. Events that match nothing are left out. */
  sameActions: string[][]
}[]
