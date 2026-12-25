export const ATTEMPT_HISTORY_VERSION: 1
export const ATTEMPT_HISTORY_EVENT_LIMIT: 500

export type AttemptAction = {
  kind: 'action'
  id: string
  attempt: { n: number; attempt: number }
  /** Opaque. Equal only for the same objective revision and queue item. */
  scope: string
  actor: 'agent' | 'host' | 'user'
  /** What the action ran against, excluding the worker's own edits. Null means unknown. */
  input: string | null
  /** SHA-256 of `normalizeAttemptCommand(command)`. Never the command itself. */
  command: string
  outcome: 'succeeded' | 'failed' | 'unknown'
  /** SHA-256 over `normalizeFailureOutput(output)`. Only for a failed action. */
  errorSignature: string | null
  /** Whether the workspace materially changed since the previous event. */
  change: 'changed' | 'unchanged' | 'unknown'
  checkDelta: 'improved' | 'unchanged' | 'worse' | 'unknown'
  /** Activity since the previous event that has no event of its own. Null means unknown. */
  otherActivity: number | null
}

/** Marks missing events. A repeat can't be claimed across one. */
export type AttemptGap = {
  kind: 'gap'
  id: string
  reason: 'dropped' | 'restart' | 'disconnected' | 'unreadable'
  missing: number | null
}

export type AttemptHistoryEvent = AttemptAction | AttemptGap

export type AttemptHistory = {
  version: 1
  /** `checks-only` producers can't see the commands a worker ran. */
  coverage: 'all-actions' | 'checks-only'
  /** `incomplete` means recording stopped before the work did. */
  ending: 'running' | 'complete' | 'incomplete'
  /** Oldest first, with unique IDs. */
  events: AttemptHistoryEvent[]
}

export type AttemptHistoryReading =
  | { history: AttemptHistory; problem: null }
  | { history: null; problem: 'unsupported_version' | 'malformed_history' }

/** Validates the value, so wire data can be passed as received. */
export function readAttemptHistory(value: unknown): AttemptHistoryReading

/** Equal for the same command on the same input in one scope. Null when that can't be known. */
export function attemptActionKey(event: AttemptHistoryEvent): string | null

/** Collapses spacing that has no meaning to the shell. */
export function normalizeAttemptCommand(command: string): string

/** Drops colors, times, durations, timing shares and absolute directories. Keeps names and counts. */
export function normalizeFailureOutput(output: string): string
