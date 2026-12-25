import { createHash } from 'node:crypto'
import type { BudgetOperation } from '../../packages/plugin-sdk/budget-reservations'
import { toMicros } from '../../shared/fork-loops/loop-budget-terms'
import type { ProviderSessionCost } from '../usage/provider-session-cost'
import { LOOP_ALLOWANCE_ID, recordPastSpending } from './loop-budget-state'
import type { LoopBudgetTransaction } from './loop-budget-store'
import type { LoopPayer, NestedOrigin } from './loop-nested-work-store'
import { raceOperationPrefix } from './loop-race-requests'

const NESTED_OPERATION = /:nested:[0-9a-f]{32}$/

/** Whether an operation is an agent that one of the loop's agents started. */
export function isNestedOperation(opId: string): boolean {
  return NESTED_OPERATION.test(opId)
}

function originKey(origin: NestedOrigin): readonly string[] {
  return origin.kind === 'direct'
    ? [origin.kind, origin.launchId]
    : [origin.kind, origin.pluginKey, origin.projectKey, origin.operationId]
}

/** The same request always names the same operation, however often it is made. */
export function nestedOperationId(payer: LoopPayer, origin: NestedOrigin): string {
  const { loopId, n, attempt, raceId } = payer
  const digest = createHash('sha256')
    .update(JSON.stringify(originKey(origin)))
    .digest('hex')
  const owner =
    raceId !== null
      ? raceOperationPrefix({ loopId, id: raceId })
      : n === null
        ? `loop:${loopId}:`
        : `loop:${loopId}:i${n}:a${attempt ?? 0}:`
  return `${owner}nested:${digest.slice(0, 32)}`
}

function nestedOperation(opId: string): BudgetOperation {
  return {
    opId,
    digest: opId,
    allowanceId: LOOP_ALLOWANCE_ID,
    kind: 'nested-run',
    pool: 'work',
    round: null,
    slots: 1,
    uses: {},
    metered: true,
    // its time runs beside the loop's own, which a time limit is about
    bound: { costMicros: null, activeMs: 0 },
    boundKind: { costMicros: 'none', activeMs: 'enforced' }
  }
}

/**
 * Files an agent before it starts, as work whose cost nobody knows yet. It takes no slot: the agent
 * that asked for it holds the loop's own while it waits.
 */
export function recordNestedRun(
  transaction: LoopBudgetTransaction,
  opId: string,
  { n, attempt }: Pick<LoopPayer, 'n' | 'attempt'>,
  now: number
): void {
  if (transaction.state.operations[opId]) {
    return
  }
  transaction.replace(
    recordPastSpending(transaction.state, [
      { type: 'reserve', operation: nestedOperation(opId), now },
      { type: 'dispatch', opId, now },
      { type: 'finish', opId, quality: 'unavailable', activeMs: 0 }
    ]),
    { opId, n, attempt, explanation: 'Started by an agent of this loop.' }
  )
}

/** Forgets an agent that provably never started. */
export function dropNestedRun(transaction: LoopBudgetTransaction, opId: string): void {
  const { [opId]: dropped, ...operations } = transaction.state.operations
  if (dropped && Object.keys(dropped.readings).length === 0) {
    transaction.replace({ ...transaction.state, operations })
  }
}

/** An agent worked on at a price nobody knows, so what was measured before is only a minimum. */
export function reopenNestedRun(
  transaction: LoopBudgetTransaction,
  opId: string,
  sourceKey: string
): void {
  const { state } = transaction
  const record = state.operations[opId]
  const reading = record?.readings[sourceKey]
  if (record?.state === 'settled' && record.assumed === null && reading) {
    transaction.replace({
      ...state,
      operations: {
        ...state.operations,
        [opId]: {
          ...record,
          state: 'uncertain',
          readings: {
            ...record.readings,
            [sourceKey]: { ...reading, quality: 'partial', final: false }
          }
        }
      }
    })
  }
}

/** Ties an agent's session to its operation, with what the session had cost before. */
export function bindNestedSource(
  transaction: LoopBudgetTransaction,
  opId: string,
  sourceKey: string,
  before: ProviderSessionCost
): void {
  const outcome = transaction.fold({
    type: 'bind',
    opId,
    sourceKey,
    baselineMicros: before.costUsd === null ? null : toMicros(before.costUsd),
    baselineQuality: before.isPartial ? 'partial' : 'estimated'
  })
  if (!outcome.ok) {
    throw new Error(`Loop budget refused a started agent's session: ${outcome.reason}`)
  }
}
