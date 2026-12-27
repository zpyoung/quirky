// The portable trajectory-history contract (FAB-71): typed, scoped, read-only questions over
// sanitized trajectory events. One pure implementation serves every backend (Observe's SQLite,
// TrajectDB, the in-memory fallback), so identical controls give identical answers; backends differ
// only in how events were collected. No SQL, prompts, reasoning or file contents ever appear here:
// steps carry public names or explicit unknowns, digests and counts.

import type { Known, TrajectoryOrigin, TrajectoryOutcome } from '../packages/plugin-sdk/trajectory'

export const TRAJECTORY_HISTORY_VERSION = 1

export const TRAJECTORY_HISTORY_LIMITS = {
  maxEventsScanned: 20_000,
  maxResults: 50,
  maxStepsPerAttempt: 512,
  maxCompareSteps: 256,
  maxSequenceLength: 8,
  maxEvidenceIds: 16
} as const

export type TrajectoryHistoryScope = { project: string; host: string }

export type TrajectoryAttemptRef = { project: string; host: string; run: string; attempt: string }

export const TRAJECTORY_UNAVAILABLE_REASONS = [
  'history_disabled',
  'database_absent',
  'storage_unavailable',
  'revoked',
  'timeout',
  'cancelled',
  'too_large',
  'invalid_filter',
  'invalid_cursor',
  'cross_project',
  'not_found'
] as const
export type TrajectoryUnavailableReason = (typeof TRAJECTORY_UNAVAILABLE_REASONS)[number]

/** Unavailable is its own answer, never an empty success: zero matches is `ok` with no rows. */
export type TrajectoryHistoryAnswerOf =
  | { status: 'ok'; value: TrajectoryHistoryPage }
  | { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string }
export type TrajectoryPatternAnswer =
  | { status: 'ok'; value: TrajectoryPatternResult }
  | { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string }
export type TrajectoryCohortAnswer =
  | { status: 'ok'; value: TrajectoryCohortResult }
  | { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string }
export type TrajectoryCompareAnswer =
  | { status: 'ok'; value: TrajectoryCompareResult }
  | { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string }

/** One currency at one cost quality. Micros stay text so sums never round. */
export type TrajectorySpendGroup = {
  currency: string
  quality: string
  micros: string
  requests: number
}

export type TrajectoryAttemptSummary = {
  ref: TrajectoryAttemptRef
  sessions: string[]
  origin: Known<TrajectoryOrigin>
  outcome: Known<TrajectoryOutcome>
  steps: TrajectoryHistoryStep[]
  stepsTotal: number
  stepsTruncated: boolean
  gaps: { reason: string; node: string | null }[]
  startedAt: Known<string>
  endedAt: Known<string>
  spend: TrajectorySpendGroup[]
  objectiveRevision: Known<string | null>
  branch: Known<string | null>
}

export type TrajectoryHistoryCoverage = {
  eventsScanned: number
  attemptsScanned: number
  /** Distinct gap reasons held events report; an empty list is not proof of completeness. */
  gaps: string[]
  truncated: boolean
}

export type TrajectoryHistoryPage = {
  version: typeof TRAJECTORY_HISTORY_VERSION
  attempts: TrajectoryAttemptSummary[]
  totalAttempts: number
  cursor: string | null
  more: boolean
  coverage: TrajectoryHistoryCoverage
}

export type TrajectoryTimelineQuery = {
  run?: string
  attempt?: string
  since?: string
  until?: string
  limit?: number
  cursor?: string | null
  signal?: AbortSignal
}

export type TrajectoryPattern = {
  sequence?: string[]
  tool?: string
  outcome?: TrajectoryOutcome
  hasFailure?: boolean
}

export type TrajectoryPatternMatch = {
  ref: TrajectoryAttemptRef
  matchedStepIndexes: number[]
  matchedNodes: string[]
}

export type TrajectoryPatternResult = {
  version: typeof TRAJECTORY_HISTORY_VERSION
  matches: TrajectoryPatternMatch[]
  scannedAttempts: number
  /** Attempts in scope; zero matches here is a real zero, not unavailable. */
  eligibleAttempts: number
  coverage: TrajectoryHistoryCoverage
}

export type TrajectoryCohortGroupBy = 'tool' | 'attemptOutcome' | 'model' | 'actor' | 'stepType'

export type TrajectoryCohortResult = {
  version: typeof TRAJECTORY_HISTORY_VERSION
  groupBy: TrajectoryCohortGroupBy
  groups: { key: Known<string>; attempts: number; calls: number; failures: number }[]
  totalAttempts: number
  totalCalls: number
  coverage: TrajectoryHistoryCoverage
}

export type TrajectoryCompareResult = {
  version: typeof TRAJECTORY_HISTORY_VERSION
  scope: TrajectoryHistoryScope
  left: TrajectoryAttemptRef
  right: TrajectoryAttemptRef
  method: 'bounded-alignment'
  commonSteps: number
  firstDivergence: {
    leftIndex: number | null
    rightIndex: number | null
    leftKey: string | null
    rightKey: string | null
  }
  leftOnly: { keys: string[]; total: number }
  rightOnly: { keys: string[]; total: number }
  evidence: { leftEvents: string[]; rightEvents: string[] }
  branchBoundary: { leftOrigin: Known<TrajectoryOrigin>; rightOrigin: Known<TrajectoryOrigin> }
  spend: {
    left: TrajectorySpendGroup[]
    right: TrajectorySpendGroup[]
    /** The shared prefix is one piece of work seen twice; combined spend counts it once. */
    sharedPrefixSteps: number
    combined: TrajectorySpendGroup[]
  }
  coverage: TrajectoryHistoryCoverage & { leftGaps: string[]; rightGaps: string[] }
}

export type TrajectoryHistoryStep = {
  key: string
  nodeId: string
  type: string
  /** Public tool/check name, or an explicit unknown. A fingerprinted name reads as unknown. */
  name: Known<string>
  outcome: Known<TrajectoryOutcome> | null
  events: string[]
  snapshot: Known<string | null>
}
