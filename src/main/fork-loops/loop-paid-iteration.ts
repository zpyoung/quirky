import { MICROS_PER_DOLLAR } from '../../shared/fork-loops/loop-budget-terms'
import type { IterationEndReason } from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import type { AttemptTime, LoopAttemptSpending } from './loop-attempt-spending'
import type { IterationPatch, StoredIteration, StoredLoop } from './loop-database'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'

type PaidDeps = Pick<LoopDriverDeps, 'store' | 'attempts'> &
  Required<Pick<LoopDriverDeps, 'ledger'>>

/**
 * Asks for the two lines that tell one approach from another. The host never trusts them. Neither
 * name has its colon here, so an echo of this line is never read as a claim.
 */
export const ATTEMPT_CLAIMS_REQUEST =
  'In your last message, say on two separate lines what you tried and why. Start the first with ' +
  'LOOP_APPROACH and the second with LOOP_HYPOTHESIS, each followed by a colon and under 200 characters.'

/** How an attempt ended, with what to store on its row. */
export type EndedAttempt = {
  ctx: IterationContext
  settlement: IterationSettlement
  patch: IterationPatch & { endReason: IterationEndReason }
  skippedTicks: number
}

function describeEnding({ ctx, settlement }: EndedAttempt) {
  return {
    ...(ctx.origin ? { origin: ctx.origin } : {}),
    ...(settlement.kind === 'settled' && settlement.lastAssistantMessage
      ? { lastAssistantMessage: settlement.lastAssistantMessage }
      : {})
  }
}

/**
 * Stores the end of an attempt, what it cost and what it tried in one transaction, so a crash can't
 * leave an iteration that ended but was never paid for. Returns the attempt's cost, null when nobody
 * could measure it.
 */
export function recordPaidEnding(args: {
  deps: PaidDeps
  spending: LoopAttemptSpending
  loop: StoredLoop
  ended: EndedAttempt
  isTurnOver: boolean
  /** The agent may still be working, so its budget stays held and its time is unknown. */
  isStillRunning: boolean
}): number | null {
  const { deps, loop, ended, isTurnOver, isStillRunning } = args
  const { store, ledger, attempts } = deps
  const { ctx, patch, skippedTicks } = ended
  const { n, attempt, usageAfter: usage = null } = ctx
  return args.spending.end(loop, { usage, isTurnOver, isStillRunning }, (time) => {
    const { micros, quality, operationIds } = ledger.attemptCost(loop, { n, attempt })
    const costUsd =
      micros === null || quality === 'partial' || operationIds.length === 0
        ? null
        : micros / MICROS_PER_DOLLAR
    const iteration = store.updateIteration(loop.id, n, attempt, { ...patch, costUsd })
    store.updateLoop(loop.id, {
      iterationsCompleted:
        patch.endReason === 'settled' ? n : store.getLoop(loop.id)?.iterationsCompleted,
      skippedTicks: loop.skippedTicks + skippedTicks,
      nextIterationAt: null
    })
    attempts?.recordEnding(loop, { iteration, ...time, ...describeEnding(ended) })
    return costUsd
  })
}

/**
 * Files an iteration that began under plain caps and ended once its loop had an objective. The
 * loop's own row counted it, so nobody timed or priced it as an attempt.
 */
export function recordAdoptedEnding(
  { store, ledger, attempts }: PaidDeps,
  loop: StoredLoop,
  ended: EndedAttempt
): void {
  const { n, attempt } = ended.ctx
  const iteration = store
    .listIterations(loop.id)
    .find((row) => row.n === n && row.attempt === attempt)
  ledger.atomically(() => {
    ledger.adopt(loop.id)
    if (iteration) {
      attempts?.recordEnding(loop, {
        iteration,
        activeMs: null,
        externalWaitMs: 0,
        ...describeEnding(ended)
      })
    }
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
