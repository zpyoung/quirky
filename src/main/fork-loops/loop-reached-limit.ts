import {
  LOOP_INTERRUPT_GRACE_MS,
  loopBudgetTerms,
  toMicros
} from '../../shared/fork-loops/loop-budget-terms'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'

const MS_PER_MINUTE = 60_000

/** Whether the limit that paused the loop would pause it again before its next prompt. */
export function isStillAtLimit(
  loop: Pick<
    LoopSnapshot,
    'config' | 'budget' | 'pauseReason' | 'iterationsCompleted' | 'activeMs' | 'costUsd'
  >
): boolean {
  const { config, budget, pauseReason } = loop
  const { maxIterations, maxActiveMinutes, maxCostUsd } = config.caps
  const { finalReserve, strict } = loopBudgetTerms(config)
  const isUsedUp = (remaining: number | null | undefined, needed: number): boolean =>
    typeof remaining === 'number' && remaining <= needed
  switch (pauseReason) {
    case 'cap-iterations':
      return (
        maxIterations !== undefined &&
        (budget?.iterations.used ?? loop.iterationsCompleted) >= maxIterations
      )
    case 'cap-cost':
      return (
        maxCostUsd !== undefined &&
        isUsedUp(
          budget ? budget.costMicros.remaining : toMicros(maxCostUsd) - toMicros(loop.costUsd ?? 0),
          finalReserve.costMicros ?? 0
        )
      )
    case 'cap-time':
      return (
        maxActiveMinutes !== undefined &&
        isUsedUp(
          budget ? budget.activeMs.remaining : maxActiveMinutes * MS_PER_MINUTE - loop.activeMs,
          (finalReserve.activeMs ?? 0) + (strict.includes('activeMs') ? LOOP_INTERRUPT_GRACE_MS : 0)
        )
      )
    default:
      return false
  }
}
