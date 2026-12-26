export declare const PROGRESS_MATCHER_VERSION: 1
export declare const PROGRESS_PATTERNS: readonly ProgressPattern[]
export declare const PROGRESS_MATCHER_THRESHOLDS: {
  identicalFailures: number
  unchangedReads: number
  alternationRuns: number
}

export type ProgressPattern =
  | 'identical-failure-retry'
  | 'unchanged-read'
  | 'alternation'
  | 'spend-without-gain'
  | 'overlapping-delegation'
  | 'regression'

export type ProgressMatchKind =
  | 'read'
  | 'command'
  | 'check'
  | 'edit'
  | 'delegate'
  | 'investigation'
  | 'wait'
  | 'gap'

export type ProgressMatchActor = 'agent' | 'child' | 'host' | 'user' | 'reviewer'

/**
 * One sanitized observable action. `command`, `approach` and `errorSignature` are SHA-256 digests;
 * `input` is a digest or token for the snapshot the action ran against (for a read, the source and
 * its revision, so a necessary reread after a change is a different input). No raw text travels.
 */
export type ProgressMatchEvent = {
  id: string
  kind: ProgressMatchKind
  scope: string
  actor: ProgressMatchActor
  at: number | null
  attempt: string | null
  input: string | null
  command: string | null
  approach: string | null
  outcome: 'succeeded' | 'failed' | 'unknown'
  errorSignature: string | null
  materialChange: boolean | null
  checkDelta: 'improved' | 'unchanged' | 'worse' | 'unknown'
  costUsd: number | null
  intent: 'review' | 'implementation' | null
  phase: 'start' | 'complete' | null
}

export type ProgressMatcherOptions = {
  ending?: 'running' | 'complete' | 'incomplete'
  coverage?: 'all-actions' | 'checks-only'
  maxUnverifiedUsd?: number | null
  maxUnverifiedMs?: number | null
}

export type ProgressFinding = {
  version: typeof PROGRESS_MATCHER_VERSION
  pattern: ProgressPattern
  scope: string
  actor: ProgressMatchActor
  status: 'open' | 'recovered'
  reason: string
  confidence: 'high' | 'medium' | 'low'
  evidence: string[]
  attempts: string[]
  missingEvidence: string[]
  count: number
  firstIndex: number
  lastIndex: number
  resolution: { kind: string; eventIds: string[] } | null
}

export type ProgressMatchResult = {
  version: typeof PROGRESS_MATCHER_VERSION
  findings: ProgressFinding[]
  suppressed: { pattern: ProgressPattern; reason: string; eventIds: string[] }[]
  coverage: {
    complete: boolean
    gaps: string[]
    malformed: number
    ending: 'running' | 'complete' | 'incomplete'
  }
}

export type ProgressObserver = {
  observe(event: ProgressMatchEvent): ProgressFinding[]
  result(ending?: ProgressMatchResult['coverage']['ending']): ProgressMatchResult
  findings(): ProgressFinding[]
  reset(): void
}

export type ProgressMatcherCase = {
  name: string
  events: ProgressMatchEvent[]
  expect: ProgressPattern[]
  ending?: ProgressMatchResult['coverage']['ending']
}

export type ProgressMatcherScore = {
  cases: number
  truePositives: number
  falsePositives: number
  falseNegatives: number
  precision: number
  recall: number
  overhead: { events: number; findings: number }
  failures: { name: string; missing: ProgressPattern[]; unexpected: ProgressPattern[] }[]
}

export declare function isProgressMatchEvent(value: unknown): value is ProgressMatchEvent
export declare function createProgressObserver(options?: ProgressMatcherOptions): ProgressObserver
export declare function matchProgressEvents(
  events: readonly ProgressMatchEvent[],
  options?: ProgressMatcherOptions
): ProgressMatchResult
export declare function scoreProgressMatcher(
  cases: readonly ProgressMatcherCase[],
  options?: ProgressMatcherOptions
): ProgressMatcherScore
