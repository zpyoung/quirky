import type { ObservationReason } from '../../shared/fork-loops/loop-decision-rules'
import type { LoopBudgetRefusal } from '../../shared/fork-loops/loop-budget-allocation'
import type { TuiAgent } from '../../shared/tui-agent'
import type { BudgetQuality } from '../../packages/plugin-sdk/budget-reservations'

/** What one model call cost. Null is unknown, never zero. */
export type LoopCallUsage = { costUsd: number | null; quality: BudgetQuality }

export type LoopMeteredCall = {
  /**
   * A `check` is a shell command, which costs time and no money. A `reviewer` is the loop's critic,
   * and a `referee` gives advice about its progress.
   */
  kind: 'check' | 'evaluator' | 'reviewer' | 'referee'
  signalId: string
  timeoutMs: number
  /** Whose CLI makes the call, when it isn't the loop's own agent's. */
  agent?: TuiAgent
}

export type LoopCallGrant = {
  /** The most this call may spend, to pass on to a provider that can enforce it; null is no bound. */
  maxCostUsd: number | null
  /** Call it before settling, also after a failure. A model call that never does is unmeasured. */
  report(usage: LoopCallUsage): void
}

type LoopCallOutcome<T> = { ok: true; value: T } | { ok: false; refusal: LoopBudgetRefusal }

/** Runs a call the worker didn't make under the loop's budget, or refuses it before it starts. */
export type LoopCallMeter = {
  run<T>(
    call: LoopMeteredCall,
    execute: (grant: LoopCallGrant) => Promise<T>
  ): Promise<LoopCallOutcome<T>>
}

/** One measuring round, or one request for advice. `verify` and `confirm` may use what was kept back for final checks. */
export type LoopCallRound = {
  loopId: string
  reason: ObservationReason | 'advice'
  /** The agent turn whose files are checked; by default the newest one in the loop's workspace. */
  verifies?: string
}

/** For loops without a budget ledger. */
export const UNMETERED_CALLS: LoopCallMeter = {
  run: async (_call, execute) => ({
    ok: true,
    value: await execute({ maxCostUsd: null, report: () => undefined })
  })
}
