import type { MetricDefinition, ObjectiveMeasurement } from './objective-comparison.js'

/** Attempts are named; an attempt's lane is its place among the `reserved` events. */
export type ParallelAttemptEvent =
  /** Every attempt of every wave is reserved before the first is sent. */
  | { type: 'reserved'; attempt: string; wave: number; boundMicros: number }
  | { type: 'sent'; attempt: string }
  | {
      type: 'ended'
      attempt: string
      /** `unproven` when nobody saw the process end, so its files may still change. */
      proof: 'exited' | 'unproven'
      /** Null when the usage can't be read. */
      costMicros: number | null
    }
  /** `content` stands for the digest of the files and named outputs. */
  | { type: 'submitted'; attempt: string; content: string }
  /** No more submissions for this wave. Copies are told apart here, before any check. */
  | { type: 'closed'; wave: number }
  | { type: 'checked'; attempt: string; verdict: 'passed' | 'failed' | 'unknown' }
  /** The next wave starts. `picked` is the attempt someone proposes to build on, if any. */
  | { type: 'advanced'; wave: number; picked: string | null }
  /** The results were compared. Nothing may change them any more. */
  | { type: 'froze' }

/** Replay the events in order, then compare what the attempts came to. */
export const PARALLEL_ATTEMPT_FIXTURES: {
  name: string
  /** Content of the start, which is also the first parent. */
  start: string
  events: ParallelAttemptEvent[]
  expected: {
    /** Results that may be applied, in lane order. At most one of them ever is. */
    eligible: string[]
    /** Attempts that ended with the start's own content. */
    unchanged: string[]
    /** Each copy with the attempt it repeats. */
    duplicates: [string, string][]
    /** Attempts with files that came too late or from work not seen to end. */
    late: string[]
    /** What the last wave was built on: an attempt, or `start`. */
    parent: string
    heldMicros: number
  }
}[]

export type MatchedRun = {
  /** Content the run started from. */
  start: string
  objective: string
  environment: string
  /** One entry per worker, in order. */
  workers: string[]
  shareMicros: number
  /** Checks included; null when any of it is unknown. */
  spentMicros: number | null
  /** Measurements of the result it ended with, by metric; null when it settled on none. */
  result: Record<string, ObjectiveMeasurement> | null
}

/** One parallel and one one-at-a-time run of the same work. */
export const MATCHED_RUN_FIXTURES: {
  name: string
  metrics: MetricDefinition[]
  parallel: MatchedRun
  sequential: MatchedRun
  expected: 'parallel' | 'sequential' | 'same' | 'inconclusive'
}[]
