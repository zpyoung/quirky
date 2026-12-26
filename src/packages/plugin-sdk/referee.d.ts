import type { HandoffAllowance, HandoffChoice } from './handoff.js'
import type { ProgressFinding } from './progress-matcher.js'

export declare const REFEREE_VERSION: 1
export declare const REFEREE_POLICY_REVISION: 1
export declare const REFEREE_ATTEMPT_LIMIT: 64
export declare const REFEREE_ADVICE_LIFETIME_MS: number
export declare const REFEREE_LONGEST_WAIT_MS: number
export declare const REFEREE_DEFAULT_POLICY: Readonly<Omit<RefereePolicy, 'mode'>>
export declare const REFEREE_ACTIONS: readonly RefereeAction[]

/**
 * `reset` keeps the approach and drops the session. `pivot` changes the approach, `rotate` changes
 * the worker, and `explore` tries alternatives side by side. `terminate` ends work without
 * accepting it. There is no action that means done.
 */
export type RefereeAction = 'continue' | RefereeIntervention | 'wait' | 'escalate' | 'terminate'
export type RefereeIntervention = 'reset' | 'pivot' | 'rotate' | 'backtrack' | 'explore'

/**
 * `gain` meets the objective's own threshold, and `small-gain` is an improvement below it. Use
 * `unknown` whenever nothing could be measured.
 */
export type RefereeProgress = 'gain' | 'small-gain' | 'none' | 'worse' | 'unknown'

export type RefereeTally = { passed: number; total: number }

/** What the host observed about one attempt. IDs and digests only, never what a worker wrote. */
export type RefereeAttempt = {
  /** The attempt's identity in the owning engine. Advice cites it as evidence. */
  attempt: string
  /** The workspace state it left; null when it couldn't be identified. */
  input: string | null
  changed: boolean | null
  /** Names what it worked on, such as a digest of the files it touched; null when not known. */
  approach: string | null
  progress: RefereeProgress
  /** SHA-256 of what is still wrong; see `comparableFailure`. Null when nothing names it. */
  failure: string | null
  checks: RefereeTally | null
  /** The verified checkpoint kept from it. */
  checkpoint: string | null
}

export type ProgressInput = {
  version: 1
  at: number
  /** What is judged, such as one loop or one stage of a run. */
  subject: string
  /** The objective and its revision. Advice about an earlier revision is stale. */
  objective: string
  /** Oldest first, at most 64. */
  attempts: RefereeAttempt[]
  /** Recorded approach history, which replaces `approach` for the attempts it names. */
  approaches: { attempt: string; approach: string }[] | null
  /**
   * Verified shared-matcher findings over these attempts (FAB-66), digests and attempt names
   * only. Absent on inputs built before signals existed; the rules then judge attempts alone.
   */
  signals?: RefereeSignal[]
  /** Advice that was acted on after an attempt; see `refereeInterventions`. */
  interventions: { attempt: string; action: RefereeIntervention }[]
  /** The best verified checkpoint, if it can be restored now. */
  restorable: string | null
  waiting: { on: string; until: number | null } | null
  remaining: RefereeTally | null
  elapsedMs: number | null
  allowance: HandoffAllowance
}

/**
 * One shared-matcher pattern over the input's attempts, in the wire's own terms: confidence is
 * numeric, `attempts` names attempts in this input, and `evidence` carries event IDs only.
 * `scope` binds the signal to exactly one input: `refereeSignalScope(subject, objective)`.
 */
export type RefereeSignal = {
  version: 1
  pattern:
    | 'identical-failure-retry'
    | 'unchanged-read'
    | 'alternation'
    | 'spend-without-gain'
    | 'overlapping-delegation'
    | 'regression'
  scope: string
  status: 'open' | 'recovered'
  confidence: number
  evidence: string[]
  attempts: string[]
  count: number
}

export type RefereeBasis = { subject: string; objective: string; attempt: string | null }

export type RefereeRecommendation = {
  version: 1
  basis: RefereeBasis
  action: RefereeAction
  reason: string
  /** Attempts from the input. */
  evidence: string[]
  /** From 0 to 1. */
  confidence: number
  /** For `backtrack`. */
  checkpoint: string | null
  /** For `wait`: what it waits on, and when to look again. */
  wake: { on: string; at: number | null } | null
  issuedAt: number
  expiresAt: number
}

/**
 * A source of advice outside the rules, such as a model. It must stop at `signal` and report what
 * it cost. The SDK ships none.
 */
export type RefereeProvider = (request: {
  input: ProgressInput
  maxUsd: number
  signal: AbortSignal
}) => Promise<{ recommendation: unknown; costUsd: number | null }>

export type RefereeConsultation = {
  source: 'rules' | 'provider'
  recommendation: RefereeRecommendation | null
  problem: string | null
  cost: { ms: number; usd: number | null }
}

/** `experiment` acts like `act`, but only ever continues or resets. */
export type RefereeMode = 'advise' | 'act' | 'experiment'

export type RefereePolicy = {
  mode: RefereeMode
  minConfidence: number
  /** Attempts that must follow one change of course before the next. */
  cooldown: number
}

/** Anything that outranks advice in the owning engine. */
export type RefereeHold =
  | 'stop_requested'
  | 'user_decision'
  | 'protected_path'
  | 'required_check'
  | 'approval_missing'
  | 'hard_cap'
  | 'resource_unavailable'
  | 'decision_overtaken'

export type RefereeHost = {
  now: number
  /** Whether this engine still owns the work. */
  owned: boolean
  /** Actions it can really carry out here. Leave the rest out rather than approximate them. */
  supported: readonly RefereeAction[]
  holds: readonly RefereeHold[]
}

export type RefereeEffect = {
  action: RefereeAction
  checkpoint: string | null
  wake: { on: string; at: number } | null
}

export type RefereeRecord = {
  version: 1
  policyRevision: number
  at: number
  basis: RefereeBasis
  mode: RefereeMode
  source: RefereeConsultation['source']
  recommendation: RefereeRecommendation | null
  veto: { reason: string; subject: string | null } | null
  /** Null when the engine's own rules decide. */
  effective: RefereeEffect | null
  cost: RefereeConsultation['cost']
  /** How the next attempt went; null until there is one. */
  outcome: { attempt: string; progress: RefereeProgress } | null
}

/**
 * The bounded scope a signal carries for one input: a digest of the length-prefixed
 * subject/objective tuple, shared by validators and producers.
 */
export declare function refereeSignalScope(subject: string, objective: string): string
export declare function isProgressInput(value: unknown): value is ProgressInput
export declare function isRefereeRecommendation(value: unknown): value is RefereeRecommendation
export declare function comparableFailure(output: string): string
export declare function assessProgress(input: ProgressInput): RefereeRecommendation | null
export declare function consultReferee(request: {
  input: ProgressInput
  provider?: RefereeProvider | null
  bounds: { timeMs: number; costUsd: number }
  now?: () => number
}): Promise<RefereeConsultation>
export declare function decideReferee(request: {
  consultation: RefereeConsultation
  input: ProgressInput
  policy: RefereePolicy
  host: RefereeHost
}): RefereeRecord
export declare function settleRefereeOutcome(
  record: RefereeRecord,
  input: ProgressInput
): RefereeRecord
export declare function refereeInterventions(
  records: readonly RefereeRecord[]
): ProgressInput['interventions']
/**
 * The signals an input may carry for `findings`, bound to `scope`: a finding with a foreign,
 * duplicate or out-of-input attempt, or empty or duplicate evidence, is dropped whole.
 * Recovered findings ride along as history and unknown matcher versions are dropped.
 */
export declare function refereeSignals(
  findings: readonly ProgressFinding[] | null | undefined,
  attempts: Iterable<string>,
  scope: string
): RefereeSignal[]
export declare function refereeHandoffChoice(
  record: Pick<RefereeRecord, 'recommendation' | 'effective'>
): HandoffChoice | null
