import {
  foldBudget,
  type BudgetAmount,
  type BudgetEvent,
  type BudgetOperation,
  type BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import type { LoopBudgetRefusal } from '../../shared/fork-loops/loop-budget-allocation'
import { finalCheckTimeMs, raceWorkerShare } from '../../shared/fork-loops/loop-budget-terms'
import type { LoopRaceConfig } from '../../shared/fork-loops/loop-race-config'
import { LOOP_ALLOWANCE_ID } from './loop-budget-state'
import type { LoopBudgetTransaction } from './loop-budget-store'
import type { StoredLoop } from './loop-database'

export type LoopRaceRequest = {
  raceId: string
  /** The race's own copy of its settings, which a later edit of the loop doesn't change. */
  race: Pick<LoopRaceConfig, 'approaches' | 'workerMinutes' | 'workerCostUsd'>
}
export type LoopRaceRefusal = { refusal: LoopBudgetRefusal; dimension: BudgetAmount | null }
export type LoopRaceReservation =
  /** One operation per worker, in lane order. */
  { ok: true; opIds: string[] } | ({ ok: false } & LoopRaceRefusal)

const RACE_WORKER = /:race:([^:]+):w\d+:worker:r0$/

/** The race an agent turn belongs to; null for a turn in the loop's own workspace. */
export function raceIdOf(opId: string): string | null {
  return RACE_WORKER.exec(opId)?.[1] ?? null
}

/** Starts the name of everything a race pays for, its checks included. */
export function raceOperationPrefix({ loopId, id }: { loopId: string; id: string }): string {
  return `loop:${loopId}:race:${id}:`
}

type LoopTerms = Pick<StoredLoop, 'id' | 'config'>

function planRaceWorkers(
  loop: LoopTerms,
  { raceId, race }: LoopRaceRequest
): { opId: string; operation: BudgetOperation }[] {
  const { costMicros, activeMs } = raceWorkerShare(loop.config, race)
  return race.approaches.map((_approach, index) => {
    const opId = `${raceOperationPrefix({ loopId: loop.id, id: raceId })}w${index + 1}:worker:r0`
    return {
      opId,
      operation: {
        opId,
        digest: opId,
        allowanceId: LOOP_ALLOWANCE_ID,
        kind: 'worker',
        pool: 'work',
        round: null,
        slots: 1,
        uses: { iterations: 1 },
        metered: true,
        bound: { costMicros, activeMs },
        // the host ends the turn at its time, but nothing can end it at an amount of money
        boundKind: { costMicros: costMicros === null ? 'none' : 'estimate', activeMs: 'enforced' }
      }
    }
  })
}

function firstRefusal(state: BudgetState, events: readonly BudgetEvent[]): LoopRaceRefusal | null {
  let next = state
  for (const event of events) {
    const folded = foldBudget(next, event)
    if (!folded.outcome.ok) {
      const { reason, dimension } = folded.outcome
      return { refusal: reason, dimension: dimension ?? null }
    }
    next = folded.state
  }
  return null
}

function reserveEvents(loop: LoopTerms, request: LoopRaceRequest, now: number): BudgetEvent[] {
  return planRaceWorkers(loop, request).map(({ operation }) => ({
    type: 'reserve',
    operation,
    now
  }))
}

/**
 * Why a race would not fit now, or null. Counts the check that measures its start as spent, because
 * the race is reserved only after that check. Holds nothing.
 */
export function raceBudgetRefusal(
  state: BudgetState,
  loop: LoopTerms,
  request: LoopRaceRequest,
  now: number
): LoopRaceRefusal | null {
  const opId = `${raceOperationPrefix({ loopId: loop.id, id: request.raceId })}start:check`
  const activeMs = finalCheckTimeMs({ adaptive: loop.config.adaptive })
  const check: BudgetOperation = {
    opId,
    digest: opId,
    allowanceId: LOOP_ALLOWANCE_ID,
    kind: 'check',
    pool: 'work',
    round: null,
    slots: 1,
    uses: {},
    metered: false,
    bound: { costMicros: null, activeMs },
    boundKind: { costMicros: 'none', activeMs: 'enforced' }
  }
  return firstRefusal(state, [
    { type: 'reserve', operation: check, now },
    { type: 'dispatch', opId, now },
    { type: 'finish', opId, quality: 'reported', activeMs },
    ...reserveEvents(loop, request, now)
  ])
}

/** Holds every worker of a race, or none of them and records why. */
export function reserveRaceWorkers(
  transaction: LoopBudgetTransaction,
  request: LoopRaceRequest,
  now: number
): LoopRaceReservation {
  const { loop } = transaction
  const planned = planRaceWorkers(loop, request)
  const refused = firstRefusal(transaction.state, reserveEvents(loop, request, now))
  if (refused) {
    transaction.refused(`refused a race of ${planned.length} workers: ${refused.refusal}`)
    return { ok: false, ...refused }
  }
  planned.forEach(({ operation }, index) =>
    transaction.fold(
      { type: 'reserve', operation, now },
      { n: null, attempt: null, explanation: `Worker ${index + 1} of a race.` }
    )
  )
  return { ok: true, opIds: planned.map(({ opId }) => opId) }
}
