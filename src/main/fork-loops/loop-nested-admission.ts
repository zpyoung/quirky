import { LOOP_ALLOWANCE_ID, loopBudgetTotals, type LoopBudgetRead } from './loop-budget-state'
import { isUnmeasured } from './loop-budget-records'
import type { StoredLoop } from './loop-database'

export type NestedRefusal = 'ended' | 'paused' | 'cost-limit' | 'unmeasured'

const RUN_REFUSALS: Record<NestedRefusal, string> = {
  ended: 'The loop that started this run has ended. Continue the run from Pipelines.',
  paused: 'The loop that started this run is paused. Resume it first.',
  'cost-limit':
    'The loop that started this run has used up its cost limit. Raise it, or continue the run from Pipelines.',
  unmeasured: "The loop can't tell what earlier work cost. Answer that in its budget first."
}

const START_REFUSALS: Record<NestedRefusal, string> = {
  ...RUN_REFUSALS,
  ended: 'The loop that this work belongs to has ended, so no other agent starts for it.',
  paused: 'The loop that this work belongs to is paused, so no other agent starts for it.',
  'cost-limit':
    'The loop that this work belongs to has used up its cost limit, so no other agent starts for it.'
}

/** What the person or the agent that asked for the start reads. */
export function nestedRefusalText(refusal: NestedRefusal, isPipelineRun: boolean): string {
  return (isPipelineRun ? RUN_REFUSALS : START_REFUSALS)[refusal]
}

/**
 * Whether a loop may pay for one more agent. A reservation can't answer this: the loop's own turn
 * holds the only slot, and its cost has no bound while it runs.
 */
export function nestedRefusal({
  loop,
  state,
  atWork,
  isStopping
}: {
  loop: Pick<StoredLoop, 'state'>
  /** Someone asked to stop it at once, and its own turn is still ending. */
  isStopping: boolean
} & Pick<LoopBudgetRead, 'state' | 'atWork'>): NestedRefusal | null {
  const allowance = state.allowances[LOOP_ALLOWANCE_ID]
  const isEnded = loop.state === 'completed' || loop.state === 'stopped'
  if (isEnded || isStopping || allowance?.state !== 'open') {
    return 'ended'
  }
  if (loop.state === 'paused') {
    return 'paused'
  }
  const limit = allowance.limits.costMicros
  if (limit === undefined) {
    return null
  }
  const unknown = Object.entries(state.operations).filter(
    ([opId, record]) =>
      record.state === 'uncertain' &&
      (record.assumed?.costMicros ?? null) === null &&
      isUnmeasured(record, 'costMicros') &&
      !atWork.has(opId)
  )
  // a call with a price cap counts as that much, as it does before the loop's own next turn
  const capped = unknown.filter(([, { request }]) => request.bound.costMicros !== null)
  const held = loopBudgetTotals({ ...state, operations: Object.fromEntries(capped) }).heldMicros
  const spent = (loopBudgetTotals(state).spentMicros ?? 0) + (held ?? 0)
  if (spent >= limit - (allowance.finalReserve.costMicros ?? 0)) {
    return 'cost-limit'
  }
  return unknown.length > capped.length ? 'unmeasured' : null
}
