type LoopAttemptKey = { n: number; attempt: number }
/** An unknown cost is null with the quality `unavailable`, never zero. */
type LoopCost = {
  micros: number | null
  quality: 'reported' | 'estimated' | 'partial' | 'unavailable'
}
/**
 * What one loop did. Experimental. Null means unknown, or that it doesn't apply; it is never zero.
 * Times are epoch milliseconds, and each list is oldest first.
 */
export type LoopRecord = {
  version: 1
  id: string
  /** Compare it only for equality. */
  revision: string
  purpose: 'live' | 'replay' | 'shadow'
  workspace: 'git' | 'folder'
  state: 'open' | 'ended'
  pauseReason: string | null
  /** Null while open. `stopped` is neither a success nor a failure, and nobody records who did it. */
  outcome: 'verified' | 'finished-unverified' | 'stopped' | null
  startedAt: number
  endedAt: number | null
  iterations: number
  objective: {
    class: 'standard' | 'complete' | 'improve' | 'maintain'
    revision: number | null
    /** Signals that must pass. An evaluator's or a rubric's pass is a model's judgment. */
    signals: { command: number; evaluator: number; rubric: number }
  }
  policy: {
    preset: 'until-done' | 'interval' | 'queue'
    sessionPolicy: 'fresh' | 'continue'
    /** While set, it decides what a new worker inherits and `sessionPolicy` decides nothing. */
    handoff: 'continue' | 'handoff' | 'evidence-only' | 'clean' | 'adaptive' | null
    /** Progress advice: only recorded, or also acted on. */
    advice: 'advise' | 'act' | null
    pacing: 'on-idle' | 'interval'
    asksBeforeNext: boolean
    checkpointRecovery: 'ask' | 'automatic' | null
    limits: ('cost' | 'time' | 'iterations' | 'resets' | 'concurrency')[]
    edited: boolean
  }
  roles: {
    worker: { agent: string; model: string | null }
    judge: 'claude' | 'codex' | null
  }
  total: {
    cost: LoopCost
    /** What the owner entered for usage nobody measured. It isn't part of `cost`. */
    assumedMicros: number
    activeMs: number | null
    /** Pacing, limit resets and people together, so never human time. */
    waitingMs: number | null
  }
  interventions: {
    steerNotes: number
    limitsLoosened: { personClient: number; other: number } | null
    /**
     * The result someone chose between ones that trade off, even if it was withdrawn since. Null
     * when there is no choice now, also when one was taken back.
     */
    resultChosen: { checkpoint: number; personClient: boolean } | null
  }
  attempts: (LoopAttemptKey & {
    objectiveRevision: number | null
    /**
     * With a handoff policy, whether it got a new session. Without one, what the loop's setting
     * asked for, or `fresh` after a crash.
     */
    sessionPolicy: 'fresh' | 'continue' | null
    restored: boolean
    /** True is certain. An edit made while the app restarted is missed. */
    steered: boolean
    disposition:
      | 'advanced'
      | 'unchanged'
      | 'regressed'
      | 'unverified'
      | 'crashed'
      | 'stopped'
      | 'interrupted'
    startedAt: number
    endedAt: number
    activeMs: number | null
    waitingMs: number | null
    /** Can include an amount the owner entered, and is `partial` if it does. */
    cost: LoopCost
    changedPaths: number | null
    /** `unknown` also counts a metric that has no target to pass. */
    checks: { passed: number; failed: number; unknown: number; dropped: number }
  })[]
  decisions: {
    seq: number
    at: number
    attempt: LoopAttemptKey | null
    outcome:
      | 'observing'
      | 'iterating'
      | 'waiting'
      | 'item-succeeded'
      | 'succeeded'
      | 'capped'
      | 'best-effort'
      | 'paused'
      | 'stopped'
    reason: string | null
    progress: 'progress' | 'no-material-change' | 'regression' | 'unknown' | null
    unmet: { failed: number; unmeasured: number }
  }[]
  checkpoints: {
    seq: number
    at: number
    attempt: LoopAttemptKey | null
    objectiveRevision: number
    standing: 'better' | 'same' | 'worse' | 'unknown'
    eligible: boolean
    withdrawn: boolean
  }[]
  restores: {
    seq: number
    at: number
    checkpoint: number
    trigger: 'automatic' | 'user' | null
    state: 'applying' | 'applied' | 'rolled-back' | 'conflict' | null
  }[]
  ownerDecisions: {
    id: string
    kind: 'restore' | 'reset' | null
    state:
      | 'pending'
      | 'approved'
      | 'declined'
      | 'superseded'
      | 'applied'
      | 'failed'
      | 'unknown'
      | null
    askedAt: number
    waitedMs: number | null
  }[]
  /** What the lists above lack. `iterations` have no attempt record, as in a Standard loop. */
  omitted: {
    attempts: number
    decisions: number
    checkpoints: number
    restores: number
    ownerDecisions: number
    iterations: number
  }
}

export type LoopHistoryContext = {
  list(input: {
    projectKey: string
    cursor?: string
    limit?: number
  }): Promise<{ items: { id: string; revision: string }[]; cursor: string | null }>
  read(input: { projectKey: string; id: string }): Promise<LoopRecord>
}
