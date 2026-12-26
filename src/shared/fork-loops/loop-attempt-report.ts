import type { ProgressFinding } from '../../packages/plugin-sdk/progress-matcher'
import type { LoopAttempt } from './loop-attempt'
import type { LoopAttemptFinding } from './loop-attempt-signals'

export const LOOP_ATTEMPT_REPORT_LIMIT = 200

export type LoopAttemptReport = {
  version: 1
  /** Oldest first. */
  attempts: LoopAttempt[]
  /** Older attempts that exist but aren't in `attempts`. */
  omitted: number
  /** Advice about the current scope. The loop never acts on it by itself. */
  findings: LoopAttemptFinding[]
  /**
   * Shared-matcher findings over the same attempts (FAB-66). Advisory evidence for the referee
   * and a reader; recording them never pauses, resets or completes the loop.
   */
  progressFindings?: ProgressFinding[]
}
