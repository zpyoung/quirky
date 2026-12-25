import type { Endings } from './block-endings'
import type { FailureFrame, Recovery, StepReason } from './failure-contract'
import type { DecidedStep, FailureCite } from './step-ledger'

/** How a failure arrives at a call: as an error, as a rejected promise, or not at all. */
export type Delivery =
  | 'sync'
  | 'async'
  | 'unknown'
  /** The call only sends, so its sender never hears of it. */
  | 'one_way'
  /** The function handled the failure and gives something else than usual. */
  | 'value'
  /** Nothing says how the receiver of a callback runs it. */
  | 'callback'

export type FoundRecovery = { kind: Recovery['kind']; ends: Endings; cites: FailureCite[] }

/** Where control goes on after the failure, when it can come back to the failed step in a loop. */
export type LoopTurn = {
  loop: number
  /** The block that runs before the next turn. */
  from: number | null
}

export type FrameOutcome = {
  handling: FailureFrame['handling']
  result: FailureFrame['result']
  reason?: StepReason
  steps: DecidedStep[]
  recoveries: FoundRecovery[]
  /** How the caller of the function hears of it. Null when it doesn't. */
  leaves: { delivery: Exclude<Delivery, 'one_way' | 'callback'>; certain: boolean } | null
  turn: LoopTurn | null
  /** Set when a rejected promise reaches no handler. */
  unhandled: boolean
  /** Fallbacks nobody could read, such as a parameter. */
  unread: FailureCite[]
  otherBranches: number
}
