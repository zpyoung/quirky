import type { TrajectoryEvent } from './trajectory.js'

export declare const TRACE_PATTERNS_VERSION: 1
export declare const TRACE_REPEATED_FAILURE: TracePatternRef
export declare const TRACE_ALTERNATING_FAILURES: TracePatternRef
export declare const TRACE_REPEATED_TOOL_FAILURE: TracePatternRef
export declare const TRACE_EVICTION_RECOVERY: TracePatternRef
export declare const TRACE_PATTERNS: readonly TracePatternRef[]

export type TracePatternRef = { id: string; version: number }

export type TraceSignalFact = {
  pattern: TracePatternRef
  presence: 'present' | 'absent' | 'unknown'
  actionableAt: number | null
  costAfterMicros: number | null
  timeAfterMs: number | null
  intervention: string | null
}

export type TraceAttemptFacts = {
  signals: TraceSignalFact[]
  /** Failed check event ids, in time order. Identifiers only. */
  failureIds: string[]
  /** Every failure of the tool that failed repeatedly first, in time order. Empty without one. */
  toolFailureIds: string[]
  outcome: { status: 'succeeded' | 'failed' | 'unknown'; at: number | null }
  startedAt: number
  endedAt: number | null
  durationMs: number | null
  model: string | null
  modelAmbiguous: boolean
  cost: { micros: number | null; quality: 'reported' | 'estimated' | 'partial' | 'unavailable' }
  /** Every event of the attempt was complete and dated, and a check was observed. */
  isComplete: boolean
}

/** Facts as they may leave the host: internal failure event ids stay behind. */
export type TraceAttemptFactsWire = Omit<TraceAttemptFacts, 'failureIds' | 'toolFailureIds'>

export declare function traceAttemptFactsWire(facts: TraceAttemptFacts): TraceAttemptFactsWire

/** Null when the attempt has no dated event, so nothing about it can be claimed. */
export declare function deriveTraceAttemptFacts(
  events: readonly TrajectoryEvent[],
  attempt: string,
  run: string
): TraceAttemptFacts | null
