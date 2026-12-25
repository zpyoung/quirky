import { MICROS_PER_DOLLAR } from '../../shared/fork-loops/loop-budget-terms'
import type { UsageTotals } from '../../shared/fork-loops/loop-types'
import type { AttemptTime, LoopAttemptSpending } from './loop-attempt-spending'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'
import type { EndedIteration } from './loop-iteration-ending'

type PaidDeps = Pick<LoopDriverDeps, 'store' | 'attempts'> &
  Required<Pick<LoopDriverDeps, 'ledger'>>

/**
 * Asks for the two lines that tell one approach from another. The host never trusts them. Neither
 * name has its colon here, so an echo of this line is never read as a claim.
 */
export const ATTEMPT_CLAIMS_REQUEST =
  'In your last message, say on two separate lines what you tried and why. Start the first with ' +
  'LOOP_APPROACH and the second with LOOP_HYPOTHESIS, each followed by a colon and under 200 characters.'

/**
 * Stores the end of an attempt, what it cost and what it tried in one transaction, so a crash can't
 * leave an iteration that ended but was never paid for. Returns the attempt's cost, null when nobody
 * could measure it.
 */
export function recordPaidEnding(args: {
  deps: PaidDeps
  spending: LoopAttemptSpending
  loop: StoredLoop
  ctx: IterationContext
  ended: EndedIteration
  usage: UsageTotals | null
  skippedTicks: number
  isTurnOver: boolean
  isTimeKnown: boolean
}): number | null {
  const { deps, loop, ctx, ended } = args
  const { store, ledger, attempts } = deps
  const { n, attempt } = ctx
  const { usage, isTurnOver, isTimeKnown } = args
  return args.spending.end(loop, { usage, isTurnOver, isTimeKnown }, (time) => {
    const { micros, quality, operationIds } = ledger.attemptCost(loop, { n, attempt })
    const costUsd =
      micros === null || quality === 'partial' || operationIds.length === 0
        ? null
        : micros / MICROS_PER_DOLLAR
    const iteration = store.updateIteration(loop.id, n, attempt, { ...ended.patch, costUsd })
    store.updateLoop(loop.id, {
      iterationsCompleted:
        ended.latest.endReason === 'settled' ? n : store.getLoop(loop.id)?.iterationsCompleted,
      skippedTicks: loop.skippedTicks + args.skippedTicks,
      nextIterationAt: null
    })
    attempts?.recordEnding(loop, {
      iteration,
      ...time,
      ...(ended.lastAssistantMessage ? { lastAssistantMessage: ended.lastAssistantMessage } : {})
    })
    return costUsd
  })
}

/** Closes attempts whose driver or process is gone. They were never judged, and may be run again. */
export function interruptOpenIterations(
  { store, ledger, attempts }: Pick<LoopDriverDeps, 'store' | 'ledger' | 'attempts'>,
  loop: StoredLoop,
  endedAt: number,
  time: AttemptTime | null = null
): void {
  const open = store.listIterations(loop.id).filter((row) => row.endedAt === null)
  const interrupt = ({ n, attempt }: StoredIteration): StoredIteration =>
    store.updateIteration(loop.id, n, attempt, { endedAt, endReason: 'interrupted' })
  if (!loop.config.adaptive || !ledger || !attempts) {
    open.forEach(interrupt)
    return
  }
  ledger.atomically(() => {
    for (const row of open) {
      attempts.recordEnding(loop, {
        iteration: interrupt(row),
        activeMs: time ? time.activeMs : ledger.attemptActiveMs(loop, row),
        externalWaitMs: time?.externalWaitMs ?? 0
      })
    }
  })
}

/**
 * Lets go of what a driver or process that is gone still held. A budget that can't be read must
 * not keep its loop, or any other, from being recovered.
 */
export function recoverGoneWork(
  deps: Pick<LoopDriverDeps, 'store' | 'ledger' | 'attempts'>,
  loop: StoredLoop,
  { endedAt, closesIterations }: { endedAt: number; closesIterations: boolean }
): void {
  try {
    deps.ledger?.recover(loop.id)
    if (closesIterations) {
      interruptOpenIterations(deps, loop, endedAt)
    }
  } catch (error) {
    console.warn(`[loops] could not recover the budget of loop ${loop.id}:`, error)
    if (closesIterations) {
      interruptOpenIterations({ store: deps.store }, loop, endedAt)
    }
  }
}
