import type { BudgetEvent, BudgetOperation } from '../../packages/plugin-sdk/budget-reservations'
import { wasSent } from './loop-budget-requests'
import { foldAll, LOOP_ALLOWANCE_ID, recordPastSpending } from './loop-budget-state'
import type { LoopBudgetTransaction } from './loop-budget-store'

/** Active time no single operation owns: a watching loop's samples, or a launch that sent nothing. */
function sharedTimeOperationId(loopId: string): string {
  return `loop:${loopId}:shared-time`
}

/** Something that has already happened outside any attempt, so no limit can refuse it. */
function pastOperation(
  opId: string,
  { kind, uses }: Pick<BudgetOperation, 'kind' | 'uses'>
): BudgetOperation {
  return {
    opId,
    digest: opId,
    allowanceId: LOOP_ALLOWANCE_ID,
    kind,
    pool: 'work',
    round: null,
    slots: 1,
    uses,
    metered: false,
    bound: { costMicros: null, activeMs: null },
    boundKind: { costMicros: 'none', activeMs: 'none' }
  }
}

function record(
  transaction: LoopBudgetTransaction,
  operation: BudgetOperation,
  { activeMs, explanation, now }: { activeMs: number; explanation: string; now: number }
): void {
  const { opId } = operation
  const existing = transaction.state.operations[opId]
  const finish: BudgetEvent = { type: 'finish', opId, quality: 'reported', activeMs }
  transaction.replace(
    recordPastSpending(transaction.state, (unlimited) =>
      foldAll(
        unlimited,
        existing && wasSent(existing)
          ? [finish]
          : [{ type: 'reserve', operation, now }, { type: 'dispatch', opId, now }, finish]
      )
    ),
    { opId, n: null, attempt: null, explanation }
  )
}

export function recordSharedTime(
  transaction: LoopBudgetTransaction,
  activeMs: number,
  now: number
): void {
  const added = Math.round(activeMs)
  const { loop, state } = transaction
  if (added <= 0) {
    return
  }
  const opId = sharedTimeOperationId(loop.id)
  record(transaction, pastOperation(opId, { kind: 'tool', uses: {} }), {
    activeMs: (state.operations[opId]?.activeMs ?? 0) + added,
    explanation: 'Watching, and launches that sent nothing.',
    now
  })
}

/** A session given up for a new one. Its change's number keeps a repeat after a crash free. */
export function recordReset(
  transaction: LoopBudgetTransaction,
  changeSeq: number,
  now: number
): void {
  const opId = `loop:${transaction.loop.id}:change${changeSeq}:reset`
  if (!transaction.state.operations[opId]) {
    record(transaction, pastOperation(opId, { kind: 'reset', uses: { resets: 1 } }), {
      activeMs: 0,
      explanation: `Change ${changeSeq} ended a session.`,
      now
    })
  }
}
