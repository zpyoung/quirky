import { z } from 'zod'
import type {
  BudgetEvent,
  BudgetOperation,
  BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import { MICROS_PER_DOLLAR, toMicros } from '../../shared/fork-loops/loop-budget-terms'
import type Database from '../sqlite/sync-database'
import {
  LOOP_ALLOWANCE_ID,
  loopBudgetTotals,
  recordPastSpending,
  type LoopBudgetRead,
  type LoopOperationNote
} from './loop-budget-state'
import type { StoredLoop } from './loop-database'
import { isNestedOperation } from './loop-nested-spending'

const IterationSlotSchema = z.object({ n: z.number(), attempt: z.number() })

function carriedPrefix(loopId: string): string {
  return `loop:${loopId}:carry:`
}

/** Whether the loop spent anything its ledger never saw, as while it was a Standard loop. */
export function hasCarriedSpending({ operations }: BudgetState, loopId: string): boolean {
  const prefix = carriedPrefix(loopId)
  return Object.keys(operations).some((opId) => opId.startsWith(prefix))
}

type Carried = { state: BudgetState; notes: ReadonlyMap<string, LoopOperationNote> }

/** What the row says was spent, unless it is only this ledger's own total with its rounding. */
function rowMicros({ costUsd }: StoredLoop, spentMicros: number): number {
  return costUsd === null || costUsd === spentMicros / MICROS_PER_DOLLAR
    ? spentMicros
    : toMicros(costUsd)
}

function pastWork(opId: string, uses: BudgetOperation['uses'], now: number): BudgetEvent[] {
  return [
    {
      type: 'reserve',
      now,
      operation: {
        opId,
        digest: opId,
        allowanceId: LOOP_ALLOWANCE_ID,
        kind: 'worker',
        pool: 'work',
        round: null,
        slots: 1,
        uses,
        metered: true,
        bound: { costMicros: null, activeMs: null },
        boundKind: { costMicros: 'none', activeMs: 'none' }
      }
    },
    { type: 'dispatch', opId, now }
  ]
}

/** Iterations that ended without a cost and that no operation stands for. */
function unmeasuredIterations(
  db: Database.Database,
  loop: StoredLoop,
  operations: LoopBudgetRead['operations']
): { n: number; attempt: number }[] {
  // an agent that the iteration started is paid for apart from the iteration itself
  const own = operations.filter(({ opId }) => !isNestedOperation(opId))
  const paid = new Set(own.map(({ n, attempt }) => `${n}.${attempt}`))
  return db
    .prepare(
      `SELECT n, attempt FROM iterations
       WHERE loop_id = ? AND ended_at IS NOT NULL AND prompt_sent <> '' AND cost_usd IS NULL
       ORDER BY n ASC, attempt ASC`
    )
    .all(loop.id)
    .map((raw) => IterationSlotSchema.parse(raw))
    .filter(({ n, attempt }) => !paid.has(`${n}.${attempt}`))
}

/**
 * Carries over what a loop spent that its ledger never saw. The amounts it knows become one
 * settled operation. An iteration nobody measured gets its own, which stays open, so a cost cap
 * asks about it and an accepted amount adds to what was known.
 */
export function withEarlierSpending(
  db: Database.Database,
  loop: StoredLoop,
  { state, operations }: Pick<LoopBudgetRead, 'state' | 'operations'>,
  now: number
): Carried {
  const prefix = carriedPrefix(loop.id)
  const totals = loopBudgetTotals(state)
  const iterations = Math.max(0, loop.iterationsCompleted - totals.iterations.used)
  const activeMs = Math.max(0, Math.round(loop.activeMs) - (totals.activeMs.spent ?? 0))
  const spentMicros = totals.spentMicros ?? 0
  const costMicros = Math.max(0, rowMicros(loop, spentMicros) - spentMicros)
  const notes = new Map<string, LoopOperationNote>()
  const events: BudgetEvent[] = []
  if (iterations > 0 || activeMs > 0 || costMicros > 0) {
    const known = Object.keys(state.operations).filter((id) => id.startsWith(`${prefix}r`)).length
    const opId = `${prefix}r${known}`
    notes.set(opId, {
      n: null,
      attempt: null,
      explanation: 'Spent before the loop had a budget.'
    })
    events.push(
      ...pastWork(opId, { iterations }, now),
      { type: 'bind', opId, sourceKey: opId, baselineMicros: 0 },
      {
        type: 'observe',
        opId,
        sourceKey: opId,
        cumulativeMicros: costMicros,
        quality: 'estimated',
        final: true
      },
      { type: 'finish', opId, quality: 'estimated', activeMs }
    )
  }
  for (const { n, attempt } of unmeasuredIterations(db, loop, operations)) {
    const opId = `${prefix}i${n}:a${attempt}`
    notes.set(opId, { n, attempt, explanation: 'Ran before the loop had a budget.' })
    // its time is part of the loop's own total, which the known operation carries
    events.push(...pastWork(opId, {}, now), {
      type: 'finish',
      opId,
      quality: 'unavailable',
      activeMs: 0
    })
  }
  return events.length === 0
    ? { state, notes }
    : { state: recordPastSpending(state, events), notes }
}
