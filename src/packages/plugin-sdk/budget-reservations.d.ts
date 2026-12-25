export const BUDGET_VERSION: 1

export type BudgetQuality = 'reported' | 'estimated' | 'partial' | 'unavailable'
export type BudgetAmount = 'costMicros' | 'activeMs'

/** Whole numbers: millionths of a dollar and milliseconds. A missing entry is no limit. */
export type BudgetLimits = {
  costMicros?: number
  activeMs?: number
  /** Counts, given back only by a release. */
  iterations?: number
  resets?: number
  /** Slots, given back when work ends. */
  concurrency?: number
}

export type BudgetAllowance = {
  id: string
  parentId: string | null
  state: 'open' | 'closed'
  limits: BudgetLimits
  /** Hard caps: each request needs an enforced bound. */
  strict?: BudgetAmount[]
  finalReserve?: { costMicros?: number; activeMs?: number }
  /** Absolute epoch ms, so it survives a restart. */
  deadlineAt?: number | null
}

export type BudgetOperation = {
  opId: string
  digest: string
  allowanceId: string
  kind:
    | 'worker'
    | 'reviewer'
    | 'referee'
    | 'evaluator'
    | 'check'
    | 'tool'
    | 'retry'
    | 'correction'
    | 'reset'
    | 'nested-run'
  pool: 'work' | 'final'
  /** For `final`, the opId of the sent work it verifies. Null for `work`. */
  round: string | null
  /** At least 1, held while reserved or dispatched. */
  slots: number
  uses: { iterations?: number; resets?: number }
  /** False when it costs no money, such as a shell check. A bound usage source overrides it. */
  metered: boolean
  /** Null exactly when the matching `boundKind` is 'none'. An estimate of 0 also counts as none. */
  bound: Record<BudgetAmount, number | null>
  boundKind: Record<BudgetAmount, 'enforced' | 'estimate' | 'none'>
}

export type BudgetOperationState = 'reserved' | 'dispatched' | 'uncertain' | 'settled' | 'released'

/** Why work may not start. An owner turns these into a pause or a question. */
export type BudgetRefusal =
  | 'allowance-unknown'
  | 'allowance-closed'
  | 'deadline-passed'
  | 'concurrency-limit'
  | 'iterations-limit'
  | 'resets-limit'
  | 'limit-reached'
  | 'final-check-reserve'
  | 'unbounded'
  | 'usage-unmeasured'
  | 'operation-mismatch'
  | 'round-invalid'

/** The event doesn't fit the ledger. These point at a caller's bug, a race or another version. */
export type BudgetEventProblem =
  | 'unsupported-version'
  | 'invalid-event'
  | 'invalid-allowance'
  | 'invalid-operation'
  | 'invalid-amount'
  | 'reserve-exceeds-limit'
  | 'strict-without-limit'
  | 'allowance-mismatch'
  | 'operation-unknown'
  | 'not-reserved'
  | 'not-dispatched'
  | 'already-dispatched'
  | 'source-unknown'
  | 'source-mismatch'
  | 'not-uncertain'
  | 'assumption-required'
  | 'grant-conflict'
  | 'grant-mismatch'

type GrantSubject = { grantId: string; allowanceId: string; via: string }

/** `from` must be the current value. Null is no limit, no reserve or no deadline. */
export type BudgetGrantContent = GrantSubject &
  (
    | { kind: 'limit'; dimension: keyof BudgetLimits; from: number | null; to: number | null }
    | { kind: 'final-reserve'; dimension: BudgetAmount; from: number | null; to: number | null }
    | { kind: 'strict'; dimension: BudgetAmount; from: boolean; to: boolean }
    | { kind: 'deadline'; dimension?: null; from: number | null; to: number | null }
    | {
        kind: 'accept-unmeasured'
        opId: string
        assumedMicros: number | null
        assumedActiveMs?: number | null
      }
  )

export type BudgetEvent =
  | { type: 'open'; allowance: BudgetAllowance }
  | { type: 'close'; allowanceId: string }
  | { type: 'reserve'; operation: BudgetOperation; now: number }
  | { type: 'dispatch'; opId: string; now: number }
  | {
      type: 'bind'
      opId: string
      sourceKey: string
      /** The source's total before this operation. Null is unknown, never 0. */
      baselineMicros: number | null
      /** Quality of the baseline as a last reading for the source's previous operation. Default 'partial'. */
      baselineQuality?: BudgetQuality
    }
  | {
      type: 'observe'
      sourceKey: string
      cumulativeMicros: number | null
      quality: BudgetQuality
      /** The turn had ended when this was read. */
      final: boolean
      /** The operation whose turn was read. Without it, the source's latest operation is assumed. */
      opId?: string
    }
  /** A complete quality says the readings given so far are the operation's whole cost. */
  | { type: 'finish'; opId: string; quality: BudgetQuality; activeMs: number | null }
  | { type: 'release'; opId: string; proof?: 'not-sent' }
  | { type: 'recover' }
  | ({ type: 'grant'; now: number } & BudgetGrantContent)

export type BudgetOverrun = { allowanceId: string; dimension: BudgetAmount }

export type BudgetOutcome =
  | {
      ok: true
      /** Nothing changed: the event was applied before. */
      replayed?: true
      opState?: BudgetOperationState
      /** Caps this final check may go past, within the reserve. */
      overruns?: BudgetOverrun[]
      chargedMicros?: number
    }
  | {
      ok: false
      reason: BudgetRefusal | BudgetEventProblem
      dimension?: BudgetAmount
      /** The level that refused. */
      allowanceId?: string
      opState?: BudgetOperationState
    }

export type BudgetRecord = {
  request: BudgetOperation
  /** Place in line, renewed at `dispatch`. An owner must store it. */
  order: number
  state: BudgetOperationState
  readings: Record<
    string,
    { costMicros: number | null; quality: BudgetQuality; final: boolean; based: boolean }
  >
  activeMs: number | null
  /** What the user entered for usage nobody measured. */
  assumed: Record<BudgetAmount, number | null> | null
  reconciled: boolean
  overruns: BudgetOverrun[]
  /** Set when a usage source or a charge turned up for released work. */
  anomaly: 'charged-after-release' | null
}

/** Plain JSON. An owner may store it whole or as one row per entry. */
export type BudgetState = {
  version: 1
  allowances: Record<string, Required<BudgetAllowance> & { opening: string }>
  operations: Record<string, BudgetRecord>
  sources: Record<string, { opId: string; highWaterMicros: number | null }>
  grants: (BudgetGrantContent & { at: number })[]
}

export type BudgetAmountSummary = {
  /** Null when no operation has a measured or entered amount. */
  spent: number | null
  /** Null when some held work has no bound. */
  held: number | null
  limit: number | null
  /** Null without a limit, or when some held work has no bound. */
  remaining: number | null
  remainingIsUpperBound: boolean
}

/** Covers the allowance and everything nested in it. */
export type BudgetSummary = {
  spentMicros: number | null
  heldMicros: number | null
  limitMicros: number | null
  remainingMicros: number | null
  remainingIsUpperBound: boolean
  /** Part of `spentMicros` that a user entered instead of a measurement. */
  assumedMicros: number
  /** Part of `spentMicros` that was only measured after the operation had ended. */
  reconciledMicros: number
  quality: BudgetQuality | 'none'
  /** Sent metered operations by the quality of their cost. */
  counts: Record<BudgetQuality, number>
  activeMs: BudgetAmountSummary
  iterations: { used: number; limit: number | null }
  resets: { used: number; limit: number | null }
  concurrency: { used: number; limit: number | null }
}

export function emptyBudget(): BudgetState

/** Whether a cost of this quality is all of it. A partial or unknown one never is. */
export function isCompleteQuality(quality: string): boolean

/** Never mutates `state`. A refused event returns it unchanged. */
export function foldBudget(
  state: BudgetState,
  event: BudgetEvent
): { state: BudgetState; outcome: BudgetOutcome }

/** Null when the allowance or the state's version is unknown. */
export function summarizeBudget(state: BudgetState, allowanceId: string): BudgetSummary | null
