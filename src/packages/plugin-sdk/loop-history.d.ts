type LoopAttemptKey = { n: number; attempt: number }
/** An unknown cost is null with the quality `unavailable`, never zero. */
type LoopCost = {
  micros: number | null
  quality: 'reported' | 'estimated' | 'partial' | 'unavailable'
}
/**
 * What one loop did. Experimental. Null means unknown, or that it doesn't apply; it is never zero.
 * Times are epoch milliseconds, and each list is oldest first. A host that doesn't know agent plans
 * and races leaves the optional fields out, and has no loop that uses them.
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
    /** What the loop may not go past without a person. A later host can add codes. */
    limits: (
      | 'cost'
      | 'time'
      | 'iterations'
      | 'resets'
      | 'concurrency'
      | 'agent-changes'
      | 'critic-reviews'
      | 'races'
      | 'reset-approval'
    )[]
    /** What a stalled loop may try, whether agents take turns, and who reviews finished work. */
    agents?: {
      exploration: 'keep-going' | 'new-approach' | 'other-agents'
      takesTurns: boolean
      critic: { agent: string; model: string | null } | null
    } | null
    /** Whether several agents may work on the goal at once, each in its own copy of the files. */
    race?: { workers: number; waves: number; onStall: boolean } | null
    asksBeforeReset?: boolean
    edited: boolean
  }
  roles: {
    /** The agent the loop was started with. */
    worker: { agent: string; model: string | null }
    /**
     * Another agent or model worked on the loop, or its settings let one. `worker.model` is null then,
     * so that nobody credits one model with the work of several.
     */
    otherWorkers?: boolean
    judge: 'claude' | 'codex' | null
  }
  total: {
    cost: LoopCost
    /** What the owner entered for usage nobody measured. It isn't part of `cost`. */
    assumedMicros: number
    /** Workers of a race add up, so it can be more than the time that passed. */
    activeMs: number | null
    /** Pacing, limit resets and people together, so never human time. */
    waitingMs: number | null
  }
  interventions: {
    steerNotes: number
    /** Not changes to who may work on the loop or review it, which `policy.edited` shows. */
    limitsLoosened: { personClient: number; other: number } | null
    /**
     * The result someone chose between ones that trade off, even if it was withdrawn since. Null
     * when there is no choice now, also when one was taken back. A race's result is in `races`.
     */
    resultChosen: { checkpoint: number; personClient: boolean } | null
  }
  attempts: (LoopAttemptKey & {
    objectiveRevision: number | null
    /**
     * With a handoff policy, whether it got a new session. Without one, what the loop's setting
     * asked for, or `fresh` after a crash or when its agent plan started a new session.
     */
    sessionPolicy: 'fresh' | 'continue' | null
    /** It began from an earlier result. The result of a race doesn't count. */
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
  /** Without the files of races. */
  checkpoints: {
    seq: number
    at: number
    attempt: LoopAttemptKey | null
    objectiveRevision: number
    standing: 'better' | 'same' | 'worse' | 'unknown'
    eligible: boolean
    withdrawn: boolean
  }[]
  /** Times the loop went back to an earlier result. Applying the result of a race isn't one. */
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
  /** Their cost and time are in `total` and in no attempt. */
  races?: {
    at: number
    trigger: 'person' | 'stall' | null
    /** `compare` never writes to the loop's files. */
    purpose: 'apply' | 'compare' | null
    state:
      | 'requested'
      | 'calibrating'
      | 'running'
      | 'checking'
      | 'selected'
      | 'applying'
      | 'needs-choice'
      | 'conflict'
      | 'interrupted'
      | 'applied'
      | 'kept'
      | 'compared'
      | 'cancelled'
      | 'failed'
      | null
    /** Those whose agent was started. */
    workers: number
    /** Whether the race's own rule or a person applied its result; null when neither is known. */
    appliedBy: 'automatic' | 'user' | null
    /** With the checks of its results, also those after one was applied. */
    cost: LoopCost
    activeMs: number | null
  }[]
  /** What the lists above lack. `iterations` have no attempt record, as in a Standard loop. */
  omitted: {
    attempts: number
    decisions: number
    checkpoints: number
    restores: number
    ownerDecisions: number
    races?: number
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
